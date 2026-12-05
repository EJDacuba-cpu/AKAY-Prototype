<?php

namespace App\Http\Controllers\Api;

use App\Exceptions\DraftFinalizationConflictException;
use App\Exceptions\ReferralSubmissionBlockedException;
use App\Http\Controllers\Controller;
use App\Http\Requests\HealthRecordRequest;
use App\Models\FollowUpTask;
use App\Models\HealthRecord;
use App\Models\HealthRecordDraft;
use App\Models\Patient;
use App\Models\PatientCondition;
use App\Models\User;
use App\Services\AkayCacheService;
use App\Services\AuditLogger;
use App\Services\ClinicalRegistry;
use App\Services\ConditionMonitoringService;
use App\Services\ConditionCardReferrals;
use App\Services\FacilityAccessService;
use App\Services\FollowUpEpisodeService;
use App\Services\FollowUpTaskSyncService;
use App\Services\HealthRecordDraftService;
use App\Services\HealthRecordIdempotencyService;
use App\Services\LegacyMonitoringReview;
use App\Services\MedicineStockService;
use App\Services\PaperIntakeService;
use App\Services\PatientBackground;
use App\Services\PatientConditions;
use App\Services\ReferralCreationService;
use App\Services\ReferralHoldService;
use App\Services\ReferralRoutingService;
use App\Services\ReferralWorkflowService;
use App\Services\ReportingEntries;
use App\Services\RhuVisitQueueService;
use App\Support\StoredFunction;
use Barryvdh\DomPDF\Facade\Pdf;
use Illuminate\Database\QueryException;
use Illuminate\Http\Request;
use Illuminate\Support\Arr;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

class HealthRecordController extends Controller
{
    public function __construct(
        private readonly FacilityAccessService $facilityAccess,
        private readonly MedicineStockService $medicineStock,
        private readonly AkayCacheService $cache
    ) {}

    public function index(Request $request)
    {
        if (StoredFunction::available() && $request->user()->isAdmin()) {
            $perPage = $request->integer('per_page', 25);
            $page = max(1, $request->integer('page', 1));
            $rows = StoredFunction::select(
                'SELECT * FROM akay_health_record_list(?, ?, ?, ?, ?, ?, ?)',
                [
                    $request->user()->role,
                    $request->user()->barangay_health_center_id,
                    $request->user()->rural_health_unit_id,
                    $request->query('patient_id') ? (int) $request->query('patient_id') : null,
                    $request->query('category'),
                    $perPage,
                    ($page - 1) * $perPage,
                ]
            );

            return response()->json(['data' => StoredFunction::paginatedResponse($rows, $request)]);
        }

        if ($request->query('patient_id')) {
            $patient = Patient::findOrFail($request->query('patient_id'));
            $this->facilityAccess->authorizePatient($request->user(), $patient);
            // Match the record history already exposed by PatientDetail,
            // including referred BHC records for an authorized RHU patient.
            $query = $this->facilityAccess->scopePatientHealthRecords(HealthRecord::query(), $request->user());
        } else {
            $query = $this->facilityAccess->scopeHealthRecords(HealthRecord::query(), $request->user());
        }
        $query->with(['patient', 'creator:id,name,staff_role,specialization', ...HealthRecord::OUTCOME_RELATIONS]);

        if ($request->query('patient_id')) {
            $query->where('patient_id', $request->query('patient_id'))
                // The patient profile's Medications list; other lists stay lean.
                ->with('dispensedMedicines.dispenser:id,name');
        }

        if ($category = $request->query('category')) {
            // New TB records are service/General Consultation with TB-DOTS data.
            $category === 'TB DOTS / TB Monitoring'
                ? $query->where(fn ($q) => $q->where('category', $category)->orWhereNotNull('tb_data'))
                : $query->where('category', $category);
        }

        return response()->json(['data' => $query->latest('date_recorded')->paginate($request->integer('per_page', 25))]);
    }

