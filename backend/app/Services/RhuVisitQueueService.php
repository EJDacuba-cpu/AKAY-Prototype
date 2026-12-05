<?php

namespace App\Services;

use App\Exceptions\RhuVisitCheckInKeyConflictException;
use App\Exceptions\RhuVisitDuplicateActiveException;
use App\Exceptions\RhuVisitPendingReferralException;
use App\Exceptions\RhuVisitStateException;
use App\Models\AuditLog;
use App\Models\FollowUpTask;
use App\Models\HealthRecord;
use App\Models\HealthRecordDraft;
use App\Models\Patient;
use App\Models\Referral;
use App\Models\RhuVisitQueueEntry;
use App\Models\User;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/**
 * Check-in and lookup for the RHU visit queue. A visit never changes the
 * patient, the referral or any clinical record.
 */
class RhuVisitQueueService
{
    private const DENIED_MESSAGE = 'This resource is outside your assigned facility.';

    private const KEY_MAX_LENGTH = 100;

    /** One referral arrives once, so its arrival key is derived from the referral. */
    public const ARRIVAL_KEY_PREFIX = 'referral-';

    private const SEARCH_MAX_TOKENS = 5;

    private const RECENT_PATIENTS_DEFAULT = 8;

    private const RECENT_PATIENTS_MAX = 10;

    private const CLOSE_NOTE_MAX_LENGTH = 500;

    public function __construct(private readonly FacilityAccessService $facilityAccess)
    {
    }

    /**
     * @return array{entry: RhuVisitQueueEntry, created: bool}
     */
    public function checkIn(User $user, int $patientId, ?int $referralId, string $checkInKey): array
    {
        return $this->performCheckIn($user, $patientId, $referralId, $checkInKey, false);
    }

    /**
     * @return array{entry: RhuVisitQueueEntry, created: bool}
     */
    private function performCheckIn(User $user, int $patientId, ?int $referralId, string $checkInKey, bool $allowReservedKey): array
    {
        $rhuId = $this->authorizeRhuUser($user);

        $key = trim($checkInKey);
        if ($key === '' || mb_strlen($key) > self::KEY_MAX_LENGTH) {
            throw ValidationException::withMessages([
                'check_in_key' => ['A check-in key of at most '.self::KEY_MAX_LENGTH.' characters is required.'],
            ]);
        }
        // Arrival keys are derived from the referral; clients may not claim that namespace.
        if (! $allowReservedKey && str_starts_with($key, self::ARRIVAL_KEY_PREFIX)) {
            throw ValidationException::withMessages([
                'check_in_key' => ['This check-in key is reserved.'],
            ]);
        }

        $patient = Patient::findOrFail($patientId);
        if ($referralId !== null) {
            $this->authorizeCheckInReferral($user, $patient, $referralId);
        } elseif (! $this->facilityAccess->canAccessPatient($user, $patient)) {
            abort_unless(
                $this->facilityAccess->scopeRhuWalkInPatients(Patient::query(), $user)->whereKey($patient->id)->exists(),
                403,
                self::DENIED_MESSAGE
            );
        }
        if ($patient->status === 'inactive') {
            throw ValidationException::withMessages([
                'patient_id' => ['An inactive patient cannot be checked in.'],
            ]);
        }

        $source = $referralId !== null
            ? RhuVisitQueueEntry::SOURCE_REFERRAL
            : RhuVisitQueueEntry::SOURCE_WALK_IN;

        $existing = $this->resolveExisting($rhuId, $key, $patient->id, $referralId, $source);
        if ($existing !== null) {
            return $existing;
        }

        // Ordinary walk-in check-in must not bypass Pending BHC referral arrival.
        // Referral arrival uses allowReservedKey and supplies referral_id itself.
        if ($referralId === null && ! $allowReservedKey) {
            $this->assertNoPendingReferralForWalkIn($rhuId, (int) $patient->id);
        }

        // A new walk-in key may continue exactly one Received referral. The
        // client's key is kept; the reserved referral-{id} key already belongs
        // to the closed visit.
        if ($referralId === null) {
            $referralId = $this->eligibleReturnReferralId($rhuId, (int) $patient->id);
            if ($referralId !== null) {
                $this->authorizeCheckInReferral($user, $patient, $referralId);
                $source = RhuVisitQueueEntry::SOURCE_REFERRAL;
            }
        }

        try {
            $entry = $this->insert([
                'rural_health_unit_id' => $rhuId,
                'patient_id' => $patient->id,
                'referral_id' => $referralId,
                'source' => $source,
                'status' => RhuVisitQueueEntry::STATUS_WAITING,
                'checked_in_at' => now(),
                'checked_in_by' => $user->id,
                'check_in_key' => $key,
            ]);
        } catch (UniqueConstraintViolationException $exception) {
            // A concurrent writer won. The insert's own transaction (a savepoint
            // when nested) has rolled back, so the winner is readable here.
            return $this->resolveExisting($rhuId, $key, $patient->id, $referralId, $source)
                ?? throw $exception;
        }

        return ['entry' => $entry, 'created' => true];
    }

