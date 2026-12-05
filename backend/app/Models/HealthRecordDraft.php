<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasOne;

class HealthRecordDraft extends Model
{
    public const STATUS_ACTIVE = 'active';

    public const STATUS_CONSUMED = 'consumed';

    public const STATUS_DISCARDED = 'discarded';

    public const STATUS_EXPIRED = 'expired';

    protected $fillable = [
        'public_id',
        'consultation_uuid',
        'owner_user_id',
        'barangay_health_center_id',
        'rural_health_unit_id',
        'rhu_visit_id',
        'patient_id',
        'classification',
        'encrypted_payload',
        'version',
        'status',
        'consumed_health_record_id',
        'expires_at',
        'last_saved_at',
        'review_state', 'editor_user_id', 'editor_expires_at', 'last_editor_user_id', 'return_note',
    ];

    protected $hidden = [
        'id',
        'owner_user_id',
        'barangay_health_center_id',
        'rural_health_unit_id',
        'rhu_visit_id',
        'patient_id',
        'encrypted_payload',
        'consumed_health_record_id',
    ];

    protected $casts = [
        'version' => 'integer',
        'expires_at' => 'datetime',
        'last_saved_at' => 'datetime',
        'editor_expires_at' => 'datetime',
    ];

    public function owner(): BelongsTo
    {
        return $this->belongsTo(User::class, 'owner_user_id');
    }

    public function editor(): BelongsTo
    {
        return $this->belongsTo(User::class, 'editor_user_id');
    }

    public function barangayHealthCenter(): BelongsTo
    {
        return $this->belongsTo(BarangayHealthCenter::class);
    }

    public function ruralHealthUnit(): BelongsTo
    {
        return $this->belongsTo(RuralHealthUnit::class);
    }

    public function rhuVisit(): BelongsTo
    {
        return $this->belongsTo(RhuVisitQueueEntry::class, 'rhu_visit_id');
    }

    public function patient(): BelongsTo
    {
        return $this->belongsTo(Patient::class);
    }

    public function paperIntake(): HasOne
    {
        return $this->hasOne(PaperIntake::class, 'health_record_draft_id');
    }

    public function consumedHealthRecord(): BelongsTo
    {
        return $this->belongsTo(HealthRecord::class, 'consumed_health_record_id');
    }
}