    public function store(
        HealthRecordRequest $request,
        AuditLogger $auditLogger,
        FollowUpTaskSyncService $followUpTasks,
        HealthRecordIdempotencyService $idempotency,
        ReferralCreationService $referralCreation,
        ConditionCardReferrals $conditionCardReferrals,
        HealthRecordDraftService $drafts,
        ClinicalRegistry $clinicalRegistry,
        ConditionMonitoringService $monitoring,
        PatientBackground $patientBackground,
        PatientConditions $patientConditions,
        LegacyMonitoringReview $legacyReview
    ) {
        $data = $request->validated();
        $patient = Patient::findOrFail($data['patient_id']);
        $rhuItr = $request->isRhuItrV1();
        $visit = null;
        if ($rhuItr) {
            $visits = app(RhuVisitQueueService::class);
            $candidate = $visits->find($request->user(), (int) $data['rhu_visit_id']);
            $completedReplay = $candidate->close_reason === \App\Models\RhuVisitQueueEntry::CLOSE_REASON_COMPLETED
                && (int) $candidate->patient_id === (int) $patient->id
                && strcasecmp((string) $candidate->consultation_uuid, (string) ($data['consultation_uuid'] ?? '')) === 0
                && HealthRecord::query()->where('idempotency_key', $data['idempotency_key'])
                    ->where('created_by', $request->user()->id)->where('patient_id', $patient->id)
                    ->where('rural_health_unit_id', $request->user()->rural_health_unit_id)
                    ->where('consultation_uuid', $candidate->consultation_uuid)->exists();
            // Successful retries still pass the payload hash and current access
            // checks below. A completed visit never authorizes a new record.
            $visit = $completedReplay ? $candidate : $visits->authorizeInConsultation(
                $request->user(),
                (int) $data['rhu_visit_id'],
                (int) $patient->id,
                $data['consultation_uuid'] ?? null
            );
        } else {
            $this->facilityAccess->authorizePatientModification($request->user(), $patient);
        }
        app(\App\Services\TbClinicalAuthority::class)->authorizeRecord($request->user(), $patient, $data);
        if ($rhuItr && is_array($data['monitoring_data']['prescriptions'] ?? null) && $data['monitoring_data']['prescriptions'] !== []) {
            \App\Services\PrescriptionClinicalAuthority::ensureCanAuthorize($request->user());
        }
        // BHC-only General Consultation v2 (consultation_workflow: bhc_general_v2).
        // A request without the discriminator runs every legacy step below unchanged.
        $v2 = $request->isBhcGeneralV2();
        unset($data['consultation_workflow']);
        if ($v2) {
            // Health-concern entries: stored exactly as typed, never resolved
            // against the condition registry, never touching patient conditions.
            $data['diagnoses'] = array_values(array_map(
                fn (array $entry) => ReportingEntries::normalizeForSave($entry),
                array_filter($data['diagnoses'] ?? [], 'is_array')
            ));
            $data['diagnosis'] = null;
            $data['monitoring_data'] = [
                ...(is_array($data['monitoring_data'] ?? null) ? $data['monitoring_data'] : []),
                'consultationWorkflow' => HealthRecord::WORKFLOW_BHC_GENERAL_V2,
            ];
        } elseif ($rhuItr) {
            $prescriptionText = trim((string) ($data['prescription_text'] ?? ''));
            unset($data['prescription_text'], $data['rhu_visit_id']);
            $monitoringData = is_array($data['monitoring_data'] ?? null) ? $data['monitoring_data'] : [];
            $schedules = \App\Services\FollowUpSchedules::fromMonitoringData($monitoringData);
            $firstSchedule = $schedules[0] ?? null;
            $rhuFollowUp = $schedules !== [] || (bool) (($data['care_plan']['rhu_follow_up'] ?? false));
            $data['monitoring_data'] = [
                ...$monitoringData,
                'consultationWorkflow' => HealthRecord::WORKFLOW_RHU_ITR_V1,
                'prescriptionText' => $prescriptionText,
                'rhuFollowUp' => $rhuFollowUp,
                'manageToBhc' => (bool) (($data['care_plan']['manage_to_bhc'] ?? false)),
                'followUpSchedules' => \App\Services\FollowUpSchedules::storedList($schedules),
                'serviceSupportingLabs' => \App\Services\LaboratoryEvidenceService::normalizeServiceSupportingLabs(
                    $data['care_plan']['service_supporting_labs'] ?? []
                ),
            ];
            if ($rhuFollowUp) {
                $data['monitoring_data']['followUpStatus'] = 'Follow-up Required';
                $data['monitoring_data']['follow_up_status'] = 'Follow-up Required';
                if ($firstSchedule) {
                    $data['monitoring_data']['followUpDate'] = $firstSchedule['date'];
                    $data['monitoring_data']['follow_up_date'] = $firstSchedule['date'];
                    $data['monitoring_data']['followUpTime'] = $firstSchedule['time'];
                    $data['monitoring_data']['follow_up_time'] = $firstSchedule['time'];
                    $data['monitoring_data']['followUpReason'] = $firstSchedule['purpose'];
                    $data['monitoring_data']['follow_up_reason'] = $firstSchedule['purpose'];
                }
            }
            $data['needs_referral'] = false;
            $data['rural_health_unit_id'] = $request->user()->rural_health_unit_id;
            $data['consultation_uuid'] = $visit->consultation_uuid;
            $data['diagnoses'] = array_values(array_map(
                function (array $diagnosis): array {
                    $reportIn = ReportingEntries::destinations($diagnosis);

                    return [
                        ...$diagnosis,
                        'reportIn' => $reportIn,
                        'reportAs' => in_array('notifiable', $reportIn, true)
                            ? 'notifiable'
                            : (in_array('morbidity', $reportIn, true) ? 'morbidity' : null),
                        'includeInSurveillance' => in_array('surveillance', $reportIn, true),
                    ];
                },
                $clinicalRegistry->resolveConditionEntries(
                    array_map(fn ($diagnosis) => Arr::except($diagnosis, ['addToConditions']), $data['diagnoses'] ?? [])
                )
            ));
        } else {
            // conditionKey is always server-resolved from the diagnosis name here -
            // any client-sent conditionKey is discarded and replaced, never trusted.
            // A stale client may still send a falsy addToConditions; it is never stored.
            $data['diagnoses'] = $clinicalRegistry->resolveConditionEntries(
                array_map(fn ($diagnosis) => Arr::except($diagnosis, ['addToConditions']), $data['diagnoses'] ?? [])
            );
        }
        $draftPublicId = $data['draft_public_id'] ?? null;
        unset($data['draft_public_id']);
        $idempotencyKey = $data['idempotency_key'];
        $idempotencyHash = $idempotency->hash($data);
        $legacyIdempotencyHash = $idempotency->legacyHash($data);
        $carePlan = $data['care_plan'] ?? [];
        unset($data['care_plan']);
        $backgroundUpdate = $data['background_update'] ?? null;
        unset($data['background_update']);
        if ($backgroundUpdate !== null && ! PatientBackground::canAccess($request->user())) {
            abort(403, 'You do not have permission to update the patient background.');
        }
        $conditionConfirmations = $data['condition_confirmations'] ?? [];
        unset($data['condition_confirmations']);
        if ($rhuItr && $conditionConfirmations === []) {
            $conditionConfirmations = $this->confirmationsFromRhuDiagnoses($data['diagnoses'] ?? [], $patient);
        }
        if ($conditionConfirmations !== [] && ! PatientConditions::canConfirm($request->user())) {
            abort(403, 'Only RHU staff can confirm a condition.');
        }
        $legacyDiscontinuations = $data['legacy_monitoring_discontinuations'] ?? [];
        unset($data['legacy_monitoring_discontinuations']);
        if ($legacyDiscontinuations !== [] && ! PatientConditions::canConfirm($request->user())) {
            abort(403, 'Only RHU staff can review legacy monitoring.');
        }

        if ($existing = HealthRecord::query()
            ->where('created_by', $request->user()->id)
            ->where('idempotency_key', $idempotencyKey)
            ->first()) {
            $response = $this->replayResponse(
                $request,
                $existing,
                $idempotencyHash,
                $legacyIdempotencyHash
            );

            return $response;
        }

        // Same consultation, different submission key: the encoder reloaded
        // after a save that DID commit (its response was lost) and saved the
        // recovered draft again. idempotency_key cannot catch this - it is new -
        // but the consultation identity can. This is a 409, never a replay: the
        // idempotency contract is per key, so a "success" here would vouch for
        // content under a key that never submitted it.
        // One canonical form, matching HealthRecordDraftService, so the draft
        // and the record it becomes compare equal.
        $consultationUuid = isset($data['consultation_uuid'])
            ? strtolower(trim((string) $data['consultation_uuid'])) ?: null
            : null;
        $data['consultation_uuid'] = $consultationUuid;
        if ($consultationUuid !== null && ($recorded = HealthRecord::query()
            ->where('created_by', $request->user()->id)
            ->where('consultation_uuid', $consultationUuid)
            ->first())) {
            return $this->consultationAlreadyRecordedResponse($recorded);
        }

        unset($data['idempotency_key']);
        $referralData = $data['referral'] ?? null;
        unset($data['referral']);

        if ($v2) {
            // The visit-level follow-up first: normalizeReferralDisposition
            // reads the bhcFollowUp it stores (CarePlan::keepsFollowUpWithReferral).
            $this->applyV2NextActions($data, $carePlan);
            if (! $this->isReferralDisposition($data, $referralData, true)) {
                $referralData = null;
            }
            if ($this->isReferralDisposition($data, $referralData, true)) {
                $this->normalizeReferralDisposition($data);
            }
        } elseif (! $rhuItr) {
            $this->castBhcFollowUpFlags($data);
            if ($this->isReferralDisposition($data, $referralData)) {
                $this->normalizeReferralDisposition($data);
            } else {
                $this->requireConcernFollowUp($data);
            }
        }

        $this->normalizeVisitTypeData($request, $data, true);
        $this->normalizeMaternalSupplements($request, $data);
        $this->normalizeFamilyPlanningData($data);
        $this->normalizeSurveillanceData($data);
        $this->normalizeDiagnosisReporting($data, $v2 || $rhuItr);
        if (! $v2 && ! $rhuItr) {
            $this->applyRecheckReason($data);
            $this->normalizeConcernActions($data);
        }
        $dispensedMedicines = $data['dispensed_medicines'] ?? [];
        unset($data['dispensed_medicines']);

        $data['created_by'] = $request->user()->id;
        $data['assessed_by'] = $request->user()->id;
        $data['finalized_by'] = $request->user()->id;
        $data['finalized_at'] = now();
        $data['items_planned'] = $dispensedMedicines;
        $data['idempotency_key'] = $idempotencyKey;
        $data['idempotency_hash'] = $idempotencyHash;
        $data['barangay_health_center_id'] = $patient->barangay_health_center_id;
        if ($request->user()->isBhc()) {
            // Ownership rule: an RHU id marks a record as RHU-owned, so a BHC
            // visit never carries one, even for a patient who also has an RHU.
            $data['rural_health_unit_id'] = null;
        } elseif (! $rhuItr) {
            $data['rural_health_unit_id'] = $patient->rural_health_unit_id;
        }
        if (empty($data['date_recorded']) && filled($consultationUuid)) {
            $linkedPaper = app(PaperIntakeService::class)->findForFinalization(null, $consultationUuid);
            if ($linkedPaper?->visit_date) {
                $data['date_recorded'] = $linkedPaper->visit_date->toDateString();
            }
        }
        $data['date_recorded'] ??= now();
        $data['tb_assessment_authority'] = app(\App\Services\TbClinicalAuthority::class)
            ->finalizationAttestation($request->user(), $data['diagnoses'] ?? []);
        if ($rhuItr && is_array($data['monitoring_data'] ?? null)) {
            // After the idempotency hash: authorizedAt must not change a retry's payload hash.
            $data['monitoring_data'] = app(\App\Services\PrescriptionClinicalAuthority::class)
                ->applyToMonitoringData($request->user(), $data['monitoring_data']);
        }

        try {
            $record = DB::transaction(function () use (
                $data,
                $dispensedMedicines,
                $referralData,
                $patient,
                $request,
                $followUpTasks,
                $referralCreation,
                $conditionCardReferrals,
                $auditLogger,
                $idempotencyKey,
                $drafts,
                $draftPublicId,
                $monitoring,
                $carePlan,
                $backgroundUpdate,
                $patientBackground,
                $conditionConfirmations,
                $legacyDiscontinuations,
                $legacyReview,
                $patientConditions,
                $v2,
                $rhuItr,
                $visit
            ) {
                $lockedDraft = $draftPublicId
                    ? $drafts->lockForOfficialSave(
                        $request->user(),
                        $draftPublicId,
                        (int) $patient->id,
                        $data['category'] ?? null
                    )
                    : null;
                $lockedFollowUpTask = $followUpTasks->lockTaskForProcessing(
                    $data,
                    $patient,
                    $request->user()
                );
                $additionalTasks = $followUpTasks->lockAdditionalTasks(
                    $carePlan['continued_follow_up_task_ids'] ?? [],
                    $patient,
                    $request->user(),
                    $lockedFollowUpTask
                );
                if ($v2) {
                    $tasks = $additionalTasks->values();
                    if ($lockedFollowUpTask !== null) {
                        $tasks->push($lockedFollowUpTask);
                    }
                    $concernIds = \App\Services\ContinuedConcerns::concernTaskIds($tasks);
                    $decisions = \App\Services\ContinuedConcerns::withoutServiceDecisions($carePlan['continued_concerns'] ?? [], $tasks);
                    $validator = \Illuminate\Support\Facades\Validator::make([], []);
                    $validator->after(fn ($validator) => \App\Services\ContinuedConcerns::validate($validator, $concernIds, $decisions, \App\Services\FollowUpSchedules::fromMonitoringData($data['monitoring_data'])));
                    $validator->validate();
                    $data['monitoring_data']['continuedConcerns'] = \App\Services\ContinuedConcerns::snapshot($decisions, $tasks);
                }
                // A save that confirms conditions or changes monitoring locks the
                // patient row first - the order PatientConditions::apply uses -
                // so two such saves cannot deadlock on the rows below.
                if (($data['monitoring_data']['bodyFindingReassessments'] ?? []) !== []
                    || $conditionConfirmations !== []
                    || $legacyDiscontinuations !== []
                    || ($carePlan['continued_monitoring_ids'] ?? []) !== []
                    || ($carePlan['start_monitoring_condition_ids'] ?? []) !== []) {
                    Patient::query()->whereKey($patient->id)->lockForUpdate()->firstOrFail();
                }
                if (isset($data['monitoring_data']['bodyFindingReassessments'])) {
                    $data['monitoring_data']['bodyFindingReassessments'] = app(\App\Services\BodyFindingReassessments::class)
                        ->snapshots($patient, $request->user(), $data['monitoring_data']['bodyFindingReassessments']);
                }
                // Continued rows first, then the conditions being started - each
                // in id order, so concurrent saves lock in the same order.
                $continuedMonitorings = $monitoring->lockContinued($patient, $carePlan['continued_monitoring_ids'] ?? []);
                $startingConditions = $monitoring->lockStarting($patient, $carePlan['start_monitoring_condition_ids'] ?? [], $request->user());
                // Background sections reviewed in this consultation go first: a
                // stale edited section throws a 409 before anything is written.
                $backgroundChanges = $backgroundUpdate !== null
                    ? $patientBackground->apply(
                        $patient,
                        $backgroundUpdate,
                        $request->user(),
                        Carbon::parse($data['date_recorded'])->toDateString()
                    )
                    : [];
                $patient->refresh();
                $record = HealthRecord::create([
                    ...$data,
                    'encoded_by' => $lockedDraft?->owner_user_id ?? $request->user()->id,
                    'background_changes' => $backgroundChanges ?: null,
                    'history_snapshot' => PatientBackground::visitSnapshot(
                        $patient,
                        $backgroundChanges,
                        PatientBackground::visitIncludesMaternal($data)
                    ),
                ]);
                if ($rhuItr || $v2) {
                    app(\App\Services\LaboratoryEvidenceService::class)->finalize($request, $record, $data['laboratory_tests'] ?? []);
                }
                // Discontinue first: a legacy row being discontinued must not be
                // auto-linked by a confirmation of the same condition.
                if ($legacyDiscontinuations !== []) {
                    $legacyReview->discontinue(
                        $request,
                        $patient,
                        $legacyDiscontinuations,
                        PatientCondition::SOURCE_RHU_RECORD,
                        $record->id,
                        $record->id
                    );
                }
                $confirmedConditions = collect();
                if ($conditionConfirmations !== []) {
                    $confirmedConditions = $patientConditions->apply(
                        $patient,
                        $conditionConfirmations,
                        $request->user(),
                        PatientCondition::SOURCE_RHU_RECORD,
                        $record->id,
                        'condition_confirmations',
                        $request
                    );
                }
                if ($rhuItr) {
                    $handoffs = app(\App\Services\MonitoringHandoffService::class);
                    $handoffs->createFromFinalize(
                        $request,
                        $patient,
                        $record,
                        $data['diagnoses'] ?? [],
                        $confirmedConditions,
                        $visit
                    );
                    $handoffs->createServiceHandoffsFromFinalize(
                        $request,
                        $patient,
                        $record,
                        $carePlan['service_handoffs'] ?? [],
                        $visit
                    );
                    // Referral visits: Manage to BHC / No further follow-up close the
                    // referral so the BHC gets monitoring request or closure notes.
                    if ($visit?->referral_id) {
                        app(ReferralWorkflowService::class)->completeFromRhuCarePlan(
                            $request,
                            (int) $visit->referral_id,
                            $data['diagnoses'] ?? [],
                            $request->user(),
                            $carePlan['service_handoffs'] ?? []
                        );
                    }
                }
                $monitoredNow = $monitoring->apply(
                    $patient,
                    $record,
                    $continuedMonitorings,
                    $startingConditions,
                    $carePlan['monitoring_stops'] ?? [],
                    $request->user(),
                    $carePlan['monitoring_referrals'] ?? []
                );
                if ($request->user()?->isBhc()) {
                    $selectedPrograms = $data['monitoring_data']['selectedPrograms']
                        ?? $data['monitoring_data']['selected_programs']
                        ?? [];
                    if (is_array($selectedPrograms) && $selectedPrograms !== []) {
                        app(\App\Services\MonitoringHandoffService::class)->markServiceMonitoringActive(
                            $patient,
                            $request->user(),
                            $selectedPrograms
                        );
                    }
                }
                $confirmedItems = array_values(array_filter($dispensedMedicines, fn ($item) => ($item['confirmed_given'] ?? false) === true));
                foreach ($data['immunization_data']['vaccineEntries'] ?? [] as $entry) {
                    if (($entry['confirmedGiven'] ?? false) === true) {
                        $confirmedItems[] = ['medicine_id' => $entry['medicineId'], 'quantity' => $entry['inventoryQuantity'], 'remarks' => 'Administered: '.($entry['vaccineName'] ?? 'vaccine'), ...(array_key_exists('allocations', $entry) ? ['allocations' => $entry['allocations'], 'override_reason' => $entry['override_reason'] ?? null] : [])];
                    }
                }
                if ($confirmedItems !== []) {
                    $this->medicineStock->dispense($request, $record, $confirmedItems);
                }
                // Pending inventory reconciliation only — no stock deduction here.
                if ($rhuItr) {
                    app(\App\Services\RhuServiceUsageService::class)->syncPendingFromRecord($record);
                }
                $followUpTasks->syncRecord($record, $request->user(), $lockedFollowUpTask);
                foreach (\App\Models\FollowUpTask::where('health_record_id', $record->id)->get(['id']) as $scheduledTask) {
                    $auditLogger->log($request, 'follow_up_scheduled', 'follow_up_tasks', "Scheduled follow-up task {$scheduledTask->id} for health record {$record->id}.");
                }
                $followUpTasks->fulfillParentTask($record, $request->user(), $lockedFollowUpTask);
                $followUpTasks->fulfillTasks($additionalTasks, $record, $request->user());
                $monitoring->linkFollowUpTask($record, $monitoredNow);

                if ($v2 && filter_var($carePlan['shared_condition_referral'] ?? false, FILTER_VALIDATE_BOOLEAN) && is_array($referralData)) {
                    // One referral covers only referred cards and referred monitorings;
                    // the visit's full complaint and treatment remain context.
                    $names = collect($data['diagnoses'] ?? [])
                        ->where('clinicalOutcome', 'refer_to_rhu')->pluck('name')
                        ->merge(collect($data['monitoring_data']['continuedConcerns'] ?? [])->where('careOutcome', 'refer_to_rhu')->pluck('purpose'))
                        ->merge($continuedMonitorings->only($carePlan['monitoring_referrals'] ?? [])->pluck('condition_name'))
                        ->filter()->unique()->values();
                    if ($names->isNotEmpty()) {
                        $referralData['initial_diagnosis'] = $names->implode('; ');
                    }
                    $referralData['chief_complaint'] = $record->chief_complaint;
                    $referralData['initial_action_taken'] = $record->treatment_notes;
                }
                if (is_array($referralData)) {
                    try {
                        $referral = $referralCreation->create($request, $patient, [
                            ...$referralData,
                            'client_submission_id' => "health-record:{$idempotencyKey}",
                        ], $record);
                        $record->update([
                            'monitoring_data' => [
                                ...($record->monitoring_data ?? []),
                                'linkedTrackingId' => $referral->tracking_id,
                                'referralTrackingId' => $referral->tracking_id,
                            ],
                        ]);
                    } catch (ReferralSubmissionBlockedException $exception) {
                        if ($exception->blockCode !== 'NO_PROVIDER_AVAILABLE') {
                            throw $exception;
                        }
                        $route = app(ReferralRoutingService::class)->resolveForBhc($request->user(), $referralData['rural_health_unit_id'] ?? null);
                        $hold = app(ReferralHoldService::class)->recordBlockedAttempt($request->user(), $patient, $route['bhc']->id, $route['rhu'], [...$referralData, 'health_record_id' => $record->id]);
                        $record->update(['monitoring_data' => [...($record->monitoring_data ?? []), 'pendingReferral' => $referralData, 'referralHoldId' => $hold->id, 'referralStatus' => 'Awaiting Doctor Availability', 'submissionStatus' => 'Not Yet Submitted']]);
                    } catch (\Symfony\Component\HttpKernel\Exception\HttpExceptionInterface $exception) {
                        if ($v2 && filter_var($carePlan['shared_condition_referral'] ?? false, FILTER_VALIDATE_BOOLEAN) && $exception->getStatusCode() === 422) {
                            throw \Illuminate\Validation\ValidationException::withMessages(['referral.rural_health_unit_id' => $exception->getMessage()]);
                        }
                        throw $exception;
                    }
                }

                // After the referral or the hold exists, so a blocked referral is audited too.
                if ($v2 && ! filter_var($carePlan['shared_condition_referral'] ?? false, FILTER_VALIDATE_BOOLEAN)) {
                    $conditionCardReferrals->create($request, $patient, $record, $idempotencyKey);
                }
                if (is_array($referralData)) {
                    $this->auditSharedReferral($request, $auditLogger, $record, $data['diagnoses'] ?? [], $carePlan, $continuedMonitorings, $v2);
                }

                $auditLogger->log($request, 'created', 'health_records', "Created health record {$record->id}.");
                if (filled($record->consultation_uuid)) {
                    $keys = app(\App\Services\FormDraftRecoveryKeyService::class);
                    $keys->bindClinicalIdentity(
                        $record->consultation_uuid,
                        $request->user()->isRhu() ? 'rhu:'.$request->user()->rural_health_unit_id : 'bhc:'.$request->user()->barangay_health_center_id,
                        $visit ? 'visit:'.$visit->id : 'patient:'.$patient->id,
                    );
                    $keys->retireClinicalIdentity($record->consultation_uuid, 'consumed');
                }
                if ($lockedDraft !== null) {
                    $drafts->consumeLocked(
                        $request->user(),
                        $lockedDraft,
                        (int) $record->id
                    );
                    $this->auditDraftConsumed(
                        $request,
                        $auditLogger,
                        $lockedDraft
                    );
                }
                app(PaperIntakeService::class)->bindFinalizedRecord(
                    $request->user(),
                    $record,
                    $lockedDraft,
                    $request,
                    $auditLogger
                );
                if ($visit !== null && filled($record->consultation_uuid)) {
                    app(RhuVisitQueueService::class)->completeConsultation(
                        $request->user(),
                        $visit,
                        (string) $record->consultation_uuid
                    );
                }

                return $record;
            });
        } catch (DraftFinalizationConflictException $exception) {
            $record = HealthRecord::query()
                ->where('created_by', $request->user()->id)
                ->where('idempotency_key', $idempotencyKey)
                ->first();

            if ($record !== null) {
                return $this->replayResponse(
                    $request,
                    $record,
                    $idempotencyHash,
                    $legacyIdempotencyHash
                );
            }

            throw $exception;
        } catch (QueryException $exception) {
            if ($this->isConsultationUuidConflict($exception)) {
                // Lost the race to a concurrent save of this consultation, or
                // the uuid belongs to another user. Only the caller's OWN record
                // is ever identified; someone else's stays invisible.
                $recorded = HealthRecord::query()
                    ->where('created_by', $request->user()->id)
                    ->where('consultation_uuid', $consultationUuid)
                    ->first();

                return $this->consultationAlreadyRecordedResponse($recorded);
            }

            if ($this->isMonitoringConflict($exception)) {
                return response()->json([
                    'message' => 'This condition was just put under monitoring by another save. Please save again.',
                    'code' => 'CONDITION_MONITORING_CONFLICT',
                ], 409);
            }

            if (! $this->isIdempotencyConflict($exception)) {
                throw $exception;
            }

            $record = HealthRecord::where('idempotency_key', $idempotencyKey)->first();
            if (! $record || (int) $record->created_by !== (int) $request->user()->id) {
                return $this->idempotencyConflictResponse(
                    'This submission key is not available for this health-record save.',
                    'IDEMPOTENCY_KEY_UNAVAILABLE'
                );
            }

            $response = $this->replayResponse(
                $request,
                $record,
                $idempotencyHash,
                $legacyIdempotencyHash
            );

            return $response;
        }

        if ($record->dispensedMedicines()->exists()) {
            if ($rhuItr) {
                $this->cache->invalidateRhuMedicineDisplay((int) $record->rural_health_unit_id);
            } else {
                $this->cache->invalidateBhcMedicineDisplay((int) $patient->barangay_health_center_id);
            }
        }
        foreach ($record->referrals()->get() as $referral) {
            $this->cache->invalidateReferralReports($referral);
        }

        return $this->storeResponse($record, false, 201);
    }