    /** Another RHU's visit is reported as not found. */
    public function find(User $user, int $entryId): RhuVisitQueueEntry
    {
        $rhuId = $this->authorizeRhuUser($user);

        return RhuVisitQueueEntry::query()
            ->where('rural_health_unit_id', $rhuId)
            ->whereKey($entryId)
            ->firstOrFail();
    }

    /**
     * Close a waiting visit with an audited reason. Referral status is not changed (D13).
     */
    public function close(User $user, int $entryId, string $reason, ?string $note): RhuVisitQueueEntry
    {
        $this->authorizeRhuUser($user);
        ActionPermissions::ensure($user, 'patients.register');
        $reason = trim($reason);
        if (! in_array($reason, RhuVisitQueueEntry::CLOSE_REASONS, true)) {
            throw ValidationException::withMessages([
                'reason' => ['Choose why this visit is being closed.'],
            ]);
        }
        $note = $note === null ? null : trim($note);
        if ($note === '') {
            $note = null;
        }
        if ($reason === RhuVisitQueueEntry::CLOSE_REASON_OTHER && $note === null) {
            throw ValidationException::withMessages([
                'note' => ['A note is required when the reason is Other.'],
            ]);
        }
        if ($note !== null && mb_strlen($note) > self::CLOSE_NOTE_MAX_LENGTH) {
            throw ValidationException::withMessages([
                'note' => ['The note may not be longer than '.self::CLOSE_NOTE_MAX_LENGTH.' characters.'],
            ]);
        }

        $closed = null;
        $conflictId = null;
        DB::transaction(function () use ($user, $entryId, $reason, $note, &$closed, &$conflictId): void {
            $entry = $this->lockedVisit($user, $entryId);
            if ($entry->closed_at !== null || $entry->status !== RhuVisitQueueEntry::STATUS_WAITING) {
                $conflictId = $entry->id;
                return;
            }

            $entry->update([
                'status' => RhuVisitQueueEntry::STATUS_CLOSED,
                'closed_at' => now(),
                'closed_by' => $user->id,
                'close_reason' => $reason,
                'close_note' => $note,
            ]);

            AuditLog::create([
                'user_id' => $user->id,
                'action' => 'visit_closed',
                'module' => 'rhu_visit_queue',
                'description' => implode('; ', array_filter([
                    "visit_id={$entry->id}",
                    "reason={$reason}",
                    $note !== null ? 'note_present=1' : null,
                ])).'.',
            ]);

            $closed = $entry->fresh();
        });
        if ($conflictId !== null) {
            throw new RhuVisitStateException('VISIT_NOT_WAITING', 'Only a waiting visit can be closed.', $conflictId);
        }

        return $closed ?? throw new \LogicException('Close did not persist the visit.');
    }

    /**
     * Mint one consultation identity for a waiting visit, or return the existing
     * one. Selected follow-up ids are stored on the visit; they are not fulfilled.
     * No doctor is assigned and no draft is created.
     *
     * @param  list<int>  $followUpTaskIds
     */
    public function start(User $user, int $entryId, array $followUpTaskIds = [], ?string $entryConsultationUuid = null): RhuVisitQueueEntry
    {
        $this->authorizeRhuUser($user);
        ActionPermissions::ensure($user, 'consultations.encode');

        // Explicit fresh entry may select follow-ups on an already-started,
        // empty visit (including after discard). Serialize with draft creation.
        if ($entryConsultationUuid !== null) {
            return app(FormDraftRecoveryKeyService::class)->withClinicalIdentity(
                $entryConsultationUuid,
                fn () => $this->startWithinIdentity($user, $entryId, $followUpTaskIds, $entryConsultationUuid)
            );
        }

        return $this->startWithinIdentity($user, $entryId, $followUpTaskIds);
    }

