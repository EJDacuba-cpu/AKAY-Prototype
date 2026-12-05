<?php

namespace App\Console\Commands;

use App\Models\PaperIntake;
use App\Models\PaperIntakePage;
use App\Services\PaperIntakeStorage;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Purges object storage files ONLY for soft-removed pages and voided paper
 * intakes past their retention window. Active (captured/encoding/needs_recapture)
 * and finalized (encoded) source documents are NEVER auto-deleted.
 */
class PrunePaperIntakesCommand extends Command
{
    protected $signature = 'paper-intakes:prune';

    protected $description = 'Purge storage objects for soft-removed pages and expired voided paper intakes.';

    public function handle(PaperIntakeStorage $storage): int
    {
        $removedCutoff = now()->subDays((int) config('paper_intakes.removed_page_retention_days', 7));
        $voidedCutoff = now()->subDays((int) config('paper_intakes.voided_retention_days', 30));

        $purgedPages = 0;

        PaperIntakePage::query()
            ->whereNull('purged_at')
            ->where(function ($query) use ($removedCutoff, $voidedCutoff): void {
                $query->where('removed_at', '<=', $removedCutoff)
                    ->orWhereHas('intake', fn ($iq) => $iq
                        ->where('status', PaperIntake::STATUS_VOIDED)
                        ->where('voided_at', '<=', $voidedCutoff));
            })
            ->chunkById(50, function ($pages) use ($storage, &$purgedPages): void {
                foreach ($pages as $page) {
                    try {
                        $storage->deleteObject($page->disk, $page->path);
                        if (filled($page->thumb_path)) {
                            $storage->deleteObject($page->disk, (string) $page->thumb_path);
                        }
                        $page->update(['purged_at' => now()]);
                        $purgedPages++;
                    } catch (Throwable $exception) {
                        Log::warning('Failed to purge paper intake page object.', [
                            'page_id' => $page->id,
                            'exception_type' => $exception::class,
                        ]);
                    }
                }
            });

        $this->info("Purged {$purgedPages} paper intake storage object(s).");

        return self::SUCCESS;
    }
}