    public function show(
        Request $request,
        HealthRecord $healthRecord,
        FollowUpEpisodeService $episodes
    ) {
        // Read-only detail uses the same access as the patient's history.
        // Mutation endpoints retain their existing authorizeHealthRecord guard.
        $this->facilityAccess->authorizePatient($request->user(), $healthRecord->patient);
        abort_unless($this->facilityAccess->scopePatientHealthRecords(HealthRecord::query(), $request->user())
            ->whereKey($healthRecord->id)->exists(), 403, 'This resource is outside your assigned facility.');
        $episode = $episodes->forRecord($healthRecord, $request->user());

        if (StoredFunction::available() && $request->user()->isAdmin()) {
            $data = StoredFunction::selectJson(
                'SELECT akay_health_record_details(?, ?, ?, ?) AS data',
                [
                    $healthRecord->id,
                    $request->user()->role,
                    $request->user()->barangay_health_center_id,
                    $request->user()->rural_health_unit_id,
                ]
            );

            abort_unless($data, 404);

            $data['dispensed_medicines'] = $healthRecord->dispensedMedicines()->latest()->get();
            $data['follow_up_episode'] = $episode;
            $data['prescription_prescriber'] = app(\App\Services\PrescriptionClinicalAuthority::class)->printPrescriber($healthRecord);
            $data['paper_intake'] = app(PaperIntakeService::class)->forHealthRecord($request->user(), $healthRecord);

            return response()->json(['data' => $data]);
        }

        $data = $healthRecord->load([
            'patient',
            'creator:id,name,staff_role,specialization',
            'dispensedMedicines',
            ...HealthRecord::OUTCOME_RELATIONS,
            'referrals' => fn ($query) => $this->facilityAccess
                ->scopeReferrals($query, $request->user()),
        ])->toArray();
        $data['follow_up_episode'] = $episode;
        $data['prescription_prescriber'] = app(\App\Services\PrescriptionClinicalAuthority::class)->printPrescriber($healthRecord);
        $data['paper_intake'] = app(PaperIntakeService::class)->forHealthRecord($request->user(), $healthRecord);

        return response()->json(['data' => $data]);
    }

