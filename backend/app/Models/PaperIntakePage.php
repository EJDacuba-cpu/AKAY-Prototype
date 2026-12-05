<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class PaperIntakePage extends Model
{
    public const ALLOWED_ROTATIONS = [0, 90, 180, 270];

    public const PAGE_LABELS = [
        'ITR Front',
        'ITR Back',
        'Prenatal',
        'EPI',
        'Lab / Other',
    ];

    public $incrementing = false;

    protected $keyType = 'string';

    protected $guarded = [];

    protected $hidden = [
        'disk',
        'path',
        'thumb_path',
    ];

    protected $casts = [
        'page_order' => 'integer',
        'rotation' => 'integer',
        'size' => 'integer',
        'width' => 'integer',
        'height' => 'integer',
        'uploaded_at' => 'datetime',
        'removed_at' => 'datetime',
        'purged_at' => 'datetime',
    ];

    public function intake(): BelongsTo
    {
        return $this->belongsTo(PaperIntake::class, 'paper_intake_id');
    }

    public function uploader(): BelongsTo
    {
        return $this->belongsTo(User::class, 'uploaded_by');
    }
}