    private function startWithinIdentity(User $user, int $entryId, array $followUpTaskIds, ?string $entryConsultationUuid = null): RhuVisitQueueEntry
    {
        $started = null;
        $conflict = null;
        DB::transaction(function () use ($user, $entryId, $followUpTaskIds, $entryConsultationUuid, &$started, &$conflict): void {
            $entry = $this->lockedVisit($user, $entryId);
            if ($entry->closed_at !== null || $entry->status === RhuVisitQueueEntry::STATUS_CLOSED) {
                $conflict = ['errorCode' => 'VISIT_CLOSED', 'message' => 'A closed visit cannot be started.', 'id' => $entry->id];
                return;
            }
            if ($entry->status === RhuVisitQueueEntry::STATUS_IN_CONSULTATION
                && filled($entry->consultation_uuid)) {
                if ($entryConsultationUuid !== null) {
                    if (strcasecmp($entry->consultation_uuid, $entryConsultationUuid) !== 0
                        || HealthRecordDraft::where('consultation_uuid', $entryConsultationUuid)->where('status', HealthRecordDraft::STATUS_ACTIVE)->exists()
                        || HealthRecord::where('consultation_uuid', $entryConsultationUuid)->exists()) {
                        $conflict = ['errorCode' => 'CONSULTATION_ENTRY_CHANGED', 'message' => 'The consultation changed. Reopen it and review its unfinished work.', 'id' => $entry->id];
                        return;
                    }
                    $entry->update(['continued_follow_up_task_ids' => $this->eligibleFollowUpTaskIds($entry, $followUpTaskIds)]);
                }
                $started = $entry;
                return;
            }
            if ($entryConsultationUuid !== null) {
                $conflict = ['errorCode' => 'CONSULTATION_ENTRY_CHANGED', 'message' => 'The consultation changed. Reopen it from the queue.', 'id' => $entry->id];
                return;
            }
            if ($entry->status !== RhuVisitQueueEntry::STATUS_WAITING || filled($entry->consultation_uuid)) {
                $conflict = ['errorCode' => 'VISIT_NOT_WAITING', 'message' => 'Only a waiting visit can start a consultation.', 'id' => $entry->id];
                return;
            }

            $entry->update([
                'status' => RhuVisitQueueEntry::STATUS_IN_CONSULTATION,
                'consultation_uuid' => (string) Str::uuid(),
                'continued_follow_up_task_ids' => $this->eligibleFollowUpTaskIds($entry, $followUpTaskIds),
            ]);
            $started = $entry->fresh();
        });
        if ($conflict !== null) {
            throw new RhuVisitStateException($conflict['errorCode'], $conflict['message'], $conflict['id']);
        }

        return $started ?? throw new \LogicException('Start did not persist the consultation identity.');
    }

    /**
     * The visit that owns this RHU ITR: in consultation (or captured for paper encoding),
     * same patient and uuid.
     */
    public function authorizeInConsultation(User $user, int $entryId, int $patientId, ?string $consultationUuid): RhuVisitQueueEntry
    {
        $this->authorizeRhuUser($user);
        $entry = $this->find($user, $entryId);
        $inConsultation = $entry->status === RhuVisitQueueEntry::STATUS_IN_CONSULTATION
            && $entry->closed_at === null;
        $awaitingEncoding = $entry->isAwaitingEncoding();

        if ((int) $entry->patient_id !== $patientId
            || (! $inConsultation && ! $awaitingEncoding)
            || ! filled($entry->consultation_uuid)) {
            throw new RhuVisitStateException(
                'VISIT_NOT_IN_CONSULTATION',
                'This visit is not in consultation.',
                $entry->id
            );
        }
        if ($consultationUuid && strcasecmp((string) $entry->consultation_uuid, $consultationUuid) !== 0) {
            throw ValidationException::withMessages([
                'consultation_uuid' => ['This consultation does not match the started visit.'],
            ]);
        }

        return $entry;
    }

