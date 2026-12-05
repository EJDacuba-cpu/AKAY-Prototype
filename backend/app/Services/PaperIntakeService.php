<?php

namespace App\Services;

use App\Exceptions\DraftConsultationExistsException;
use App\Models\HealthRecord;
use App\Models\HealthRecordDraft;
use App\Models\PaperIntake;
use App\Models\PaperIntakePage;
use App\Models\Patient;
use App\Models\Referral;
use App\Models\RhuVisitQueueEntry;
use App\Models\User;
use Illuminate\Contracts\Pagination\LengthAwarePaginator;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class PaperIntakeService
{
    private const FACILITY_DENIED = 'This paper intake is outside your assigned facility.';

    public function __construct(
        private readonly FacilityAccessService $facilityAccess,
        private readonly PaperIntakeStorage $storage,
        private readonly HealthRecordDraftService $drafts,
        private readonly RhuVisitQueueService $rhuVisits,
        private readonly UserNotificationService $notifications,
    ) {}

    public function ensureWorklistAccess(User $user): void
    {
        abort_unless($user->isBhc() || $user->isRhu(), 403, 'This action is not allowed for your role.');
        $this->facilityAccess->ensureValidFacilityAssignment($user);

        if ($user->isRhu()) {
            abort_unless(
                ActionPermissions::allows($user, 'consultations.encode')
                || ActionPermissions::allows($user, 'consultations.finalize'),
                403,
                'This action is not allowed for your role.'
            );

            return;
        }

        abort_unless(
            ActionPermissions::allows($user, 'consultations.encode')
            || ActionPermissions::allows($user, 'consultations.finalize'),
            403,
            'This action is not allowed for your role.'
        );
    }

    public function ensureCaptureAccess(User $user): void
    {
        abort_unless($user->isBhc() || $user->isRhu(), 403, 'This action is not allowed for your role.');
        $this->facilityAccess->ensureValidFacilityAssignment($user);

        if ($user->isRhu() && ActionPermissions::allows($user, 'consultations.finalize')) {
            return;
        }

        ActionPermissions::ensure($user, 'consultations.encode');
    }

    public function authorizeView(User $user, PaperIntake $intake): void
    {
        if ($user->isAdmin()) {
            return;
        }

        $this->facilityAccess->ensureValidFacilityAssignment($user);

        if ($intake->isEncoded()) {
            ActionPermissions::ensure($user, 'clinical.history');
            if ($intake->health_record_id) {
                $allowed = $this->facilityAccess
                    ->scopePatientHealthRecords(HealthRecord::query(), $user)
                    ->whereKey($intake->health_record_id)
                    ->exists();
                abort_unless($allowed, 403, self::FACILITY_DENIED);

                return;
            }
            $this->assertFacilityOwnership($user, $intake);

            return;
        }

        $this->ensureWorklistAccess($user);
        $this->assertFacilityOwnership($user, $intake);
    }

    public function authorizeMutate(User $user, PaperIntake $intake): void
    {
        $this->ensureCaptureAccess($user);
        $this->assertFacilityOwnership($user, $intake);
    }

    public function list(User $user, array $filters = []): array
    {
        $this->ensureWorklistAccess($user);

        $tab = strtolower(trim((string) ($filters['tab'] ?? 'pending')));
        $search = trim((string) ($filters['search'] ?? ''));
        $visitFrom = trim((string) ($filters['visit_from'] ?? ''));
        $visitTo = trim((string) ($filters['visit_to'] ?? ''));
        $capturedBy = isset($filters['captured_by']) && $filters['captured_by'] !== '' ? (int) $filters['captured_by'] : null;
        $dispensedOnly = filter_var($filters['has_paper_dispensing'] ?? false, FILTER_VALIDATE_BOOL);
        $perPage = max(1, min(50, (int) ($filters['per_page'] ?? 20)));

        $baseQuery = PaperIntake::query()->tap(fn (Builder $q) => $this->applyFacilityScope($q, $user));
        $counts = $this->computeTabCounts(clone $baseQuery, $user);

        $query = (clone $baseQuery)
            ->with([
                'patient:id,first_name,middle_name,last_name,birthdate,sex,barangay_health_center_id,rural_health_unit_id',
                'capturedBy:id,name,staff_role',
                'encodedBy:id,name,staff_role',
                'flaggedBy:id,name,staff_role',
                'voidedBy:id,name,staff_role',
                'attendingProvider:id,name,staff_role,specialization',
                'draft:id,public_id,version,status,review_state,owner_user_id,editor_user_id,editor_expires_at,last_saved_at,return_note',
                'draft.owner:id,name,staff_role',
                'draft.editor:id,name,staff_role',
                'pages',
            ]);

        $this->applyTabFilter($query, $tab, $user);

        if ($search !== '') {
            $tokens = array_slice(array_filter(preg_split('/\s+/', mb_strtolower($search)) ?: []), 0, 4);
            $query->whereHas('patient', function (Builder $pq) use ($tokens): void {
                foreach ($tokens as $token) {
                    $like = '%'.str_replace(['%', '_'], ['\\%', '\\_'], $token).'%';
                    $pq->where(function (Builder $inner) use ($like): void {
                        $inner->whereRaw('LOWER(first_name) LIKE ?', [$like])
                            ->orWhereRaw('LOWER(last_name) LIKE ?', [$like])
                            ->orWhereRaw("LOWER(COALESCE(middle_name, '')) LIKE ?", [$like]);
                    });
                }
            });
        }

        if ($visitFrom !== '') {
            $query->whereDate('visit_date', '>=', $visitFrom);
        }
        if ($visitTo !== '') {
            $query->whereDate('visit_date', '<=', $visitTo);
        }
        if ($capturedBy) {
            $query->where('captured_by', $capturedBy);
        }
        if ($dispensedOnly) {
            $query->where('has_paper_dispensing', true);
        }

        if (in_array($tab, ['encoded', 'voided'], true)) {
            $query->orderByDesc('updated_at');
        } else {
            // Oldest visit / capture first so backlog never rots.
            $query->orderBy('visit_date')->orderBy('captured_at');
        }

        /** @var LengthAwarePaginator $paginator */
        $paginator = $query->paginate($perPage);

        return [
            'items' => collect($paginator->items())->map(fn (PaperIntake $intake) => $this->present($intake, $user))->values()->all(),
            'meta' => [
                'current_page' => $paginator->currentPage(),
                'last_page' => $paginator->lastPage(),
                'per_page' => $paginator->perPage(),
                'total' => $paginator->total(),
            ],
            'counts' => $counts,
            'thresholds' => [
                'amber_days' => (int) config('paper_intakes.overdue_amber_days', 3),
                'red_days' => (int) config('paper_intakes.overdue_red_days', 7),
                'max_pages' => (int) config('paper_intakes.max_pages', 8),
            ],
        ];
    }

    public function summary(User $user, ?string $from = null, ?string $to = null): array
    {
        if ($user->isAdmin()) {
            return [
                'pending_total' => 0,
                'captured' => 0,
                'encoding' => 0,
                'for_review' => 0,
                'needs_recapture' => 0,
                'overdue_amber' => 0,
                'overdue_red' => 0,
                'unencoded_in_period' => 0,
                'unencoded_months' => [],
            ];
        }

        $this->facilityAccess->ensureValidFacilityAssignment($user);

        // Reports viewers also call summary to show the un-encoded warning banner.
        abort_unless(
            ActionPermissions::allows($user, 'consultations.encode')
            || ActionPermissions::allows($user, 'consultations.finalize')
            || ActionPermissions::allows($user, 'reports.view')
            || ActionPermissions::allows($user, 'clinical.history'),
            403,
            'This action is not allowed for your role.'
        );

        $base = PaperIntake::query()->tap(fn (Builder $q) => $this->applyFacilityScope($q, $user));
        $counts = $this->computeTabCounts(clone $base, $user);

        $amberCutoff = now()->subDays((int) config('paper_intakes.overdue_amber_days', 3));
        $redCutoff = now()->subDays((int) config('paper_intakes.overdue_red_days', 7));

        $activeBase = (clone $base)->whereIn('status', PaperIntake::ACTIVE_PENDING_STATUSES);

        $overdueAmber = (clone $activeBase)
            ->where('captured_at', '<=', $amberCutoff)
            ->count();

        $overdueRed = (clone $activeBase)
            ->where('captured_at', '<=', $redCutoff)
            ->count();

        $periodQuery = clone $activeBase;
        if (filled($from)) {
            $periodQuery->whereDate('visit_date', '>=', $from);
        }
        if (filled($to)) {
            $periodQuery->whereDate('visit_date', '<=', $to);
        }

        $periodRows = $periodQuery->get(['visit_date']);
        $byMonth = [];
        foreach ($periodRows as $row) {
            $monthKey = $row->visit_date ? Carbon::parse($row->visit_date)->format('Y-m') : 'unknown';
            $byMonth[$monthKey] = ($byMonth[$monthKey] ?? 0) + 1;
        }
        ksort($byMonth);

        $unencodedMonths = [];
        foreach ($byMonth as $monthKey => $count) {
            $label = $monthKey !== 'unknown'
                ? Carbon::createFromFormat('Y-m', $monthKey)->format('F Y')
                : 'Unknown';
            $unencodedMonths[] = [
                'month' => $monthKey,
                'label' => $label,
                'count' => $count,
            ];
        }

        return [
            'pending_total' => $counts['pending'] + $counts['in_progress'] + $counts['for_review'] + $counts['needs_recapture'],
            'captured' => $counts['pending'],
            'encoding' => $counts['in_progress'],
            'for_review' => $counts['for_review'],
            'needs_recapture' => $counts['needs_recapture'],
            'overdue_amber' => $overdueAmber,
            'overdue_red' => $overdueRed,
            'amber_days' => (int) config('paper_intakes.overdue_amber_days', 3),
            'unencoded_in_period' => $periodRows->count(),
            'unencoded_months' => $unencodedMonths,
        ];
    }

    public function create(User $user, array $data, Request $request, AuditLogger $auditLogger): PaperIntake
    {
        $this->ensureCaptureAccess($user);

        $patient = Patient::findOrFail((int) $data['patient_id']);
        $this->authorizeCapturePatient($user, $patient);

        if ($patient->status === 'inactive') {
            throw ValidationException::withMessages([
                'patient_id' => ['An inactive patient cannot have a paper consultation captured.'],
            ]);
        }

        $visitDate = Carbon::parse($data['visit_date'] ?? now()->toDateString())->toDateString();
        if ($visitDate > now()->toDateString()) {
            throw ValidationException::withMessages([
                'visit_date' => ['Visit date cannot be in the future.'],
            ]);
        }

        $attendingProviderId = isset($data['attending_provider_id']) && $data['attending_provider_id']
            ? (int) $data['attending_provider_id']
            : null;
        $attendingProviderName = filled($data['attending_provider_name'] ?? null)
            ? trim((string) $data['attending_provider_name'])
            : null;

        if ($attendingProviderId !== null) {
            $provider = User::find($attendingProviderId);
            if ($provider === null || $provider->status !== 'active') {
                throw ValidationException::withMessages([
                    'attending_provider_id' => ['Selected attending clinician is not available.'],
                ]);
            }
            $attendingProviderName ??= $provider->name;
        }

        return DB::transaction(function () use (
            $user,
            $patient,
            $data,
            $visitDate,
            $attendingProviderId,
            $attendingProviderName,
            $request,
            $auditLogger
        ): PaperIntake {
            $rhuVisitId = null;
            $referralId = isset($data['referral_id']) && $data['referral_id'] ? (int) $data['referral_id'] : null;
            $consultationUuid = (string) Str::uuid();

            if ($user->isRhu()) {
                $rhuVisit = $this->rhuVisits->captureForPaperEncoding(
                    $user,
                    $patient,
                    isset($data['rhu_visit_id']) && $data['rhu_visit_id'] ? (int) $data['rhu_visit_id'] : null,
                    $referralId,
                    $consultationUuid
                );
                $rhuVisitId = $rhuVisit->id;
                $referralId = $rhuVisit->referral_id;
                $consultationUuid = (string) $rhuVisit->consultation_uuid;
            }

            $intake = PaperIntake::create([
                'id' => (string) Str::uuid(),
                'patient_id' => $patient->id,
                'barangay_health_center_id' => $user->isBhc() ? $user->barangay_health_center_id : null,
                'rural_health_unit_id' => $user->isRhu() ? $user->rural_health_unit_id : null,
                'rhu_visit_id' => $rhuVisitId,
                'referral_id' => $referralId,
                'consultation_uuid' => $consultationUuid,
                'visit_date' => $visitDate,
                'attending_provider_id' => $attendingProviderId,
                'attending_provider_name' => $attendingProviderName,
                'has_paper_dispensing' => (bool) ($data['has_paper_dispensing'] ?? false),
                'capture_note' => filled($data['capture_note'] ?? null) ? trim((string) $data['capture_note']) : null,
                'status' => PaperIntake::STATUS_CAPTURED,
                'captured_by' => $user->id,
                'captured_at' => now(),
                'version' => 1,
            ]);

            $auditLogger->log(
                $request,
                'paper_intake_captured',
                'paper_intakes',
                "Captured paper consultation {$intake->id} for patient {$patient->id} (visit_date={$visitDate})."
            );

            return $intake->fresh([
                'patient:id,first_name,middle_name,last_name,birthdate,sex',
                'capturedBy:id,name,staff_role',
                'attendingProvider:id,name,staff_role,specialization',
                'pages',
            ]);
        });
    }

    public function uploadPage(
        User $user,
        PaperIntake $intake,
        UploadedFile $photo,
        ?UploadedFile $thumb,
        array $meta,
        Request $request,
        AuditLogger $auditLogger
    ): PaperIntakePage {
        $this->authorizeMutate($user, $intake);

        abort_unless(
            $intake->isMutable(),
            409,
            'Pages cannot be added once a paper consultation is finalized or voided.'
        );

        $maxPages = (int) config('paper_intakes.max_pages', 8);
        $activeCount = $intake->pages()->count();
        if ($activeCount >= $maxPages) {
            throw ValidationException::withMessages([
                'photo' => ["A maximum of {$maxPages} pages can be attached to one paper consultation."],
            ]);
        }

        $pageId = (string) Str::uuid();
        $scope = $intake->rural_health_unit_id
            ? 'rhu_'.$intake->rural_health_unit_id
            : 'bhc_'.$intake->barangay_health_center_id;

        $stored = $this->storage->storePage($scope, $intake->id, $pageId, $photo, $thumb);

        try {
            $page = DB::transaction(function () use ($user, $intake, $pageId, $photo, $meta, $stored, $activeCount): PaperIntakePage {
                $locked = PaperIntake::query()->whereKey($intake->id)->lockForUpdate()->firstOrFail();
                abort_unless($locked->isMutable(), 409, 'This paper consultation can no longer accept pages.');

                $maxOrder = (int) $locked->pages()->max('page_order');
                $rotation = (int) ($meta['rotation'] ?? 0);
                if (! in_array($rotation, PaperIntakePage::ALLOWED_ROTATIONS, true)) {
                    $rotation = 0;
                }

                $page = PaperIntakePage::create([
                    'id' => $pageId,
                    'paper_intake_id' => $locked->id,
                    'page_order' => max($maxOrder + 1, $activeCount + 1),
                    'label' => filled($meta['label'] ?? null) ? trim((string) $meta['label']) : null,
                    'rotation' => $rotation,
                    'disk' => $stored['disk'],
                    'path' => $stored['path'],
                    'thumb_path' => $stored['thumb_path'],
                    'original_name' => Str::limit((string) $photo->getClientOriginalName(), 180, ''),
                    'mime_type' => $stored['mime_type'],
                    'size' => $stored['size'],
                    'width' => isset($meta['width']) ? (int) $meta['width'] : null,
                    'height' => isset($meta['height']) ? (int) $meta['height'] : null,
                    'uploaded_by' => $user->id,
                    'uploaded_at' => now(),
                ]);

                $locked->increment('version');

                return $page;
            });
        } catch (\Throwable $exception) {
            $this->storage->deleteQuietly($stored['disk'], $stored['path']);
            $this->storage->deleteQuietly($stored['disk'], $stored['thumb_path']);
            throw $exception;
        }

        $auditLogger->log(
            $request,
            'paper_intake_page_uploaded',
            'paper_intakes',
            "Uploaded page {$page->id} (order={$page->page_order}, size={$page->size}) for paper intake {$intake->id}."
        );

        return $page;
    }

    public function updatePages(
        User $user,
        PaperIntake $intake,
        array $pagesData,
        Request $request,
        AuditLogger $auditLogger
    ): PaperIntake {
        $this->authorizeMutate($user, $intake);
        abort_unless($intake->isMutable(), 409, 'Pages cannot be edited once a paper consultation is finalized or voided.');

        DB::transaction(function () use ($intake, $pagesData): void {
            $locked = PaperIntake::query()->whereKey($intake->id)->lockForUpdate()->firstOrFail();
            abort_unless($locked->isMutable(), 409, 'This paper consultation is locked.');

            $existing = $locked->pages()->get()->keyBy('id');

            foreach ($pagesData as $index => $entry) {
                $id = (string) ($entry['id'] ?? '');
                /** @var PaperIntakePage|null $page */
                $page = $existing->get($id);
                if ($page === null) {
                    continue;
                }

                $updates = [
                    'page_order' => isset($entry['page_order']) ? max(1, (int) $entry['page_order']) : ($index + 1),
                ];

                if (array_key_exists('label', $entry)) {
                    $updates['label'] = filled($entry['label']) ? trim((string) $entry['label']) : null;
                }

                if (array_key_exists('rotation', $entry)) {
                    $rot = (int) $entry['rotation'];
                    if (in_array($rot, PaperIntakePage::ALLOWED_ROTATIONS, true)) {
                        $updates['rotation'] = $rot;
                    }
                }

                $page->update($updates);
            }

            $locked->increment('version');
        });

        $auditLogger->log(
            $request,
            'paper_intake_pages_updated',
            'paper_intakes',
            "Updated page order/labels/rotation for paper intake {$intake->id}."
        );

        return $intake->fresh($this->detailRelations());
    }

    public function removePage(
        User $user,
        PaperIntake $intake,
        PaperIntakePage $page,
        Request $request,
        AuditLogger $auditLogger
    ): PaperIntake {
        $this->authorizeMutate($user, $intake);
        abort_unless($page->paper_intake_id === $intake->id, 404);
        abort_unless($intake->isMutable(), 409, 'Source document pages cannot be removed after finalization.');

        DB::transaction(function () use ($intake, $page): void {
            $locked = PaperIntake::query()->whereKey($intake->id)->lockForUpdate()->firstOrFail();
            abort_unless($locked->isMutable(), 409, 'This paper consultation is locked.');

            if ($page->removed_at === null) {
                $page->update(['removed_at' => now()]);
            }

            // Re-sequence remaining active pages cleanly (1..N).
            $remaining = $locked->pages()->get();
            foreach ($remaining as $index => $item) {
                if ((int) $item->page_order !== $index + 1) {
                    $item->update(['page_order' => $index + 1]);
                }
            }

            $locked->increment('version');
        });

        $auditLogger->log(
            $request,
            'paper_intake_page_removed',
            'paper_intakes',
            "Removed page {$page->id} from paper intake {$intake->id}."
        );

        return $intake->fresh($this->detailRelations());
    }

    public function flagRecapture(
        User $user,
        PaperIntake $intake,
        string $reason,
        Request $request,
        AuditLogger $auditLogger
    ): PaperIntake {
        $this->authorizeMutate($user, $intake);
        abort_unless($intake->isMutable(), 409, 'Only unfinalized paper intakes can be flagged for re-capture.');

        $trimmed = trim($reason);

        $updated = DB::transaction(function () use ($user, $intake, $trimmed): PaperIntake {
            $locked = PaperIntake::query()->whereKey($intake->id)->lockForUpdate()->firstOrFail();
            abort_unless($locked->isMutable(), 409, 'This paper consultation is no longer active.');

            $locked->update([
                'status' => PaperIntake::STATUS_NEEDS_RECAPTURE,
                'flag_reason' => $trimmed,
                'flagged_by' => $user->id,
                'flagged_at' => now(),
                'version' => $locked->version + 1,
            ]);

            return $locked->fresh($this->detailRelations());
        });

        // Notify the staff member who originally photographed the form.
        if ((int) $updated->captured_by !== (int) $user->id) {
            $capturer = User::find($updated->captured_by);
            $link = $updated->rural_health_unit_id
                ? '/rhu/for-encoding?tab=needs_recapture'
                : '/bhc/for-encoding?tab=needs_recapture';
            $patientName = trim(($updated->patient?->first_name ?? '').' '.($updated->patient?->last_name ?? '')) ?: 'Patient';
            $this->notifications->notifyUser(
                $capturer,
                'Paper Form Needs Re-capture',
                "{$patientName}: {$trimmed}",
                'paper_intake_recapture',
                null,
                $link,
                'paper_intake',
                null
            );
        }

        $auditLogger->log(
            $request,
            'paper_intake_flagged_recapture',
            'paper_intakes',
            "Flagged paper intake {$intake->id} for re-capture: {$trimmed}"
        );

        return $updated;
    }

    public function resolveRecapture(
        User $user,
        PaperIntake $intake,
        Request $request,
        AuditLogger $auditLogger
    ): PaperIntake {
        $this->authorizeMutate($user, $intake);
        abort_unless($intake->status === PaperIntake::STATUS_NEEDS_RECAPTURE, 409, 'This paper intake is not flagged for re-capture.');
        abort_unless($intake->pages()->exists(), 422, 'Upload at least one readable page before resolving.');

        $updated = DB::transaction(function () use ($intake): PaperIntake {
            $locked = PaperIntake::query()->whereKey($intake->id)->lockForUpdate()->firstOrFail();
            abort_unless($locked->status === PaperIntake::STATUS_NEEDS_RECAPTURE, 409, 'This paper intake is no longer flagged.');

            $hasActiveDraft = $locked->health_record_draft_id !== null
                && HealthRecordDraft::query()
                    ->whereKey($locked->health_record_draft_id)
                    ->where('status', HealthRecordDraft::STATUS_ACTIVE)
                    ->where('expires_at', '>', now())
                    ->exists();

            $locked->update([
                'status' => $hasActiveDraft ? PaperIntake::STATUS_ENCODING : PaperIntake::STATUS_CAPTURED,
                'flag_reason' => null,
                'flagged_by' => null,
                'flagged_at' => null,
                'version' => $locked->version + 1,
            ]);

            return $locked->fresh($this->detailRelations());
        });

        $auditLogger->log(
            $request,
            'paper_intake_recapture_resolved',
            'paper_intakes',
            "Resolved re-capture flag for paper intake {$intake->id}."
        );

        return $updated;
    }

    public function void(
        User $user,
        PaperIntake $intake,
        string $reason,
        Request $request,
        AuditLogger $auditLogger
    ): PaperIntake {
        $this->authorizeView($user, $intake);
        abort_unless($intake->isMutable(), 409, 'Finalized or already voided paper intakes cannot be voided.');

        $isOwner = (int) $intake->captured_by === (int) $user->id;
        $canFinalize = ActionPermissions::allows($user, 'consultations.finalize');
        abort_unless(
            $canFinalize || ($isOwner && ActionPermissions::allows($user, 'consultations.encode')),
            403,
            'Only the staff member who captured this form or a licensed clinician can void it.'
        );

        $trimmed = trim($reason);

        $updated = DB::transaction(function () use ($user, $intake, $trimmed): PaperIntake {
            $locked = PaperIntake::query()->whereKey($intake->id)->lockForUpdate()->firstOrFail();
            abort_unless($locked->isMutable(), 409, 'This paper intake can no longer be voided.');

            if ($locked->health_record_draft_id !== null) {
                $draft = HealthRecordDraft::query()
                    ->whereKey($locked->health_record_draft_id)
                    ->where('status', HealthRecordDraft::STATUS_ACTIVE)
                    ->first();
                if ($draft !== null) {
                    $draft->update([
                        'status' => HealthRecordDraft::STATUS_DISCARDED,
                        'encrypted_payload' => null,
                        'updated_at' => now(),
                    ]);
                }
            }

            if ($locked->rhu_visit_id !== null) {
                $this->rhuVisits->voidPaperEncodingVisit($user, (int) $locked->rhu_visit_id, $trimmed);
            }

            $locked->update([
                'status' => PaperIntake::STATUS_VOIDED,
                'health_record_draft_id' => null,
                'void_reason' => $trimmed,
                'voided_by' => $user->id,
                'voided_at' => now(),
                'version' => $locked->version + 1,
            ]);

            return $locked->fresh($this->detailRelations());
        });

        $auditLogger->log(
            $request,
            'paper_intake_voided',
            'paper_intakes',
            "Voided paper intake {$intake->id}: {$trimmed}"
        );

        return $updated;
    }

    /**
     * Atomically claims or resumes encoding for a paper intake.
     * Creates a linked HealthRecordDraft on first start; returns the existing
     * draft and editor lease metadata when already in progress.
     */
    public function startEncoding(
        User $user,
        PaperIntake $intake,
        array $options,
        Request $request,
        AuditLogger $auditLogger
    ): array {
        $this->ensureWorklistAccess($user);
        $this->assertFacilityOwnership($user, $intake);

        abort_if($intake->isEncoded(), 409, 'This paper consultation has already been encoded and finalized.');
        abort_if($intake->isVoided(), 409, 'A voided paper consultation cannot be encoded.');
        abort_if(
            $intake->status === PaperIntake::STATUS_NEEDS_RECAPTURE,
            409,
            'This paper form is flagged for re-capture. Upload a clearer photo and resolve the flag first.'
        );
        abort_unless($intake->pages()->exists(), 422, 'Upload at least one photo page before encoding.');

        $result = DB::transaction(function () use ($user, $intake, $options): array {
            $locked = PaperIntake::query()->whereKey($intake->id)->lockForUpdate()->firstOrFail();

            abort_if($locked->isEncoded(), 409, 'This paper consultation has already been encoded and finalized.');
            abort_if($locked->isVoided(), 409, 'A voided paper consultation cannot be encoded.');
            abort_if(
                $locked->status === PaperIntake::STATUS_NEEDS_RECAPTURE,
                409,
                'This paper form is flagged for re-capture. Resolve the flag first.'
            );

            // Check if an active draft is already linked.
            $existingDraft = $locked->health_record_draft_id
                ? HealthRecordDraft::query()
                    ->whereKey($locked->health_record_draft_id)
                    ->where('status', HealthRecordDraft::STATUS_ACTIVE)
                    ->where('expires_at', '>', now())
                    ->first()
                : null;

            if ($existingDraft !== null) {
                $existingDraft->load(['owner:id,name', 'editor:id,name']);
                $occupied = $existingDraft->editor_user_id
                    && (int) $existingDraft->editor_user_id !== (int) $user->id
                    && $existingDraft->editor_expires_at?->isFuture();

                return [
                    'intake' => $locked->fresh($this->detailRelations()),
                    'draft' => $existingDraft,
                    'created' => false,
                    'occupied_by' => $occupied ? ($existingDraft->editor?->name ?? 'Another staff member') : null,
                ];
            }

            // On RHU, allow optional follow-up selection to persist onto the awaiting_encoding visit.
            if ($user->isRhu() && $locked->rhu_visit_id !== null) {
                $followUpIds = array_values(array_map('intval', $options['follow_up_task_ids'] ?? []));
                if ($followUpIds !== []) {
                    $this->rhuVisits->attachFollowUpsToPaperVisit($user, (int) $locked->rhu_visit_id, $followUpIds);
                }
            }

            $workflow = $user->isRhu()
                ? HealthRecord::WORKFLOW_RHU_ITR_V1
                : HealthRecord::WORKFLOW_BHC_GENERAL_V2;

            $initialPayload = [
                'consultationUuid' => $locked->consultation_uuid,
                'consultationWorkflow' => $workflow,
                'consultationMode' => 'general',
                'wizardPhase' => 'form',
                'formStep' => 'interview',
                'dateOfVisit' => $locked->visit_date?->toDateString() ?? now()->toDateString(),
                'paperIntakeId' => $locked->id,
                'paperVerified' => false,
            ];

            if (! empty($options['monitoring_ids'])) {
                $initialPayload['continuedMonitoringIds'] = array_values(array_map('intval', $options['monitoring_ids']));
            }
            if (! empty($options['start_condition_ids'])) {
                $initialPayload['startMonitoringConditionIds'] = array_values(array_map('intval', $options['start_condition_ids']));
            }
            if (! empty($options['follow_up_task_ids'])) {
                $initialPayload['continuedFollowUpIds'] = array_values(array_map('intval', $options['follow_up_task_ids']));
            }

            try {
                $draft = $this->drafts->create($user, [
                    'patient_id' => $locked->patient_id,
                    'rhu_visit_id' => $locked->rhu_visit_id,
                    'consultation_uuid' => $locked->consultation_uuid,
                    'classification' => 'General Consultation',
                    'payload' => $initialPayload,
                ]);
            } catch (DraftConsultationExistsException $exception) {
                if (strcasecmp((string) $exception->draft->consultation_uuid, (string) $locked->consultation_uuid) === 0) {
                    $draft = $exception->draft;
                } else {
                    abort(
                        409,
                        'This patient already has another active consultation draft. Finish or discard that draft before encoding this paper form.'
                    );
                }
            }

            $locked->update([
                'status' => PaperIntake::STATUS_ENCODING,
                'health_record_draft_id' => $draft->id,
                'version' => $locked->version + 1,
            ]);

            return [
                'intake' => $locked->fresh($this->detailRelations()),
                'draft' => $draft->fresh(['owner:id,name', 'editor:id,name']),
                'created' => true,
                'occupied_by' => null,
            ];
        });

        if ($result['created']) {
            $auditLogger->log(
                $request,
                'paper_intake_encoding_started',
                'paper_intakes',
                "Started encoding paper intake {$intake->id} into draft {$result['draft']->public_id}."
            );
        }

        /** @var PaperIntake $resolvedIntake */
        $resolvedIntake = $result['intake'];
        /** @var HealthRecordDraft $resolvedDraft */
        $resolvedDraft = $result['draft'];

        $redirectPath = $this->workspacePath($resolvedIntake, $resolvedDraft, $options);

        return [
            'intake' => $this->present($resolvedIntake, $user),
            'draft_public_id' => $resolvedDraft->public_id,
            'draft_version' => (int) $resolvedDraft->version,
            'review_state' => $resolvedDraft->review_state ?? 'encoding',
            'occupied_by' => $result['occupied_by'],
            'redirect_path' => $redirectPath,
        ];
    }

    /**
     * Reverts an in-progress paper intake back to `captured` when its draft
     * is discarded or expires — guaranteeing captured photos are never lost.
     * Mints a fresh consultation_uuid because the discarded draft permanently
     * retires its old clinical recovery key.
     */
    public function releaseFromDraft(HealthRecordDraft $draft): void
    {
        $intakes = PaperIntake::query()
            ->where('health_record_draft_id', $draft->id)
            ->whereIn('status', [PaperIntake::STATUS_ENCODING, PaperIntake::STATUS_NEEDS_RECAPTURE])
            ->whereNull('health_record_id')
            ->get();

        foreach ($intakes as $intake) {
            $freshUuid = (string) Str::uuid();
            $nextStatus = $intake->status === PaperIntake::STATUS_NEEDS_RECAPTURE
                ? PaperIntake::STATUS_NEEDS_RECAPTURE
                : PaperIntake::STATUS_CAPTURED;

            $intake->update([
                'health_record_draft_id' => null,
                'consultation_uuid' => $freshUuid,
                'status' => $nextStatus,
                'version' => $intake->version + 1,
            ]);

            if ($intake->rhu_visit_id !== null) {
                RhuVisitQueueEntry::query()
                    ->whereKey($intake->rhu_visit_id)
                    ->where('status', RhuVisitQueueEntry::STATUS_AWAITING_ENCODING)
                    ->where('close_reason', RhuVisitQueueEntry::CLOSE_REASON_CAPTURED_FOR_ENCODING)
                    ->update(['consultation_uuid' => $freshUuid]);
            }
        }
    }

    /**
     * Finds the paper intake linked to a draft or consultation_uuid (if any)
     * so finalization can apply its visit_date as date_recorded.
     */
    public function findForFinalization(?HealthRecordDraft $draft, ?string $consultationUuid): ?PaperIntake
    {
        if ($draft !== null) {
            $byDraft = PaperIntake::query()
                ->where('health_record_draft_id', $draft->id)
                ->whereNull('health_record_id')
                ->where('status', '!=', PaperIntake::STATUS_VOIDED)
                ->first();
            if ($byDraft !== null) {
                return $byDraft;
            }
        }

        if (filled($consultationUuid)) {
            return PaperIntake::query()
                ->where('consultation_uuid', strtolower(trim((string) $consultationUuid)))
                ->whereNull('health_record_id')
                ->where('status', '!=', PaperIntake::STATUS_VOIDED)
                ->first();
        }

        return null;
    }

    /**
     * Permanently binds a paper intake to a finalized health record as its
     * immutable Source Document.
     */
    public function bindFinalizedRecord(
        User $user,
        HealthRecord $record,
        ?HealthRecordDraft $draft,
        Request $request,
        AuditLogger $auditLogger
    ): ?PaperIntake {
        $intake = $this->findForFinalization($draft, $record->consultation_uuid);
        if ($intake === null) {
            return null;
        }

        $locked = PaperIntake::query()->whereKey($intake->id)->lockForUpdate()->first();
        if ($locked === null || $locked->isVoided()) {
            return null;
        }

        $locked->update([
            'health_record_id' => $record->id,
            'status' => PaperIntake::STATUS_ENCODED,
            'encoded_by' => $record->encoded_by ?? $user->id,
            'encoded_at' => now(),
            'flag_reason' => null,
            'flagged_by' => null,
            'flagged_at' => null,
            'version' => $locked->version + 1,
        ]);

        $auditLogger->log(
            $request,
            'paper_intake_encoded',
            'paper_intakes',
            "Finalized paper intake {$locked->id} into health record {$record->id}."
        );

        return $locked->fresh($this->detailRelations());
    }

    public function forHealthRecord(User $user, HealthRecord $record): ?array
    {
        $intake = PaperIntake::query()
            ->where('health_record_id', $record->id)
            ->with($this->detailRelations())
            ->first();

        if ($intake === null) {
            return null;
        }

        return $this->present($intake, $user);
    }

    public function detailRelations(): array
    {
        return [
            'patient:id,first_name,middle_name,last_name,birthdate,sex',
            'capturedBy:id,name,staff_role',
            'encodedBy:id,name,staff_role',
            'flaggedBy:id,name,staff_role',
            'voidedBy:id,name,staff_role',
            'attendingProvider:id,name,staff_role,specialization',
            'draft:id,public_id,version,status,review_state,owner_user_id,editor_user_id,editor_expires_at,last_saved_at,return_note',
            'draft.owner:id,name,staff_role',
            'draft.editor:id,name,staff_role',
            'pages',
        ];
    }

    public function present(PaperIntake $intake, User $user): array
    {
        $draft = $intake->relationLoaded('draft') ? $intake->draft : null;
        $activeDraft = $draft && $draft->status === HealthRecordDraft::STATUS_ACTIVE && $draft->expires_at?->isFuture()
            ? $draft
            : null;

        $amberDays = (int) config('paper_intakes.overdue_amber_days', 3);
        $redDays = (int) config('paper_intakes.overdue_red_days', 7);
        $daysPending = $intake->captured_at && ! $intake->isEncoded() && ! $intake->isVoided()
            ? (int) floor($intake->captured_at->diffInHours(now()) / 24)
            : 0;
        $overdueLevel = 'normal';
        if (! $intake->isEncoded() && ! $intake->isVoided()) {
            if ($daysPending >= $redDays) {
                $overdueLevel = 'red';
            } elseif ($daysPending >= $amberDays) {
                $overdueLevel = 'amber';
            }
        }

        $awaitingReview = $activeDraft !== null && $this->isAwaitingReview($intake, $activeDraft);
        $editorActive = $activeDraft !== null
            && $activeDraft->editor_user_id !== null
            && $activeDraft->editor_expires_at?->isFuture();

        $pages = ($intake->relationLoaded('pages') ? $intake->pages : $intake->pages()->get())
            ->map(fn (PaperIntakePage $page) => [
                'id' => $page->id,
                'page_order' => (int) $page->page_order,
                'label' => $page->label,
                'rotation' => (int) $page->rotation,
                'original_name' => $page->original_name,
                'mime_type' => $page->mime_type,
                'size' => (int) $page->size,
                'width' => $page->width,
                'height' => $page->height,
                'has_thumb' => filled($page->thumb_path),
                'uploaded_at' => $page->uploaded_at?->toISOString(),
            ])
            ->values()
            ->all();

        $canVoid = $intake->isMutable() && (
            ActionPermissions::allows($user, 'consultations.finalize')
            || ((int) $intake->captured_by === (int) $user->id && ActionPermissions::allows($user, 'consultations.encode'))
        );

        return [
            'id' => $intake->id,
            'patient_id' => (int) $intake->patient_id,
            'patient' => $intake->patient ? [
                'id' => (int) $intake->patient->id,
                'first_name' => $intake->patient->first_name,
                'middle_name' => $intake->patient->middle_name,
                'last_name' => $intake->patient->last_name,
                'full_name' => trim(implode(' ', array_filter([
                    $intake->patient->first_name,
                    $intake->patient->middle_name,
                    $intake->patient->last_name,
                ]))),
                'birthdate' => $intake->patient->birthdate?->toDateString() ?? $intake->patient->birthdate,
                'sex' => $intake->patient->sex,
            ] : null,
            'facility_type' => $intake->rural_health_unit_id ? 'rhu' : 'bhc',
            'barangay_health_center_id' => $intake->barangay_health_center_id,
            'rural_health_unit_id' => $intake->rural_health_unit_id,
            'rhu_visit_id' => $intake->rhu_visit_id,
            'referral_id' => $intake->referral_id,
            'consultation_uuid' => $intake->consultation_uuid,
            'health_record_id' => $intake->health_record_id,
            'visit_date' => $intake->visit_date?->toDateString(),
            'attending_provider_id' => $intake->attending_provider_id,
            'attending_provider_name' => $intake->attending_provider_name ?: $intake->attendingProvider?->name,
            'has_paper_dispensing' => (bool) $intake->has_paper_dispensing,
            'capture_note' => $intake->capture_note,
            'status' => $intake->status,
            'awaiting_review' => $awaitingReview,
            'days_pending' => $daysPending,
            'overdue_level' => $overdueLevel,
            'flag_reason' => $intake->flag_reason,
            'flagged_at' => $intake->flagged_at?->toISOString(),
            'flagged_by' => $intake->flaggedBy ? [
                'id' => $intake->flaggedBy->id,
                'name' => $intake->flaggedBy->name,
            ] : null,
            'void_reason' => $intake->void_reason,
            'voided_at' => $intake->voided_at?->toISOString(),
            'voided_by' => $intake->voidedBy ? [
                'id' => $intake->voidedBy->id,
                'name' => $intake->voidedBy->name,
            ] : null,
            'captured_at' => $intake->captured_at?->toISOString(),
            'captured_by' => $intake->capturedBy ? [
                'id' => $intake->capturedBy->id,
                'name' => $intake->capturedBy->name,
                'staff_role' => $intake->capturedBy->staff_role,
            ] : null,
            'encoded_at' => $intake->encoded_at?->toISOString(),
            'encoded_by' => $intake->encodedBy ? [
                'id' => $intake->encodedBy->id,
                'name' => $intake->encodedBy->name,
            ] : null,
            'draft' => $activeDraft ? [
                'public_id' => $activeDraft->public_id,
                'version' => (int) $activeDraft->version,
                'review_state' => $activeDraft->review_state ?? 'encoding',
                'owner_name' => $activeDraft->owner?->name,
                'editor_user_id' => $editorActive ? (int) $activeDraft->editor_user_id : null,
                'editor_name' => $editorActive ? $activeDraft->editor?->name : null,
                'is_mine' => $editorActive && (int) $activeDraft->editor_user_id === (int) $user->id,
                'last_saved_at' => $activeDraft->last_saved_at?->toISOString(),
                'return_note' => $activeDraft->return_note,
            ] : null,
            'page_count' => count($pages),
            'pages' => $pages,
            'can_void' => $canVoid,
            'can_mutate_pages' => $intake->isMutable(),
            'version' => (int) $intake->version,
        ];
    }

    private function applyFacilityScope(Builder $query, User $user): void
    {
        if ($user->isRhu()) {
            $query->where('rural_health_unit_id', $user->rural_health_unit_id);

            return;
        }

        $query->whereNull('rural_health_unit_id')
            ->where('barangay_health_center_id', $user->barangay_health_center_id);
    }

    private function assertFacilityOwnership(User $user, PaperIntake $intake): void
    {
        if ($user->isRhu()) {
            abort_unless(
                (int) $intake->rural_health_unit_id === (int) $user->rural_health_unit_id,
                403,
                self::FACILITY_DENIED
            );

            return;
        }

        abort_unless(
            $intake->rural_health_unit_id === null
            && (int) $intake->barangay_health_center_id === (int) $user->barangay_health_center_id,
            403,
            self::FACILITY_DENIED
        );
    }

    private function authorizeCapturePatient(User $user, Patient $patient): void
    {
        if ($user->isBhc()) {
            $this->facilityAccess->authorizePatientModification($user, $patient);

            return;
        }

        if ($this->facilityAccess->canAccessPatient($user, $patient)) {
            return;
        }

        $walkInEligible = $this->facilityAccess
            ->scopeRhuWalkInPatients(Patient::query(), $user)
            ->whereKey($patient->id)
            ->exists();

        abort_unless($walkInEligible, 403, FacilityAccessService::DENIED_MESSAGE);
    }

    private function applyTabFilter(Builder $query, string $tab, User $user): void
    {
        match ($tab) {
            'pending' => $query->where('status', PaperIntake::STATUS_CAPTURED),
            'in_progress' => $query->where('status', PaperIntake::STATUS_ENCODING)
                ->where(function (Builder $sub): void {
                    $sub->whereDoesntHave('draft', fn (Builder $d) => $d->where('review_state', 'review'));
                }),
            'for_review' => $query->where('status', PaperIntake::STATUS_ENCODING)
                ->whereHas('draft', fn (Builder $d) => $d->where('status', HealthRecordDraft::STATUS_ACTIVE)->where('review_state', 'review')),
            'needs_recapture' => $query->where('status', PaperIntake::STATUS_NEEDS_RECAPTURE),
            'encoded' => $query->where('status', PaperIntake::STATUS_ENCODED),
            'voided' => $query->where('status', PaperIntake::STATUS_VOIDED),
            'all_active' => $query->whereIn('status', PaperIntake::ACTIVE_PENDING_STATUSES),
            default => $query->where('status', PaperIntake::STATUS_CAPTURED),
        };
    }

    private function computeTabCounts(Builder $base, User $user): array
    {
        $pending = (clone $base)->where('status', PaperIntake::STATUS_CAPTURED)->count();
        $forReview = (clone $base)
            ->where('status', PaperIntake::STATUS_ENCODING)
            ->whereHas('draft', fn (Builder $d) => $d->where('status', HealthRecordDraft::STATUS_ACTIVE)->where('review_state', 'review'))
            ->count();
        $encodingTotal = (clone $base)->where('status', PaperIntake::STATUS_ENCODING)->count();
        $inProgress = max(0, $encodingTotal - $forReview);
        $needsRecapture = (clone $base)->where('status', PaperIntake::STATUS_NEEDS_RECAPTURE)->count();
        $encoded = (clone $base)->where('status', PaperIntake::STATUS_ENCODED)->count();
        $voided = (clone $base)->where('status', PaperIntake::STATUS_VOIDED)->count();

        return [
            'pending' => $pending,
            'in_progress' => $inProgress,
            'for_review' => $forReview,
            'needs_recapture' => $needsRecapture,
            'encoded' => $encoded,
            'voided' => $voided,
        ];
    }

    private function isAwaitingReview(PaperIntake $intake, HealthRecordDraft $draft): bool
    {
        return ($draft->review_state ?? 'encoding') === 'review';
    }

    private function workspacePath(PaperIntake $intake, HealthRecordDraft $draft, array $options = []): string
    {
        if ($intake->rural_health_unit_id) {
            $params = [
                'visitId' => $intake->rhu_visit_id,
                'patientId' => $intake->patient_id,
                'mode' => 'continue',
                'paperIntakeId' => $intake->id,
            ];
            if (! empty($options['follow_up_task_ids'])) {
                $params['followUpIds'] = implode(',', array_map('intval', $options['follow_up_task_ids']));
            }

            return '/rhu/health-records/add?'.http_build_query($params);
        }

        $params = [
            'patientId' => $intake->patient_id,
            'draftId' => $draft->public_id,
            'paperIntakeId' => $intake->id,
        ];

        return '/bhc/health-records/add?'.http_build_query($params);
    }
}