    /**
     * Stream the DS-TB Treatment Card (DOH Form 4b) as a PDF.
     */
    public function tbCardPdf(Request $request, HealthRecord $healthRecord)
    {
        $this->facilityAccess->authorizeHealthRecord($request->user(), $healthRecord);

        $healthRecord->load('patient');

        abort_unless(is_array($healthRecord->tb_data), 404, 'This record has no TB treatment card.');

        $pdf = Pdf::loadView('pdf.tb-treatment-card', [
            'record' => $healthRecord,
            'patient' => $healthRecord->patient,
            'tb' => $healthRecord->tb_data,
            'universalLaboratoryTests' => app(\App\Services\LaboratoryEvidenceService::class)->present($healthRecord),
        ])->setPaper('legal', 'landscape');

        $caseNumber = $healthRecord->tb_data['diagnosis']['tbCaseNumber'] ?? $healthRecord->id;
        $filename = 'DS-TB-Treatment-Card-'.preg_replace('/[^A-Za-z0-9_-]/', '', (string) $caseNumber).'.pdf';

        return $pdf->stream($filename);
    }

    public function update(
        HealthRecordRequest $request,
        HealthRecord $healthRecord,
        AuditLogger $auditLogger,
        FollowUpTaskSyncService $followUpTasks
    ) {
        $this->facilityAccess->authorizeHealthRecord($request->user(), $healthRecord);
        abort(409, 'Finalized records are read-only. Add a documented correction instead.');
    }