    /**
     * Transitions an existing RHU visit (or creates a new non-blocking queue row)
     * into `awaiting_encoding` with `closed_at` set so the live waiting queue clears
     * and the patient can check in again on a later day before encoding finishes.
     */
    public function captureForPaperEncoding(
        User $user,
        Patient $patient,
        ?int $entryId,
        ?int $referralId,
        string $consultationUuid
    ): RhuVisitQueueEntry {
        $rhuId = $this->authorizeRhuUser($user);

        return DB::transaction(function () use ($user, $rhuId, $patient, $entryId, $referralId, $consultationUuid): RhuVisitQueueEntry {
            if ($entryId !== null) {
                $entry = $this->lockedVisit($user, $entryId);
                if ((int) $entry->patient_id !== (int) $patient->id) {
                    throw ValidationException::withMessages([
                        'rhu_visit_id' => ['This visit does not belong to the selected patient.'],
                    ]);
                }
                if ($entry->closed_at !== null || $entry->status === RhuVisitQueueEntry::STATUS_CLOSED) {
                    throw new RhuVisitStateException(
                        'VISIT_CLOSED',
                        'A closed visit cannot be captured for paper encoding.',
                        $entry->id
                    );
                }
                if ($entry->status === RhuVisitQueueEntry::STATUS_IN_CONSULTATION && filled($entry->consultation_uuid)) {
                    $hasActiveWork = HealthRecordDraft::where('consultation_uuid', $entry->consultation_uuid)
                        ->where('status', HealthRecordDraft::STATUS_ACTIVE)
                        ->exists()
                        || HealthRecord::where('consultation_uuid', $entry->consultation_uuid)->exists();
                    if ($hasActiveWork) {
                        throw new RhuVisitStateException(
                            'CONSULTATION_ALREADY_STARTED',
                            'This visit already has an active consultation draft or finalized record.',
                            $entry->id
                        );
                    }
                }

                $uuid = filled($entry->consultation_uuid) ? (string) $entry->consultation_uuid : $consultationUuid;
                $entry->update([
                    'status' => RhuVisitQueueEntry::STATUS_AWAITING_ENCODING,
                    'closed_at' => now(),
                    'closed_by' => $user->id,
                    'close_reason' => RhuVisitQueueEntry::CLOSE_REASON_CAPTURED_FOR_ENCODING,
                    'close_note' => null,
                    'consultation_uuid' => $uuid,
                ]);

                AuditLog::create([
                    'user_id' => $user->id,
                    'action' => 'visit_captured_for_encoding',
                    'module' => 'rhu_visit_queue',
                    'description' => "Captured paper form for visit {$entry->id}; moved off live queue awaiting encoding.",
                ]);

                return $entry->fresh();
            }

            // Batch capture without an existing queue row: link an eligible Received referral if requested/available.
            $resolvedReferralId = $referralId;
            if ($resolvedReferralId !== null) {
                $this->authorizeCheckInReferral($user, $patient, $resolvedReferralId);
            } else {
                $resolvedReferralId = $this->eligibleReturnReferralId($rhuId, (int) $patient->id);
                if ($resolvedReferralId !== null) {
                    $this->authorizeCheckInReferral($user, $patient, $resolvedReferralId);
                }
            }

            $source = $resolvedReferralId !== null
                ? RhuVisitQueueEntry::SOURCE_REFERRAL
                : RhuVisitQueueEntry::SOURCE_WALK_IN;

            $entry = RhuVisitQueueEntry::create([
                'rural_health_unit_id' => $rhuId,
                'patient_id' => $patient->id,
                'referral_id' => $resolvedReferralId,
                'source' => $source,
                'status' => RhuVisitQueueEntry::STATUS_AWAITING_ENCODING,
                'checked_in_at' => now(),
                'closed_at' => now(),
                'checked_in_by' => $user->id,
                'closed_by' => $user->id,
                'close_reason' => RhuVisitQueueEntry::CLOSE_REASON_CAPTURED_FOR_ENCODING,
                'consultation_uuid' => $consultationUuid,
                'check_in_key' => 'paper-'.$consultationUuid,
            ]);

            AuditLog::create([
                'user_id' => $user->id,
                'action' => 'visit_captured_for_encoding',
                'module' => 'rhu_visit_queue',
                'description' => "Created awaiting-encoding visit {$entry->id} for paper form capture.",
            ]);

            return $entry->fresh();
        });
    }

    public function attachFollowUpsToPaperVisit(User $user, int $entryId, array $followUpTaskIds): void
    {
        $this->authorizeRhuUser($user);
        DB::transaction(function () use ($user, $entryId, $followUpTaskIds): void {
            $entry = $this->lockedVisit($user, $entryId);
            if (! $entry->isAwaitingEncoding()) {
                return;
            }
            $entry->update([
                'continued_follow_up_task_ids' => $this->eligibleFollowUpTaskIds($entry, $followUpTaskIds),
            ]);
        });
    }

    public function voidPaperEncodingVisit(User $user, int $entryId, string $reason): void
    {
        if (! $user->isRhu()) {
            return;
        }
        $entry = RhuVisitQueueEntry::query()
            ->whereKey($entryId)
            ->where('rural_health_unit_id', $user->rural_health_unit_id)
            ->lockForUpdate()
            ->first();

        if ($entry === null || ! $entry->isAwaitingEncoding()) {
            return;
        }

        $entry->update([
            'status' => RhuVisitQueueEntry::STATUS_CLOSED,
            'closed_at' => $entry->closed_at ?? now(),
            'closed_by' => $user->id,
            'close_reason' => RhuVisitQueueEntry::CLOSE_REASON_OTHER,
            'close_note' => Str::limit('Paper intake voided: '.$reason, self::CLOSE_NOTE_MAX_LENGTH, ''),
        ]);
    }

