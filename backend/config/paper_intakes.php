<?php

return [
    // Must name an existing private S3-compatible disk (e.g. Supabase Storage S3,
    // Cloudflare R2, or AWS S3). Local/public disks are refused outside tests.
    'disk' => env('PAPER_INTAKE_FILESYSTEM_DISK', 's3'),
    'max_pages' => max(1, min(20, (int) env('AKAY_PAPER_INTAKE_MAX_PAGES', 8))),
    'max_file_kb' => max(512, min(10240, (int) env('AKAY_PAPER_INTAKE_MAX_FILE_KB', 10240))),
    'max_thumb_kb' => 1024,
    'allowed_mimes' => ['image/jpeg', 'image/png', 'image/webp'],
    'overdue_amber_days' => max(1, (int) env('AKAY_PAPER_INTAKE_AMBER_DAYS', 3)),
    'overdue_red_days' => max(2, (int) env('AKAY_PAPER_INTAKE_RED_DAYS', 7)),
    'voided_retention_days' => max(1, (int) env('AKAY_PAPER_INTAKE_VOIDED_RETENTION_DAYS', 30)),
    'removed_page_retention_days' => max(1, (int) env('AKAY_PAPER_INTAKE_REMOVED_PAGE_RETENTION_DAYS', 7)),
    'prune_time' => env('AKAY_PAPER_INTAKE_PRUNE_TIME', '04:15'),
    'prune_overlap_minutes' => max(1, (int) env('AKAY_PAPER_INTAKE_PRUNE_OVERLAP_MINUTES', 60)),
];