    public function dispenseMedicines(Request $request, HealthRecord $healthRecord)
    {
        $this->facilityAccess->authorizeHealthRecord($request->user(), $healthRecord);
        $data = $request->validate(
            [
                'dispensed_medicines' => ['nullable', 'array'],
                'dispensed_medicines.*.medicine_id' => ['required', 'integer', 'exists:medicines,id'],
                'dispensed_medicines.*.quantity' => ['required', 'integer', 'min:1', 'max:2147483647'],
                'dispensed_medicines.*.unit' => ['nullable', 'string', 'max:50'],
                'dispensed_medicines.*.remarks' => ['nullable', 'string'],
            'dispensed_medicines.*.allocations' => ['sometimes', 'array'],
            'dispensed_medicines.*.allocations.*.expiry_group_id' => ['required', 'integer', 'min:1'],
            'dispensed_medicines.*.allocations.*.quantity' => ['required', 'integer', 'min:1', 'max:2147483647'],
            'dispensed_medicines.*.override_reason' => ['nullable', 'string', 'max:1000'],
            ],
            [
                'dispensed_medicines.*.medicine_id.required' => 'Please select a medicine.',
                'dispensed_medicines.*.medicine_id.exists' => 'Medicine stock changed. Please refresh and try again.',
                'dispensed_medicines.*.quantity.required' => 'Quantity must be greater than 0.',
                'dispensed_medicines.*.quantity.integer' => 'Quantity must be a whole number.',
                'dispensed_medicines.*.quantity.min' => 'Quantity must be greater than 0.',
            ]
        );

        DB::transaction(function () use ($request, $healthRecord, $data): void {
            $lockedRecord = HealthRecord::query()
                ->whereKey($healthRecord->id)
                ->lockForUpdate()
                ->firstOrFail();
            $this->facilityAccess->authorizeHealthRecord($request->user(), $lockedRecord);
            abort_if(
                $lockedRecord->dispensedMedicines()->exists(),
                422,
                'Medicines have already been dispensed for this health record.'
            );

            $this->medicineStock->dispense(
                $request,
                $lockedRecord,
                $data['dispensed_medicines'] ?? []
            );
        });
        if (($data['dispensed_medicines'] ?? []) !== []) {
            if ($request->user()->isRhu()) {
                $this->cache->invalidateRhuMedicineDisplay((int) $healthRecord->rural_health_unit_id);
            } else {
                $this->cache->invalidateBhcMedicineDisplay((int) $healthRecord->barangay_health_center_id);
            }
        }

        return response()->json(['data' => $healthRecord->fresh()->load([
            'patient',
            'dispensedMedicines',
            ...HealthRecord::OUTCOME_RELATIONS,
        ])]);
    }

    public function destroy(Request $request, HealthRecord $healthRecord)
    {
        $this->facilityAccess->authorizeHealthRecord($request->user(), $healthRecord);
        abort(409, 'Finalized records cannot be deleted. Add a documented correction instead.');
    }

    private function normalizeVisitTypeData(
        Request $request,
        array &$data,
        bool $defaultInitial = false,
        ?HealthRecord $record = null
    ): void {
        if (! $defaultInitial && ! array_key_exists('visit_type', $data) && ! array_key_exists('parent_health_record_id', $data)) {
            return;
        }

        $data['visit_type'] ??= empty($data['parent_health_record_id'])
            ? 'initial_consultation'
            : 'follow_up_visit';

        if ($data['visit_type'] === 'follow_up_visit') {
            // RHU/BHC clients can know the selected pending task before the parent
            // record id is resolved. Derive the parent from that task so finalization
            // does not fail with a missing parent while still requiring the task to
            // match during lockTaskForProcessing().
            if (empty($data['parent_health_record_id'])) {
                $monitoringData = is_array($data['monitoring_data'] ?? null) ? $data['monitoring_data'] : [];
                $taskId = $monitoringData['followUpTaskId']
                    ?? $monitoringData['follow_up_task_id']
                    ?? $monitoringData['followUpId']
                    ?? $monitoringData['follow_up_id']
                    ?? null;
                if (filter_var($taskId, FILTER_VALIDATE_INT) && (int) $taskId > 0) {
                    $linkedTask = FollowUpTask::query()->find((int) $taskId);
                    if ($linkedTask?->health_record_id) {
                        $data['parent_health_record_id'] = $linkedTask->health_record_id;
                    }
                }
            }

            abort_if(empty($data['parent_health_record_id']), 422, 'Follow-up visits must be linked to an original health record.');

            $parentRecord = HealthRecord::findOrFail($data['parent_health_record_id']);
            $this->facilityAccess->authorizeHealthRecord($request->user(), $parentRecord);
            abort_unless(
                (int) $parentRecord->patient_id === (int) ($data['patient_id'] ?? $record?->patient_id),
                422,
                'Follow-up visits must be linked to a record for the same patient.'
            );
        }

        if ($data['visit_type'] === 'initial_consultation') {
            $data['parent_health_record_id'] = null;
        }
    }