    /**
     * D11: finalizing the health record closes the visit as completed.
     * Safe to call again on an already-completed visit of the same uuid.
     */
    public function completeConsultation(User $user, RhuVisitQueueEntry $entry, string $consultationUuid): RhuVisitQueueEntry
    {
        $entry = RhuVisitQueueEntry::query()->whereKey($entry->id)->lockForUpdate()->firstOrFail();
        if ($entry->closed_at !== null
            && $entry->close_reason === RhuVisitQueueEntry::CLOSE_REASON_COMPLETED
            && strcasecmp((string) $entry->consultation_uuid, $consultationUuid) === 0) {
            return $entry;
        }
        $awaitingEncoding = $entry->isAwaitingEncoding();
        if (! $awaitingEncoding && ($entry->closed_at !== null || $entry->status === RhuVisitQueueEntry::STATUS_CLOSED)) {
            throw new RhuVisitStateException(
                'VISIT_CLOSED',
                'A closed visit cannot be completed.',
                $entry->id
            );
        }
        if ((! $awaitingEncoding && $entry->status !== RhuVisitQueueEntry::STATUS_IN_CONSULTATION)
            || strcasecmp((string) $entry->consultation_uuid, $consultationUuid) !== 0) {
            throw new RhuVisitStateException(
                'VISIT_NOT_IN_CONSULTATION',
                'This visit is not in consultation.',
                $entry->id
            );
        }

        $entry->update([
            'status' => RhuVisitQueueEntry::STATUS_CLOSED,
            'closed_at' => $entry->closed_at ?? now(),
            'closed_by' => $user->id,
            'close_reason' => RhuVisitQueueEntry::CLOSE_REASON_COMPLETED,
            'close_note' => null,
        ]);

        AuditLog::create([
            'user_id' => $user->id,
            'action' => 'visit_completed',
            'module' => 'rhu_visit_queue',
            'description' => "Completed visit {$entry->id} by finalizing the consultation.",
        ]);

        return $entry->fresh();
    }

    /** Return the visit's existing consultation identity. */
    public function resume(User $user, int $entryId): RhuVisitQueueEntry
    {
        $this->authorizeRhuUser($user);
        abort_unless(
            ActionPermissions::allows($user, 'consultations.encode')
            || ActionPermissions::allows($user, 'consultations.finalize'),
            403,
            'This action is not allowed for your role.'
        );
        $entry = $this->find($user, $entryId);
        $inConsultation = $entry->status === RhuVisitQueueEntry::STATUS_IN_CONSULTATION
            && $entry->closed_at === null;
        $awaitingEncoding = $entry->isAwaitingEncoding();

        if ((! $inConsultation && ! $awaitingEncoding)
            || ! filled($entry->consultation_uuid)) {
            throw new RhuVisitStateException(
                'VISIT_NOT_IN_CONSULTATION',
                'This visit is not in consultation.',
                $entry->id
            );
        }

        return $entry;
    }

    /**
     * @return Collection<int, RhuVisitQueueEntry>
     */
    public function list(User $user, bool $activeOnly = true): Collection
    {
        $rhuId = $this->authorizeRhuUser($user);

        return RhuVisitQueueEntry::query()
            ->where('rural_health_unit_id', $rhuId)
            ->when($activeOnly, fn ($query) => $query->active())
            ->with('patient')
            ->orderBy('checked_in_at')
            ->orderBy('id')
            ->get();
    }

    /**
     * D3/D4: called inside ReferralWorkflowService::transition() when a referral
     * becomes Received. An active visit already in the queue gains the referral
     * link when it has none, and is otherwise left as it is.
     */
    public function recordReferralArrival(User $user, Referral $referral): RhuVisitQueueEntry
    {
        if ($active = $this->linkActiveVisit($referral)) {
            return $active;
        }

        try {
            return $this->performCheckIn(
                $user,
                (int) $referral->patient_id,
                (int) $referral->id,
                self::ARRIVAL_KEY_PREFIX.$referral->id,
                true
            )['entry'];
        } catch (RhuVisitDuplicateActiveException $exception) {
            // A concurrent check-in committed after our lookup; link the winner instead.
            return $this->linkActiveVisit($referral) ?? throw $exception;
        }
    }

    private function linkActiveVisit(Referral $referral): ?RhuVisitQueueEntry
    {
        $active = RhuVisitQueueEntry::query()
            ->active()
            ->where('rural_health_unit_id', $referral->rural_health_unit_id)
            ->where('patient_id', $referral->patient_id)
            ->lockForUpdate()
            ->first();

        if ($active !== null && $active->referral_id === null) {
            $active->update(['referral_id' => $referral->id]);
        }

        return $active;
    }

