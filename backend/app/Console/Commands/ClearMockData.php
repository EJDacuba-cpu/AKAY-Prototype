<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Throwable;

/**
 * Wipes all mock clinical/operational data while preserving accounts and facilities.
 *
 * Tables are discovered from the live schema, so anything not in KEEP_TABLES is cleared.
 * The command refuses to run if a preserved table has a foreign key into a cleared table,
 * so a TRUNCATE can never silently cascade into users or facilities.
 */
class ClearMockData extends Command
{
    protected $signature = 'akay:clear-mock-data
        {--dry-run : List what would be cleared without deleting anything}
        {--keep-files : Do not delete uploaded laboratory attachment files from storage}
        {--force : Skip the confirmation prompt}';

    protected $description = 'Delete all patients, health records, drafts, follow-ups, monitoring, referrals, inventory, notifications and logs. Keeps users and facilities.';

    /** Tables that survive the cleanup. */
    private const KEEP_TABLES = [
        // Laravel framework
        'migrations',
        'cache',
        'cache_locks',
        'jobs',
        'job_batches',
        'failed_jobs',

        // Users & authentication
        'users',
        'sessions',
        'personal_access_tokens',
        'password_reset_tokens',
        'password_reset_requests',
        'account_invites',

        // Facilities & facility configuration
        'rural_health_units',
        'barangay_health_centers',
        'facility_assignments',
        'bhc_referral_destinations',
        'rhu_providers',
        'rhu_provider_unavailability',
    ];

    public function handle(): int
    {
        $driver = DB::connection()->getDriverName();
        if (! in_array($driver, ['pgsql', 'sqlite'], true)) {
            $this->error("Unsupported database driver [{$driver}]. Only pgsql and sqlite are supported.");

            return self::FAILURE;
        }

        $allTables = $this->listTables($driver);
        $clearTables = array_values(array_diff($allTables, self::KEEP_TABLES));
        sort($clearTables);

        if ($clearTables === []) {
            $this->info('Nothing to clear.');

            return self::SUCCESS;
        }

        // Safety: a kept table must never reference a cleared table.
        $blocking = array_filter(
            $this->foreignKeys($driver, $allTables),
            fn (array $fk) => in_array($fk['child'], self::KEEP_TABLES, true)
                && in_array($fk['parent'], $clearTables, true)
        );
        if ($blocking !== []) {
            $this->error('Aborting: preserved tables reference tables that would be cleared:');
            foreach ($blocking as $fk) {
                $this->line("  - {$fk['child']} -> {$fk['parent']}");
            }

            return self::FAILURE;
        }

        $this->info('Database: '.DB::connection()->getDatabaseName()." ({$driver})");
        $this->newLine();

        $rows = [];
        $total = 0;
        foreach ($clearTables as $table) {
            $count = (int) DB::table($table)->count();
            $total += $count;
            $rows[] = [$table, number_format($count)];
        }
        $this->table(['Table to clear', 'Rows'], $rows);
        $this->line('Preserved: '.implode(', ', array_values(array_intersect(self::KEEP_TABLES, $allTables))));
        $this->newLine();

        $attachmentFiles = $this->option('keep-files') ? [] : $this->attachmentFiles($allTables);
        if ($attachmentFiles !== []) {
            $this->line(count($attachmentFiles).' laboratory attachment file(s) will be deleted from storage.');
        }

        if ($this->option('dry-run')) {
            $this->warn("Dry run: {$total} row(s) across ".count($clearTables).' table(s) would be deleted. Nothing was changed.');

            return self::SUCCESS;
        }

        if (! $this->option('force')
            && ! $this->confirm("Permanently delete {$total} row(s) from ".count($clearTables).' table(s)?', false)) {
            $this->info('Cancelled.');

            return self::SUCCESS;
        }

        try {
            $this->truncate($driver, $clearTables);
        } catch (Throwable $e) {
            $this->error('Cleanup failed, nothing was committed: '.$e->getMessage());

            return self::FAILURE;
        }

        $this->deleteFiles($attachmentFiles);

        try {
            Cache::flush();
            $this->line('Application cache flushed.');
        } catch (Throwable $e) {
            $this->warn('Could not flush cache: '.$e->getMessage());
        }

        $this->info("Done. Cleared {$total} row(s) from ".count($clearTables).' table(s). Users and facilities were kept.');

        return self::SUCCESS;
    }

    /** @return list<string> */
    private function listTables(string $driver): array
    {
        if ($driver === 'pgsql') {
            return collect(DB::select(
                "select tablename from pg_tables where schemaname = current_schema() order by tablename"
            ))->pluck('tablename')->all();
        }

        return collect(DB::select(
            "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name"
        ))->pluck('name')->all();
    }

    /** @return list<array{child: string, parent: string}> */
    private function foreignKeys(string $driver, array $tables): array
    {
        if ($driver === 'pgsql') {
            return collect(DB::select(<<<'SQL'
                select child.relname as child, parent.relname as parent
                from pg_constraint c
                join pg_class child on child.oid = c.conrelid
                join pg_class parent on parent.oid = c.confrelid
                where c.contype = 'f'
                  and child.relnamespace = current_schema()::regnamespace
            SQL))->map(fn ($r) => ['child' => $r->child, 'parent' => $r->parent])->all();
        }

        $fks = [];
        foreach ($tables as $table) {
            foreach (DB::select('PRAGMA foreign_key_list("'.str_replace('"', '""', $table).'")') as $fk) {
                $fks[] = ['child' => $table, 'parent' => $fk->table];
            }
        }

        return $fks;
    }

    private function truncate(string $driver, array $tables): void
    {
        if ($driver === 'pgsql') {
            $list = implode(', ', array_map(fn ($t) => '"'.str_replace('"', '""', $t).'"', $tables));

            // No CASCADE on purpose: Postgres errors instead of silently wiping an unlisted table.
            DB::transaction(fn () => DB::statement("TRUNCATE TABLE {$list} RESTART IDENTITY"));

            return;
        }

        Schema::withoutForeignKeyConstraints(function () use ($tables) {
            DB::transaction(function () use ($tables) {
                foreach ($tables as $table) {
                    DB::table($table)->delete();
                }
                if (collect(DB::select("select name from sqlite_master where name = 'sqlite_sequence'"))->isNotEmpty()) {
                    DB::table('sqlite_sequence')->whereIn('name', $tables)->delete();
                }
            });
        });
    }

    /** @return list<array{disk: string, path: string}> */
    private function attachmentFiles(array $allTables): array
    {
        if (! in_array('laboratory_attachments', $allTables, true)
            || ! Schema::hasColumns('laboratory_attachments', ['disk', 'path'])) {
            return [];
        }

        return DB::table('laboratory_attachments')
            ->whereNotNull('path')
            ->select('disk', 'path')
            ->distinct()
            ->get()
            ->map(fn ($r) => ['disk' => $r->disk ?: config('filesystems.default'), 'path' => $r->path])
            ->all();
    }

    private function deleteFiles(array $files): void
    {
        $failed = 0;
        foreach ($files as $file) {
            try {
                Storage::disk($file['disk'])->delete($file['path']);
            } catch (Throwable) {
                $failed++;
            }
        }

        if ($files !== []) {
            $deleted = count($files) - $failed;
            $this->line("Deleted {$deleted} attachment file(s)".($failed ? ", {$failed} could not be removed." : '.'));
        }
    }
}