    private function normalizeMaternalSupplements(Request $request, array &$data): void
    {
        if (! array_key_exists('maternal_data', $data) || ! is_array($data['maternal_data'])) {
            return;
        }

        $supplements = $data['maternal_data']['supplements_given'] ?? null;
        if (! is_array($supplements)) {
            return;
        }

        $user = $request->user();
        $data['maternal_data']['supplements_given'] = array_values(array_map(
            fn (array $supplement): array => [
                ...$supplement,
                'supplement_type' => $supplement['supplement_type'] ?? '',
                'supplement_name' => $supplement['supplement_name'] ?? '',
                'quantity' => $supplement['quantity'] ?? null,
                'unit' => $supplement['unit'] ?? '',
                'date_given' => $supplement['date_given'] ?? null,
                'remarks' => $supplement['remarks'] ?? '',
                'given_by_id' => $supplement['given_by_id'] ?? $user?->id,
                'given_by_name' => $supplement['given_by_name'] ?? $user?->name,
            ],
            $supplements
        ));
    }

    /**
     * Legacy clients only: derives the HFMD mirror fields from surveillanceTags.
     * (hfmdSurveillance, surveillanceCategory, diseaseSurveillanceCategory and
     * their snake_case aliases.) Current clients flag diagnoses[].includeInSurveillance
     * and never send surveillanceTags, so this does nothing for them; a save
     * with no surveillanceTags key leaves the legacy keys exactly as sent.
     */
    private function normalizeSurveillanceData(array &$data): void
    {
        if (! array_key_exists('monitoring_data', $data) || ! is_array($data['monitoring_data'])) {
            return;
        }
        if (! array_key_exists('surveillanceTags', $data['monitoring_data'])) {
            return;
        }

        $tags = $data['monitoring_data']['surveillanceTags'];
        $tags = is_array($tags) ? array_values(array_unique(array_filter($tags, 'is_string'))) : [];
        $data['monitoring_data']['surveillanceTags'] = $tags;

        $hfmd = in_array('hfmd', $tags, true);
        $category = $hfmd ? 'hfmd' : null;
        $data['monitoring_data']['hfmdSurveillance'] = $hfmd;
        $data['monitoring_data']['hfmd_surveillance'] = $hfmd;
        $data['monitoring_data']['surveillanceCategory'] = $category;
        $data['monitoring_data']['surveillance_category'] = $category;
        $data['monitoring_data']['diseaseSurveillanceCategory'] = $category;
        $data['monitoring_data']['disease_surveillance_category'] = $category;
    }

    /**
     * When the diagnoses carry reportAs (the per-diagnosis Morbidity /
     * Notifiable choice), they are authoritative: the visit-level mirrors
     * (morbidityReportingStatus, includeInMorbidityReport, isNotifiableDisease
     * and their snake_case aliases) are derived from them here - notifiable if
     * any diagnosis is notifiable, else morbidity if any is morbidity, else
     * not_included - so every existing reader keeps working. A save whose
     * diagnoses carry no reportAs key at all (the follow-up form's free-text
     * assessment, or an older client) leaves the visit-level keys exactly as
     * the client sent them, mirroring normalizeSurveillanceData.
     * A v2 save ($alwaysDerive) always writes the mirrors from its entries -
     * with no entries that is not_included / false, never the client's value.
     */
    private function normalizeDiagnosisReporting(array &$data, bool $alwaysDerive = false): void
    {
        $diagnoses = array_values(array_filter($data['diagnoses'] ?? [], 'is_array'));
        $reported = array_filter($diagnoses, fn (array $diagnosis) => array_key_exists('reportAs', $diagnosis));
        if ($reported === [] && ! $alwaysDerive) {
            return;
        }

        $status = ReportingEntries::visitStatus($reported);

        $monitoringData = is_array($data['monitoring_data'] ?? null) ? $data['monitoring_data'] : [];
        $monitoringData['morbidityReportingStatus'] = $status;
        $monitoringData['morbidity_reporting_status'] = $status;
        $monitoringData['includeInMorbidityReport'] = $status !== 'not_included';
        $monitoringData['include_in_morbidity_report'] = $status !== 'not_included';
        $monitoringData['isNotifiableDisease'] = $status === 'notifiable';
        $monitoringData['is_notifiable_disease'] = $status === 'notifiable';
        $data['monitoring_data'] = $monitoringData;
    }

    private function normalizeFamilyPlanningData(array &$data, ?HealthRecord $record = null): void
    {
        $category = $data['category'] ?? $record?->category;
        $categoryKey = strtolower(trim((string) $category));

        $programs = $data['monitoring_data']['selectedPrograms'] ?? $record?->monitoring_data['selectedPrograms'] ?? [];
        if ($categoryKey !== 'family planning' && ! in_array('Family Planning', $programs, true)) {
            if (array_key_exists('category', $data) || $record === null) {
                $data['family_planning_data'] = null;
            }

            return;
        }

        if (! array_key_exists('family_planning_data', $data)) {
            return;
        }

        if (! is_array($data['family_planning_data'])) {
            $data['family_planning_data'] = [];

            return;
        }

        $familyPlanning = $data['family_planning_data'];
        $data['family_planning_data'] = [
            'clientType' => $familyPlanning['clientType'] ?? $familyPlanning['client_type'] ?? null,
            'client_type' => $familyPlanning['client_type'] ?? $familyPlanning['clientType'] ?? null,
            'methodUsed' => $familyPlanning['methodUsed'] ?? $familyPlanning['method_used'] ?? null,
            'method_used' => $familyPlanning['method_used'] ?? $familyPlanning['methodUsed'] ?? null,
            'previousMethod' => $familyPlanning['previousMethod'] ?? $familyPlanning['previous_method'] ?? null,
            'previous_method' => $familyPlanning['previous_method'] ?? $familyPlanning['previousMethod'] ?? null,
            'fpVisitType' => $familyPlanning['fpVisitType'] ?? $familyPlanning['fp_visit_type'] ?? $familyPlanning['visitType'] ?? $familyPlanning['visit_type'] ?? null,
            'fp_visit_type' => $familyPlanning['fp_visit_type'] ?? $familyPlanning['fpVisitType'] ?? $familyPlanning['visitType'] ?? $familyPlanning['visit_type'] ?? null,
            'visitType' => $familyPlanning['visitType'] ?? $familyPlanning['visit_type'] ?? $familyPlanning['fpVisitType'] ?? $familyPlanning['fp_visit_type'] ?? null,
            'visit_type' => $familyPlanning['visit_type'] ?? $familyPlanning['visitType'] ?? $familyPlanning['fpVisitType'] ?? $familyPlanning['fp_visit_type'] ?? null,
            'source' => $familyPlanning['source'] ?? null,
            'dateRegistered' => $familyPlanning['dateRegistered'] ?? $familyPlanning['date_registered'] ?? null,
            'date_registered' => $familyPlanning['date_registered'] ?? $familyPlanning['dateRegistered'] ?? null,
            'dateOfVisit' => $familyPlanning['dateOfVisit'] ?? $familyPlanning['date_of_visit'] ?? null,
            'date_of_visit' => $familyPlanning['date_of_visit'] ?? $familyPlanning['dateOfVisit'] ?? null,
            'nextAppointmentDate' => $familyPlanning['nextAppointmentDate'] ?? $familyPlanning['next_appointment_date'] ?? null,
            'next_appointment_date' => $familyPlanning['next_appointment_date'] ?? $familyPlanning['nextAppointmentDate'] ?? null,
            'remarks' => $familyPlanning['remarks'] ?? $familyPlanning['notes'] ?? null,
            'actionTaken' => $familyPlanning['actionTaken'] ?? $familyPlanning['action_taken'] ?? null,
            'action_taken' => $familyPlanning['action_taken'] ?? $familyPlanning['actionTaken'] ?? null,
            'hasClinicalConcern' => $familyPlanning['hasClinicalConcern'] ?? $familyPlanning['has_clinical_concern'] ?? false,
            'has_clinical_concern' => $familyPlanning['has_clinical_concern'] ?? $familyPlanning['hasClinicalConcern'] ?? false,
            'concern' => $familyPlanning['concern'] ?? null,
            'findings' => $familyPlanning['findings'] ?? null,
            'adviceGiven' => $familyPlanning['adviceGiven'] ?? $familyPlanning['advice_given'] ?? null,
            'advice_given' => $familyPlanning['advice_given'] ?? $familyPlanning['adviceGiven'] ?? null,
        ];
    }