    /**
     * The only write. Its own transaction becomes a savepoint inside a caller's
     * transaction, so a unique violation on PostgreSQL does not abort the caller.
     */
    protected function insert(array $attributes): RhuVisitQueueEntry
    {
        return DB::transaction(fn (): RhuVisitQueueEntry => RhuVisitQueueEntry::create($attributes));
    }

    /**
     * Patients the RHU may check in, found by every whitespace-separated token
     * of a name, PhilHealth number or contact number. An empty query finds nothing.
     *
     * @return list<array{patient: Patient, active_visit_id: int|null}>
     */
    public function searchPatients(User $user, string $query): array
    {
        $rhuId = $this->authorizeRhuUser($user);
        // A handful of tokens is plenty for a name; each one adds a group of OR conditions.
        $tokens = array_slice(preg_split('/\s+/', trim($query), -1, PREG_SPLIT_NO_EMPTY) ?: [], 0, self::SEARCH_MAX_TOKENS);
        if ($tokens === []) {
            return [];
        }

        $patients = $this->facilityAccess->scopeRhuWalkInPatients(Patient::query(), $user)
            ->where(fn ($inactive) => $inactive->whereNull('status')->orWhere('status', '!=', 'inactive'));
        foreach ($tokens as $token) {
            // Lower-cased on both sides: PostgreSQL LIKE is case-sensitive, SQLite's is not.
            // '!' is the escape character because it needs no quoting on any driver.
            $like = '%'.str_replace(['!', '%', '_'], ['!!', '!%', '!_'], mb_strtolower($token)).'%';
            $patients->where(function ($match) use ($like): void {
                foreach (['first_name', 'middle_name', 'last_name', 'philhealth_number', 'contact_number'] as $column) {
                    $match->orWhereRaw("LOWER({$column}) LIKE ? ESCAPE '!'", [$like]);
                }
            });
        }

        return $this->withActiveVisitIds($rhuId, $patients->orderBy('id')->limit(10)->get());
    }

    /**
     * Newest patients eligible for a direct walk-in from the check-in desk preview.
     * Excludes anyone already in today's queue or with a Pending referral to this RHU
     * (those arrivals belong in Incoming Referrals). Manual search is unchanged.
     *
     * @return list<array{patient: Patient, active_visit_id: int|null}>
     */
    public function recentPatients(User $user, ?int $limit = null): array
    {
        $rhuId = $this->authorizeRhuUser($user);
        $take = max(1, min(self::RECENT_PATIENTS_MAX, $limit ?? self::RECENT_PATIENTS_DEFAULT));

        $patients = $this->facilityAccess->scopeRhuWalkInPatients(Patient::query(), $user)
            ->where(fn ($inactive) => $inactive->whereNull('status')->orWhere('status', '!=', 'inactive'))
            ->whereDoesntHave('referrals', fn ($referrals) => $referrals
                ->where('rural_health_unit_id', $rhuId)
                ->where('status', Referral::STATUS_PENDING))
            ->whereNotExists(function ($active) use ($rhuId): void {
                $active->selectRaw('1')
                    ->from((new RhuVisitQueueEntry)->getTable())
                    ->whereColumn('patient_id', (new Patient)->getTable().'.id')
                    ->where('rural_health_unit_id', $rhuId)
                    ->whereNull('closed_at');
            })
            ->orderByDesc('id')
            ->limit($take)
            ->get();

        return $this->withActiveVisitIds($rhuId, $patients);
    }

    /**
     * Pending BHC referrals for a walk-in-eligible patient at this RHU.
     * Intake identity only; status is not changed and no visit is created.
     *
     * @return array{count: int, referrals: list<array{referral_id: int, tracking_id: string|null, status: string, sending_bhc: string|null, referred_at: string|null}>}
     */
    public function pendingReferralsForCheckIn(User $user, int $patientId): array
    {
        $rhuId = $this->authorizeRhuUser($user);
        $patient = Patient::query()->whereKey($patientId)->firstOrFail();
        abort_unless(
            $this->facilityAccess->scopeRhuWalkInPatients(Patient::query(), $user)->whereKey($patient->id)->exists(),
            403,
            self::DENIED_MESSAGE
        );

        $referrals = Referral::query()
            ->where('rural_health_unit_id', $rhuId)
            ->where('patient_id', $patient->id)
            ->where('status', Referral::STATUS_PENDING)
            ->orderBy('id')
            ->get()
            ->map(function (Referral $referral): array {
                $summary = ReferralArrivalSummary::for($referral);

                return [
                    'referral_id' => $summary['referral_id'],
                    'tracking_id' => $summary['tracking_id'],
                    'status' => $summary['status'],
                    'sending_bhc' => $summary['sending_bhc'],
                    'referred_at' => $summary['referred_at'],
                ];
            })
            ->values()
            ->all();

        return ['count' => count($referrals), 'referrals' => $referrals];
    }

