<?php

namespace App\Http\Controllers\Api;

use App\Exceptions\ReferralSubmissionBlockedException;
use App\Http\Controllers\Controller;
use App\Http\Requests\ReferralRequest;
use App\Http\Requests\ReferralStatusRequest;
use App\Http\Requests\RescheduleReferralRequest;
use App\Models\HealthRecord;
use App\Models\Patient;
use App\Models\Referral;
use App\Models\RhuVisitQueueEntry;
use App\Services\AkayCacheService;
use App\Services\FacilityAccessService;
use App\Services\ReferralArrivalSummary;
use App\Services\ReferralCreationService;
use App\Services\ReferralHoldService;
use App\Services\ReferralRescheduleService;
use App\Services\ReferralRoutingService;
use App\Services\ReferralLinkedRecordRedactor;
use App\Services\ReferralWorkflowService;
use App\Support\StoredFunction;
use Illuminate\Database\QueryException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class ReferralController extends Controller
{
    public function __construct(
        private readonly FacilityAccessService $facilityAccess,
        private readonly ReferralRoutingService $referralRouting,
        private readonly AkayCacheService $cache,
        private readonly ReferralLinkedRecordRedactor $linkedRecordRedactor
    ) {
    }

    public function destination(Request $request)
    {
        $bhc = $this->referralRouting->resolveAssignedBhc($request->user());

        return response()->json([
            'data' => [
                'referring_barangay_health_center' => $bhc->only(['id', 'name', 'status']),
                'receiving_rural_health_unit' => $bhc->ruralHealthUnit?->only(['id', 'name', 'status']),
                'destinations' => $this->referralRouting->destinations($request->user()),
            ],
        ]);
    }

    public function index(Request $request)
    {
        if (StoredFunction::available() && $request->user()->isAdmin()) {
            $perPage = $request->integer('per_page', 25);
            $page = max(1, $request->integer('page', 1));
            $rows = StoredFunction::select(
                'SELECT * FROM akay_referral_list(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    $request->user()->role,
                    $request->user()->barangay_health_center_id,
                    $request->user()->rural_health_unit_id,
                    $request->query('status'),
                    $request->query('referral_category'),
                    $request->query('urgency_level'),
                    $request->query('barangay_health_center_id')
                        ? (int) $request->query('barangay_health_center_id')
                        : null,
                    $request->query('search'),
                    $perPage,
                    ($page - 1) * $perPage,
                ]
            );

            $response = StoredFunction::paginatedResponse($rows, $request);
            $response['data'] = array_map(
                fn (?array $item): ?array => $this->stripQrSecrets($item),
                $response['data']
            );

            return response()->json(['data' => $response]);
        }

        $query = $this->scope(Referral::query(), $request)->with(['patient', 'healthRecord', 'barangayHealthCenter', 'ruralHealthUnit', 'feedback']);

        foreach (['status', 'referral_category', 'urgency_level', 'barangay_health_center_id'] as $filter) {
            if ($request->query($filter)) {
                $query->where($filter, $request->query($filter));
            }
        }

        if ($request->filled('patient_id')) {
            $query->where('patient_id', (int) $request->query('patient_id'));
            if ($request->user()->isRhu()) {
                $query->whereIn('status', Referral::RECEIVED_OR_LATER_STATUSES);
            }
        }

        if ($search = $request->query('search')) {
            $query->where(fn ($q) => $q
                ->where('tracking_id', 'like', "%{$search}%")
                ->orWhereHas('patient', fn ($p) => $p
                    ->where('first_name', 'like', "%{$search}%")
                    ->orWhere('last_name', 'like', "%{$search}%")));
        }

        $page = $query->latest()->paginate($request->integer('per_page', 25));
        $page->setCollection(
            $this->linkedRecordRedactor->redactMany($page->getCollection(), $request->user())
        );

        return response()->json(['data' => $page]);
    }

    public function store(
        ReferralRequest $request,
        ReferralCreationService $referralCreation,
        ReferralRoutingService $referralRouting,
        ReferralHoldService $referralHolds
    ) {
        $user = $request->user();
        $data = $request->validated();

        $patient = Patient::findOrFail($data['patient_id']);
        $this->facilityAccess->authorizePatientModification($user, $patient);
        $record = ! empty($data['health_record_id'])
            ? HealthRecord::findOrFail($data['health_record_id'])
            : null;

        if (! empty($data['client_submission_id'])) {
            $existingReferral = $this->scope(Referral::query(), $request)
                ->where('client_submission_id', $data['client_submission_id'])
                ->first();

            if ($existingReferral) {
                return $this->storeResponse($existingReferral, 200);
            }
        }

        try {
            $referral = DB::transaction(
                fn (): Referral => $referralCreation->create($request, $patient, $data, $record)
            );
        } catch (ReferralSubmissionBlockedException $exception) {
            // Recorded only after the transaction above has already rolled
            // back, in its own fresh transaction - see ReferralHoldService.
            // Resuming a waiting hold must not create a second hold.
            if (
                $exception->blockCode === ReferralSubmissionBlockedException::NO_PROVIDER_AVAILABLE
                && empty($data['resume_hold_id'])
            ) {
                $route = $referralRouting->resolveForBhc($user, isset($data['rural_health_unit_id']) ? (int) $data['rural_health_unit_id'] : null);

                $referralHolds->recordBlockedAttempt($user, $patient, $route['bhc']->id, $route['rhu'], [
                    'health_record_id' => $record?->id,
                    'urgency_level' => $data['urgency_level'] ?? null,
                ]);
            }

            throw $exception;
        } catch (QueryException $exception) {
            if (! empty($data['client_submission_id']) && $this->isClientSubmissionConflict($exception)) {
                $existingReferral = $this->scope(Referral::query(), $request)
                    ->where('client_submission_id', $data['client_submission_id'])
                    ->first();

                if ($existingReferral) {
                    return $this->storeResponse($existingReferral, 200);
                }
            }

            throw $exception;
        }

        $this->cache->invalidateReferralReports($referral);

        return $this->storeResponse($referral, $referral->wasRecentlyCreated ? 201 : 200);
    }

    public function show(Request $request, Referral $referral)
    {
        $this->facilityAccess->authorizeReferral($request->user(), $referral);

        if (StoredFunction::available() && $request->user()->isAdmin()) {
            $data = StoredFunction::selectJson(
                'SELECT akay_referral_details(?, ?, ?, ?) AS data',
                [
                    $referral->id,
                    $request->user()->role,
                    $request->user()->barangay_health_center_id,
                    $request->user()->rural_health_unit_id,
                ]
            );

            abort_unless($data, 404);

            return response()->json(['data' => $this->stripQrSecrets($data)]);
        }

        $relations = ['patient', 'barangayHealthCenter', 'ruralHealthUnit'];
        if (! $request->user()->isRhu() || $referral->isReceivedOrCompleted()) {
            array_push($relations, 'healthRecord', 'updates.user', 'feedback');
        }
        $referral->load($relations);

        return response()->json([
            'data' => $this->linkedRecordRedactor->redact($referral, $request->user()),
        ]);
    }

    public function updateStatus(
        ReferralStatusRequest $request,
        Referral $referral,
        ReferralWorkflowService $workflow
    ) {
        $data = $request->validated();

        $result = $workflow->transition(
            $request,
            $referral->getKey(),
            $data['status'],
            $data['remarks'] ?? null
        );

        $referralData = $result['referral'];
        if (ReferralArrivalSummary::appliesTo($request->user())) {
            // Intake marked it Received without Health Records access: send back who arrived, not the referral.
            $referralData = [
                'id' => $referral->getKey(),
                'tracking_id' => $result['referral']->tracking_id,
                'status' => $result['referral']->status,
                'arrival' => ReferralArrivalSummary::for($result['referral']),
            ];
        } elseif ($referralData instanceof Referral) {
            $referralData->loadMissing(['patient', 'healthRecord', 'barangayHealthCenter', 'ruralHealthUnit']);
            $referralData = $this->linkedRecordRedactor->redact($referralData, $request->user());
        }

        return response()->json([
            'data' => $referralData,
            'status_unchanged' => $result['status_unchanged'],
            'status' => $result['status'],
        ]);
    }

    /**
     * D-1 FINAL - reschedule a No-Show referral. The status is deliberately
     * left as No-Show: this records a new intended visit date, it does not
     * move the referral through the TRK-02 workflow.
     */
    public function reschedule(
        RescheduleReferralRequest $request,
        Referral $referral,
        ReferralRescheduleService $reschedules
    ) {
        $referral = $reschedules->reschedule(
            $request,
            $referral->getKey(),
            $request->validated()
        );

        return response()->json(['data' => $referral]);
    }

    public function destroy(Request $request, Referral $referral)
    {
        $this->facilityAccess->authorizeReferral($request->user(), $referral);
        if (RhuVisitQueueEntry::where('referral_id', $referral->id)->exists()) {
            return response()->json([
                'message' => 'This referral has a recorded RHU visit and cannot be deleted.',
                'code' => 'REFERRAL_HAS_VISIT',
            ], 409);
        }
        $referral->delete();
        $this->cache->invalidateReferralReports($referral);

        return response()->json(status: 204);
    }

    protected function scope($query, Request $request)
    {
        return $this->facilityAccess->scopeReferrals($query, $request->user());
    }

    protected function storeResponse(Referral $referral, int $status)
    {
        $referral->load(['patient', 'healthRecord', 'barangayHealthCenter', 'ruralHealthUnit']);

        return response()->json([
            'data' => $this->linkedRecordRedactor->redact($referral, request()->user()),
        ], $status);
    }

    protected function isClientSubmissionConflict(QueryException $exception): bool
    {
        $sqlState = $exception->errorInfo[0] ?? null;
        $message = strtolower($exception->getMessage());

        return in_array($sqlState, ['23505', '23000'], true)
            && str_contains($message, 'client_submission_id');
    }

    private function stripQrSecrets(?array $data): ?array
    {
        if ($data === null) {
            return null;
        }

        unset(
            $data['qr_code_value'],
            $data['qr_token_hash'],
            $data['qr_token_encrypted'],
            $data['qr_token_issued_at'],
            $data['qr_token_last_used_at']
        );

        return $data;
    }

}