    private function isReferralDisposition(
        array $data,
        mixed $referralData,
        bool $v2 = false
    ): bool {
        if ($v2) {
            return filter_var($data['needs_referral'] ?? false, FILTER_VALIDATE_BOOLEAN);
        }

        return ($data['needs_referral'] ?? false) === true
            || is_array($referralData);
    }

    /**
     * The follow-up reason a Recheck concern implies ("Recheck: A; B"), with
     * whatever the worker typed after it. Follow-up and Refer concerns add none.
     */
    private function applyRecheckReason(array &$data): void
    {
        $reason = \App\Services\CarePlan::recheckReason($data['diagnoses'] ?? []);
        if ($reason === null) {
            return;
        }
        $monitoringData = $data['monitoring_data'] ?? [];
        $typed = trim((string) ($monitoringData['followUpReason'] ?? ''));
        $data['monitoring_data'] = [
            ...$monitoringData,
            'followUpReason' => $typed === '' ? $reason : "$reason — $typed",
        ];
    }

    /**
     * The request's boolean rule accepts 1 / "1" / "true"; store and read
     * bhcFollowUp as a real boolean from here on (CarePlan compares it strictly).
     * Runs before anything that reads the flag.
     */
    private function castBhcFollowUpFlags(array &$data): void
    {
        if (! is_array($data['diagnoses'] ?? null)) {
            return;
        }
        $data['diagnoses'] = array_map(
            fn ($diagnosis) => is_array($diagnosis) && array_key_exists('bhcFollowUp', $diagnosis)
                ? [...$diagnosis, 'bhcFollowUp' => filter_var($diagnosis['bhcFollowUp'], FILTER_VALIDATE_BOOLEAN)]
                : $diagnosis,
            $data['diagnoses']
        );
    }

    /**
     * Stored form of the per-concern actions: a stale tab's recheck becomes
     * follow_up (its reason prefix is already applied), and bhcFollowUp is
     * kept only on Refer to RHU.
     */
    private function normalizeConcernActions(array &$data): void
    {
        if (! is_array($data['diagnoses'] ?? null)) {
            return;
        }
        $data['diagnoses'] = array_map(
            fn ($diagnosis) => is_array($diagnosis) && ! \App\Services\CarePlan::refers($diagnosis['carePlan'] ?? null)
                ? Arr::except($diagnosis, ['bhcFollowUp'])
                : $diagnosis,
            \App\Services\CarePlan::normalizeTransitionValues($data['diagnoses'])
        );
    }

    /**
     * A concern that schedules a BHC follow-up promises a return visit, so a
     * non-referral visit must read Follow-up Required - the status
     * FollowUpTaskSyncService schedules a task from - whatever the client sent.
     */
    private function requireConcernFollowUp(array &$data): void
    {
        $returns = collect($data['diagnoses'] ?? [])->contains(
            fn ($diagnosis) => \App\Services\CarePlan::schedulesBhcFollowUp($diagnosis)
        );
        if (! $returns) {
            return;
        }
        $data['monitoring_data'] = [
            ...($data['monitoring_data'] ?? []),
            'followUpStatus' => 'Follow-up Required',
            'follow_up_status' => 'Follow-up Required',
        ];
    }

    /**
     * v2 (bhc_general_v2) visit-level follow-up. The status is server-derived
     * from care_plan.bhc_follow_up; the client's followUpStatus is never
     * trusted. Without the checkbox the visit schedules nothing: every
     * follow-up field is cleared (a service-proposed date such as the EPI next
     * dose stays in its service record) and the status reads 'Completed', the
     * value the BHC frontend already sends for no follow-up. Runs before
     * normalizeReferralDisposition, which reads the stored bhcFollowUp and
     * overrides the status to 'Needs Referral' for a referral.
     *
     * @param  array<string, mixed>  $carePlan
     */
    private function applyV2NextActions(array &$data, array $carePlan): void
    {
        $monitoringData = is_array($data['monitoring_data'] ?? null) ? $data['monitoring_data'] : [];
        $schedules = \App\Services\FollowUpSchedules::forV2Save($monitoringData, $carePlan);
        $followUp = $schedules !== [];

        $first = $schedules[0] ?? null;
        $data['monitoring_data'] = $followUp
            ? [
                ...$monitoringData,
                'bhcFollowUp' => true,
                'followUpStatus' => 'Follow-up Required',
                'follow_up_status' => 'Follow-up Required',
                'followUpSchedules' => \App\Services\FollowUpSchedules::storedList($schedules),
                'followUpDate' => $first['date'],
                'follow_up_date' => $first['date'],
                'followUpTime' => $first['time'],
                'follow_up_time' => $first['time'],
                'followUpReason' => $first['purpose'],
                'follow_up_reason' => $first['purpose'],
            ]
            : [
                ...$monitoringData,
                'bhcFollowUp' => false,
                'followUpStatus' => 'Completed',
                'follow_up_status' => 'Completed',
                'followUpSchedules' => [],
                'followUpDate' => null,
                'follow_up_date' => null,
                'followUpTime' => null,
                'follow_up_time' => null,
                'followUpReason' => null,
                'follow_up_reason' => null,
            ];
    }

    private function normalizeReferralDisposition(array &$data): void
    {
        $monitoringData = $data['monitoring_data'] ?? [];
        // A concern that schedules a BHC follow-up, or a service visit with its next
        // date set: the BHC still owns that next visit, so its follow-up
        // survives the referral (CarePlan::keepsFollowUpWithReferral).
        $keepsFollowUp = \App\Services\CarePlan::keepsFollowUpWithReferral($data['diagnoses'] ?? [], $monitoringData);
        $data['monitoring_data'] = [
            ...$monitoringData,
            'followUpStatus' => 'Needs Referral',
            'follow_up_status' => 'Needs Referral',
            ...($keepsFollowUp ? [] : [
                'followUpDate' => null,
                'follow_up_date' => null,
                'followUpTime' => null,
                'follow_up_time' => null,
            ]),
        ];
    }

    private function replayResponse(
        Request $request,
        HealthRecord $record,
        string $idempotencyHash,
        string $legacyIdempotencyHash
    ) {
        $this->facilityAccess->authorizeHealthRecord($request->user(), $record);

        $storedHash = (string) $record->idempotency_hash;
        if (
            ! hash_equals($storedHash, $idempotencyHash)
            && ! hash_equals($storedHash, $legacyIdempotencyHash)
        ) {
            return $this->idempotencyConflictResponse(
                'This submission key was already used for different health-record data.',
                'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH'
            );
        }

        return $this->storeResponse($record, true, 200);
    }

    private function storeResponse(HealthRecord $record, bool $replay, int $status)
    {
        // One ITR can fulfil several continued follow-ups; the one reported is
        // the parent record's task (the visit's primary follow-up), else the
        // lowest id - never whatever row the database happens to return first.
        $completedFollowUpTaskId = FollowUpTask::query()
            ->where('fulfilled_by_health_record_id', $record->id)
            ->orderByRaw(
                'CASE WHEN health_record_id = ? THEN 0 ELSE 1 END',
                [(int) $record->parent_health_record_id]
            )
            ->orderBy('id')
            ->value('id');
        $nextFollowUpTaskId = FollowUpTask::query()
            ->where('health_record_id', $record->id)
            ->whereNull('fulfilled_at')
            ->value('id');
        $referralId = $record->referrals()->value('id');

        return response()->json([
            'data' => $record->load([
                'patient',
                'creator:id,name,staff_role,specialization',
                'dispensedMedicines',
                'referrals',
                ...HealthRecord::OUTCOME_RELATIONS,
            ]),
            'idempotent_replay' => $replay,
            'result' => [
                'health_record_id' => $record->id,
                'referral_id' => $referralId,
                'completed_follow_up_task_id' => $completedFollowUpTaskId,
                'next_follow_up_task_id' => $nextFollowUpTaskId,
            ],
        ], $status);
    }