    /**
     * Active RHU follow-up tasks for Visit Check-in. Desk metadata only; tasks
     * are not fulfilled, cancelled, or assigned to a visit here.
     *
     * @return array{count: int, follow_ups: list<array{id: int, due_date: string|null, state: string, is_overdue: bool}>}
     */
    public function pendingFollowUpsForCheckIn(User $user, int $patientId): array
    {
        $rhuId = $this->authorizeRhuUser($user);
        $patient = Patient::query()->whereKey($patientId)->firstOrFail();
        abort_unless(
            $this->facilityAccess->scopeRhuWalkInPatients(Patient::query(), $user)->whereKey($patient->id)->exists(),
            403,
            self::DENIED_MESSAGE
        );

        $followUps = FollowUpTask::query()
            ->where('patient_id', $patient->id)
            ->where('rural_health_unit_id', $rhuId)
            ->whereIn('state', FollowUpTask::ACTIVE_STATES)
            ->whereNull('fulfilled_at')
            ->whereNull('rescheduled_to_id')
            ->orderBy('due_date')
            ->orderBy('id')
            ->get()
            ->map(function (FollowUpTask $task): array {
                $dueDate = $task->due_date?->toDateString();

                return [
                    'id' => (int) $task->id,
                    'due_date' => $dueDate,
                    'state' => (string) $task->state,
                    'is_overdue' => $task->due_date !== null && $task->due_date->lt(today()),
                ];
            })
            ->values()
            ->all();

        return ['count' => count($followUps), 'follow_ups' => $followUps];
    }

    /**
     * Active patients this RHU can see with the same first name, last name
     * (trimmed, case-insensitive) and birthdate. Without a birthdate nothing is
     * matched: a name alone is not enough to call someone a duplicate.
     *
     * @return list<array{patient: Patient, active_visit_id: int|null}>
     */
    public function findPossibleDuplicates(User $user, string $firstName, string $lastName, ?string $birthdate): array
    {
        $rhuId = $this->authorizeRhuUser($user);
        if ($birthdate === null || trim($birthdate) === '') {
            return [];
        }

        $matches = Patient::query()
            ->where('rural_health_unit_id', $rhuId)
            ->where(fn ($inactive) => $inactive->whereNull('status')->orWhere('status', '!=', 'inactive'))
            ->whereRaw('lower(trim(first_name)) = ?', [mb_strtolower(trim($firstName))])
            ->whereRaw('lower(trim(last_name)) = ?', [mb_strtolower(trim($lastName))])
            ->whereDate('birthdate', Carbon::parse($birthdate)->toDateString())
            ->orderBy('id')
            ->limit(5)
            ->get();

        return $this->withActiveVisitIds($rhuId, $matches);
    }

    /**
     * @param  iterable<Patient>  $patients
     * @return list<array{patient: Patient, active_visit_id: int|null}>
     */
    private function withActiveVisitIds(int $rhuId, iterable $patients): array
    {
        $patients = collect($patients);
        $visits = RhuVisitQueueEntry::query()
            ->active()
            ->where('rural_health_unit_id', $rhuId)
            ->whereIn('patient_id', $patients->pluck('id'))
            ->pluck('id', 'patient_id');

        return $patients
            ->map(fn (Patient $patient): array => ['patient' => $patient, 'active_visit_id' => $visits[$patient->id] ?? null])
            ->values()
            ->all();
    }

    /**
     * @param  list<mixed>  $ids
     * @return list<int>
     */
    private function eligibleFollowUpTaskIds(RhuVisitQueueEntry $entry, array $ids): array
    {
        $selected = [];
        foreach ($ids as $id) {
            $taskId = (int) $id;
            if ($taskId > 0 && ! in_array($taskId, $selected, true)) {
                $selected[] = $taskId;
            }
        }
        if ($selected === []) {
            return [];
        }

        $tasks = FollowUpTask::query()->whereIn('id', $selected)->get()->keyBy('id');
        foreach ($selected as $index => $taskId) {
            $task = $tasks->get($taskId);
            $samePatient = $task !== null && (int) $task->patient_id === (int) $entry->patient_id;
            $sameFacility = $task !== null && (int) $task->rural_health_unit_id === (int) $entry->rural_health_unit_id;
            if (! $samePatient || ! $sameFacility) {
                throw ValidationException::withMessages([
                    "follow_up_task_ids.$index" => 'This follow-up does not belong to this patient.',
                ]);
            }
            $pending = in_array($task->state, FollowUpTask::ACTIVE_STATES, true)
                && $task->fulfilled_at === null
                && $task->rescheduled_to_id === null;
            if (! $pending) {
                throw ValidationException::withMessages([
                    "follow_up_task_ids.$index" => 'This follow-up is no longer pending.',
                ]);
            }
        }

        return $selected;
    }

