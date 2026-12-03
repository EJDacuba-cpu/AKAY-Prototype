<?php

namespace App\Services;

use App\Models\HealthRecord;
use App\Models\Patient;
use App\Models\Referral;
use App\Models\User;
use Illuminate\Support\Collection;

/**
 * RHU staff receive referral slips, not another facility's Clinic Ledger.
 * Before a referral is marked Received, RHU sees arrival/tracking metadata only;
 * clinical referral fields and linked BHC slip fields unlock upon receipt.
 */
class ReferralLinkedRecordRedactor
{
    private const UNRECEIVED_CLINICAL_FIELDS = [
        'health_record_id',
        'health_record',
        'healthRecord',
        'referral_category',
        'reason_for_referral',
        'chief_complaint',
        'initial_diagnosis',
        'initial_action_taken',
        'referring_practitioner',
        'remarks',
        'feedback',
        'updates',
    ];

    private const UNRECEIVED_PATIENT_HIDDEN = [
        'medical_background',
        'philhealth_number',
        'philhealth_status',
        'philhealth_category',
    ];

    public function redact(Referral $referral, User $user): Referral
    {
        if (! $user->isRhu()) {
            return $referral;
        }

        if (! $referral->isReceivedOrCompleted()) {
            return $this->redactToArrivalMetadata($referral);
        }

        if (! $referral->relationLoaded('healthRecord')) {
            return $referral;
        }

        $record = $referral->healthRecord;
        if (! $record instanceof HealthRecord) {
            return $referral;
        }

        $referral->setRelation('healthRecord', $this->slipRecord($record));

        return $referral;
    }

    /**
     * @param  Collection<int, Referral>|iterable<int, Referral>  $referrals
     * @return Collection<int, Referral>
     */
    public function redactMany(iterable $referrals, User $user): Collection
    {
        return Collection::make($referrals)
            ->map(fn (Referral $referral): Referral => $this->redact($referral, $user));
    }

    /**
     * @param  Collection<int, Referral>|iterable<int, Referral>  $referrals
     * @return Collection<int, Referral>
     */
    public function redactIntakeMany(iterable $referrals, User $user): Collection
    {
        if (! $user->isRhu()) {
            return Collection::make($referrals);
        }

        return Collection::make($referrals)
            ->map(fn (Referral $referral): Referral => $this->redactToArrivalMetadata($referral));
    }

    private function redactToArrivalMetadata(Referral $referral): Referral
    {
        $referral->unsetRelation('healthRecord');
        $referral->unsetRelation('feedback');
        $referral->unsetRelation('updates');
        $referral->makeHidden(self::UNRECEIVED_CLINICAL_FIELDS);

        if ($referral->relationLoaded('patient') && $referral->patient instanceof Patient) {
            $referral->patient->makeHidden(self::UNRECEIVED_PATIENT_HIDDEN);
        }

        return $referral;
    }

    private function slipRecord(HealthRecord $record): HealthRecord
    {
        $clinical = $record->toReferralSlipClinicalArray();
        $slip = new HealthRecord;
        $slip->forceFill($clinical);
        $slip->id = $clinical['id'];
        $slip->exists = true;
        $slip->syncOriginal();
        $slip->setVisible(array_keys($clinical));
        $slip->makeHidden(['outcome', 'outcome_sub_label']);

        return $slip;
    }
}
