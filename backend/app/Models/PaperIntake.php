<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class PaperIntake extends Model
{
    public const STATUS_CAPTURED = 'captured';

    public const STATUS_NEEDS_RECAPTURE = 'needs_recapture';

    public const STATUS_ENCODING = 'encoding';

    public const STATUS_ENCODED = 'encoded';

    public const STATUS_VOIDED = 'voided';

    public const ACTIVE_PENDING_STATUSES = [
        self::STATUS_CAPTURED,
        self::STATUS_NEEDS_RECAPTURE,
        self::STATUS_ENCODING,
    ];

    public const MUTABLE_PAGE_STATUSES = [
        self::STATUS_CAPTURED,
        self::STATUS_NEEDS_RECAPTURE,
        self::STATUS_ENCODING,
    ];

    public $incrementing = false;

    protected $keyType = 'string';

    protected $guarded = [];

    protected $casts = [
        'visit_date' => 'date:Y-m-d',
        'has_paper_dispensing' => 'boolean',
        'captured_at' => 'datetime',
        'flagged_at' => 'datetime',
        'voided_at' => 'datetime',
        'encoded_at' => 'datetime',
        'version' => 'integer',
    ];

    public function patient(): BelongsTo
    {
        return $this->belongsTo(Patient::class);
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

    public function referral(): BelongsTo
    {
        return $this->belongsTo(Referral::class);
    }

    public function draft(): BelongsTo
    {
        return $this->belongsTo(HealthRecordDraft::class, 'health_record_draft_id');
    }

    public function healthRecord(): BelongsTo
    {
        return $this->belongsTo(HealthRecord::class);
    }

    public function capturedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'captured_by');
    }

    public function encodedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'encoded_by');
    }

    public function attendingProvider(): BelongsTo
    {
        return $this->belongsTo(User::class, 'attending_provider_id');
    }

    public function flaggedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'flagged_by');
    }

    public function voidedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'voided_by');
    }

    public function pages(): HasMany
    {
        return $this->hasMany(PaperIntakePage::class, 'paper_intake_id')
            ->whereNull('removed_at')
            ->orderBy('page_order')
            ->orderBy('created_at');
    }

    public function allPages(): HasMany
    {
        return $this->hasMany(PaperIntakePage::class, 'paper_intake_id');
    }

    public function isMutable(): bool
    {
        return in_array($this->status, self::MUTABLE_PAGE_STATUSES, true);
    }

    public function isEncoded(): bool
    {
        return $this->status === self::STATUS_ENCODED;
    }

    public function isVoided(): bool
    {
        return $this->status === self::STATUS_VOIDED;
    }
}