    private function idempotencyConflictResponse(string $message, string $code)
    {
        return response()->json([
            'message' => $message,
            'code' => $code,
        ], 409);
    }

    private function isIdempotencyConflict(QueryException $exception): bool
    {
        $sqlState = $exception->errorInfo[0] ?? null;
        $message = strtolower($exception->getMessage());

        return in_array($sqlState, ['23505', '23000'], true)
            && str_contains($message, 'idempotency_key');
    }

    /**
     * The partial unique index "one active monitoring per patient and
     * condition" (condition_monitorings_one_active_idx). PostgreSQL names the
     * index; SQLite names its columns instead ("UNIQUE constraint failed:
     * condition_monitorings.patient_id, condition_monitorings.condition_identity").
     */
    private function isMonitoringConflict(QueryException $exception): bool
    {
        $message = strtolower($exception->getMessage());

        return in_array($exception->errorInfo[0] ?? null, ['23505', '23000'], true)
            && (str_contains($message, 'condition_monitorings_one_active_idx')
                || str_contains($message, 'condition_monitorings.condition_identity'));
    }

    private function isConsultationUuidConflict(QueryException $exception): bool
    {
        $sqlState = $exception->errorInfo[0] ?? null;
        $message = strtolower($exception->getMessage());

        return in_array($sqlState, ['23505', '23000'], true)
            && str_contains($message, 'consultation_uuid');
    }

    /**
     * One consultation, one official record. The caller's own record id is
     * returned so the client can take the encoder to it; a record owned by
     * anyone else is never identified.
     */
    private function consultationAlreadyRecordedResponse(?HealthRecord $record)
    {
        return response()->json([
            'message' => 'This consultation has already been saved as a health record.',
            'code' => 'CONSULTATION_ALREADY_RECORDED',
            'health_record_id' => $record?->id,
        ], 409);
    }

    /**
     * Records that the worker confirmed one referral covers several items
     * (the request already rejected an unconfirmed one). Not a clinical check.
     *
     * @param  array<int, mixed>  $diagnoses
     * @param  array<string, mixed>  $carePlan
     */
    private function auditSharedReferral(
        Request $request,
        AuditLogger $auditLogger,
        HealthRecord $record,
        array $diagnoses,
        array $carePlan,
        \Illuminate\Support\Collection $continuedMonitorings,
        bool $v2 = false
    ): void {
        $monitoringIds = $carePlan['monitoring_referrals'] ?? [];
        $names = [];
        $note = '';
        if ($v2) {
            $refers = filter_var($carePlan['refer_to_rhu'] ?? false, FILTER_VALIDATE_BOOLEAN);
            $selectedPrograms = $record->monitoring_data['selectedPrograms'] ?? $request->input('monitoring_data.selectedPrograms', []);
            $selectedPrograms = is_array($selectedPrograms) ? $selectedPrograms : [];
            $count = \App\Services\CarePlan::v2ReferralSourceCount($diagnoses, $carePlan, $monitoringIds, is_array($selectedPrograms) ? $selectedPrograms : []);
            if ($count < 2) {
                return;
            }
            $cardNames = filter_var($carePlan['shared_condition_referral'] ?? false, FILTER_VALIDATE_BOOLEAN)
                ? collect($diagnoses)->where('clinicalOutcome', 'refer_to_rhu')->pluck('name')->filter()->all()
                : [];
            $serviceNames = collect(\App\Services\CarePlan::v2ServiceReferrals($carePlan, is_array($selectedPrograms) ? $selectedPrograms : []))
                ->map(fn ($key) => $key === 'Maternal' ? 'Prenatal' : $key)
                ->all();
            $names = [...$cardNames, ...$serviceNames];
            if ($names === [] && $refers) {
                $names[] = 'General consultation';
            }
        } else {
            $count = \App\Services\CarePlan::referralItemCount($diagnoses, $monitoringIds);
            if ($count < 2) {
                return;
            }
            foreach ($diagnoses as $diagnosis) {
                if (is_array($diagnosis) && \App\Services\CarePlan::refers($diagnosis['carePlan'] ?? null)) {
                    $names[] = trim((string) ($diagnosis['name'] ?? ''));
                }
            }
        }
        foreach (array_unique(array_map('intval', $monitoringIds)) as $id) {
            $names[] = (string) $continuedMonitorings->get($id)?->condition_name;
        }
        $items = $count === 1 ? 'item' : 'items';
        $auditLogger->log(
            $request,
            'acknowledged',
            'referrals',
            "Shared referral acknowledged for health record {$record->id}: {$count} {$items} (".implode('; ', array_filter($names)).").{$note} Not a clinical compatibility check."
        );
    }

    /**
     * @param  array<int, array<string, mixed>>  $diagnoses
     * @return array<int, array<string, mixed>>
     */
    private function confirmationsFromRhuDiagnoses(array $diagnoses, \App\Models\Patient $patient): array
    {
        $registry = app(\App\Services\ClinicalRegistry::class);
        $confirmations = [];
        foreach ($diagnoses as $entry) {
            if (! is_array($entry)) {
                continue;
            }
            $name = trim((string) ($entry['name'] ?? ''));
            if ($name === '') {
                continue;
            }
            $activate = filter_var($entry['activate'] ?? false, FILTER_VALIDATE_BOOLEAN);
            $nextAction = (string) ($entry['nextAction'] ?? $entry['next_action'] ?? '');
            $manage = $nextAction === 'manage_to_bhc'
                || filter_var($entry['manageToBhc'] ?? $entry['manage_to_bhc'] ?? false, FILTER_VALIDATE_BOOLEAN);
            $match = $registry->matchCondition($name);
            $identity = $registry->conditionIdentity($match['key'] ?? null, $name);
            $existing = \App\Models\PatientCondition::query()
                ->where('patient_id', $patient->id)
                ->where('condition_identity', $identity)
                ->open()
                ->first();
            $alreadyMonitorable = $existing !== null
                && in_array($existing->status, \App\Models\PatientCondition::MONITORABLE_STATUSES, true);
            if ($activate) {
                $management = is_array($entry['tbManagement'] ?? null) ? $entry['tbManagement'] : [];
                $presumptive = ($management['diagnosisType'] ?? null) === 'presumptive_tb';
                $confirmations[] = [
                    'name' => $name,
                    'status' => $presumptive
                        ? \App\Models\PatientCondition::STATUS_UNDER_EVALUATION
                        : \App\Models\PatientCondition::STATUS_ACTIVE,
                    // Presumptive TB stays under evaluation and is never auto-shared for BHC monitoring.
                    'recommend_bhc_monitoring' => $manage && ! $presumptive,
                ];
                continue;
            }
            if ($manage && $alreadyMonitorable) {
                $confirmations[] = [
                    'condition_id' => $existing->id,
                    'status' => $existing->status,
                    'recommend_bhc_monitoring' => true,
                ];
            }
        }

        return $confirmations;
    }

    private function auditDraftConsumed(
        Request $request,
        AuditLogger $auditLogger,
        HealthRecordDraft $draft
    ): void {
        $auditLogger->log(
            $request,
            'draft_consumed',
            'health_record_drafts',
            implode('; ', [
                "draft_public_id={$draft->public_id}",
                "owner_user_id={$draft->owner_user_id}",
                "bhc_id={$draft->barangay_health_center_id}",
                "classification={$draft->classification}",
                "version={$draft->version}",
            ]).'.'
        );
    }
}