    private function lockedVisit(User $user, int $entryId): RhuVisitQueueEntry
    {
        $rhuId = $this->authorizeRhuUser($user);

        return RhuVisitQueueEntry::query()
            ->where('rural_health_unit_id', $rhuId)
            ->whereKey($entryId)
            ->lockForUpdate()
            ->firstOrFail();
    }

    /** Only RHU staff with an active facility assignment; returns their RHU id. */
    private function authorizeRhuUser(User $user): int
    {
        abort_unless(
            $user->isRhu() && $this->facilityAccess->hasValidFacilityAssignment($user),
            403,
            self::DENIED_MESSAGE
        );

        return (int) $user->rural_health_unit_id;
    }

    private function authorizeCheckInReferral(User $user, Patient $patient, int $referralId): void
    {
        $referral = Referral::findOrFail($referralId);
        $this->facilityAccess->authorizeRhuReferralAction($user, $referral);
        if ((int) $referral->patient_id !== (int) $patient->id) {
            throw ValidationException::withMessages([
                'referral_id' => ['This referral belongs to a different patient.'],
            ]);
        }
    }

    private function assertNoPendingReferralForWalkIn(int $rhuId, int $patientId): void
    {
        $hasPending = Referral::query()
            ->where('rural_health_unit_id', $rhuId)
            ->where('patient_id', $patientId)
            ->where('status', Referral::STATUS_PENDING)
            ->exists();

        if ($hasPending) {
            throw new RhuVisitPendingReferralException();
        }
    }

    /**
     * The single Received referral a new walk-in may continue. None, or more
     * than one match, stays a true walk-in. The latest visit is the most
     * recent check-in, then the highest id.
     */
    private function eligibleReturnReferralId(int $rhuId, int $patientId): ?int
    {
        $referralIds = Referral::query()
            ->where('patient_id', $patientId)
            ->where('rural_health_unit_id', $rhuId)
            ->where('status', Referral::STATUS_RECEIVED)
            ->orderBy('id')
            ->pluck('id');
        if ($referralIds->isEmpty()) {
            return null;
        }

        $latestByReferral = RhuVisitQueueEntry::query()
            ->whereIn('referral_id', $referralIds)
            ->orderByDesc('checked_in_at')
            ->orderByDesc('id')
            ->get()
            ->unique('referral_id')
            ->keyBy('referral_id');

        $eligible = [];
        foreach ($referralIds as $referralId) {
            $latest = $latestByReferral->get($referralId);
            $canReturn = $latest === null || (
                $latest->closed_at !== null
                && $latest->status === RhuVisitQueueEntry::STATUS_CLOSED
                && in_array($latest->close_reason, RhuVisitQueueEntry::CLOSE_REASONS, true)
            );
            if ($canReturn) {
                $eligible[] = (int) $referralId;
            }
        }

        return count($eligible) === 1 ? $eligible[0] : null;
    }

    /**
     * @return array{entry: RhuVisitQueueEntry, created: bool}|null
     */
    private function resolveExisting(int $rhuId, string $key, int $patientId, ?int $referralId, string $source): ?array
    {
        $sameKey = RhuVisitQueueEntry::query()
            ->where('rural_health_unit_id', $rhuId)
            ->where('check_in_key', $key)
            ->first();

        if ($sameKey !== null) {
            // A walk-in visit may gain a referral link after check-in (D4), so its
            // referral_id is not part of what the original request sent. A return
            // check-in is stored as a referral under the client's own key, and
            // submitting that key again is the same check-in.
            $samePatient = (int) $sameKey->patient_id === $patientId;
            $returnReplay = $source === RhuVisitQueueEntry::SOURCE_WALK_IN
                && $sameKey->source === RhuVisitQueueEntry::SOURCE_REFERRAL
                && $samePatient;
            $sameReferral = $source === RhuVisitQueueEntry::SOURCE_WALK_IN
                || (int) $sameKey->referral_id === $referralId;
            $samePayload = $samePatient
                && ($sameKey->source === $source || $returnReplay)
                && $sameReferral;

            if (! $samePayload) {
                throw new RhuVisitCheckInKeyConflictException();
            }

            return ['entry' => $sameKey, 'created' => false];
        }

        $active = RhuVisitQueueEntry::query()
            ->active()
            ->where('rural_health_unit_id', $rhuId)
            ->where('patient_id', $patientId)
            ->first();

        if ($active !== null) {
            throw new RhuVisitDuplicateActiveException($active);
        }

        return null;
    }
}
