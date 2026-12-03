<?php

use App\Services\VitalSigns;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Backfills non-diagnostic vitalSignsStatus indicators (Low, Normal, High, "")
 * into existing saved BHC and RHU consultation drafts.
 *
 * Version, editor lease, and timestamps are intentionally left untouched so
 * active editing sessions do not experience optimistic-lock conflicts.
 */
return new class extends Migration
{
    public function up(): void
    {
        $updated = 0;
        $undecryptable = 0;

        DB::table('health_record_drafts')
            ->whereNotNull('encrypted_payload')
            ->select(['id', 'encrypted_payload'])
            ->chunkById(200, function ($rows) use (&$updated, &$undecryptable): void {
                foreach ($rows as $row) {
                    try {
                        $payload = json_decode(
                            Crypt::decryptString($row->encrypted_payload),
                            true,
                            flags: JSON_THROW_ON_ERROR
                        );
                    } catch (Throwable) {
                        $undecryptable++;

                        continue;
                    }

                    if (! is_array($payload)) {
                        continue;
                    }

                    $statuses = VitalSigns::statuses($payload);
                    if (($payload['vitalSignsStatus'] ?? null) === $statuses) {
                        continue;
                    }

                    $payload['vitalSignsStatus'] = $statuses;

                    DB::table('health_record_drafts')
                        ->where('id', $row->id)
                        ->update([
                            'encrypted_payload' => Crypt::encryptString(
                                json_encode($payload, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)
                            ),
                        ]);
                    $updated++;
                }
            });

        Log::info('Backfilled vitalSignsStatus in saved consultation drafts.', [
            'drafts_updated' => $updated,
            'drafts_undecryptable' => $undecryptable,
        ]);
    }

    public function down(): void
    {
        DB::table('health_record_drafts')
            ->whereNotNull('encrypted_payload')
            ->select(['id', 'encrypted_payload'])
            ->chunkById(200, function ($rows): void {
                foreach ($rows as $row) {
                    try {
                        $payload = json_decode(
                            Crypt::decryptString($row->encrypted_payload),
                            true,
                            flags: JSON_THROW_ON_ERROR
                        );
                    } catch (Throwable) {
                        continue;
                    }

                    if (! is_array($payload) || ! array_key_exists('vitalSignsStatus', $payload)) {
                        continue;
                    }

                    unset($payload['vitalSignsStatus']);

                    DB::table('health_record_drafts')
                        ->where('id', $row->id)
                        ->update([
                            'encrypted_payload' => Crypt::encryptString(
                                json_encode($payload === [] ? new stdClass : $payload, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)
                            ),
                        ]);
                }
            });
    }
};
