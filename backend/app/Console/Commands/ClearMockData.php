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
        {--keep-files : Do not delete uploaded laboratory attachment or paper consultation photo files from storage}
        {--force : Skip the confirmation prompt}';

    protected $description = 'Delete all patients, health records, paper consultations, drafts, follow-ups, monitoring, referrals, TB cases, inventory, notifications and logs. Keeps users and facilities.';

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

        $allForeignKeys = $this->foreignKeys($driver, $allTables);

        // Safety: a kept table must never reference a cleared table.
        $blocking = array_filter(
            $allForeignKeys,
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

        $storageFiles = $this->option('keep-files') ? [] : $this->storageFiles($allTables);
        if ($storageFiles !== []) {
            $paperCount = count(array_filter($storageFiles, fn (array $f) => $f['source'] === 'paper'));
            $labCount = count(array_filter($storageFiles, fn (array $f) => $f['source'] === 'laboratory'));
            $parts = array_filter([
                $paperCount ? "{$paperCount} paper consultation photo file(s)" : null,
                $labCount ? "{$labCount} laboratory attachment file(s)" : null,
            ]);
            $this->line(implode(' and ', $parts).' will be deleted from storage.');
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
            $this->truncate($driver, $clearTables, $allForeignKeys);
        } catch (Throwable $e) {
            $this->error('Cleanup failed, nothing was committed: '.$e->getMessage());

            return self::FAILURE;
        }

        $this->deleteFiles($storageFiles);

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

    /**
     * @param  list<string>  $tables
     * @param  list<array{child: string, parent: string}>  $foreignKeys
     */
    private function truncate(string $driver, array $tables, array $foreignKeys = []): void
    {
        if ($driver === 'pgsql') {
            $list = implode(', ', array_map(fn ($t) => '"'.str_replace('"', '""', $t).'"', $tables));

            // No CASCADE on purpose: Postgres errors instead of silently wiping an unlisted table.
            DB::transaction(fn () => DB::statement("TRUNCATE TABLE {$list} RESTART IDENTITY"));

            return;
        }

        $ordered = $this->orderChildrenFirst($tables, $foreignKeys);

        Schema::withoutForeignKeyConstraints(function () use ($ordered) {
            DB::transaction(function () use ($ordered) {
                foreach ($ordered as $table) {
                    DB::table($table)->delete();
                }
                if (collect(DB::select("select name from sqlite_master where name = 'sqlite_sequence'"))->isNotEmpty()) {
                    DB::table('sqlite_sequence')->whereIn('name', $ordered)->delete();
                }
            });
        });
    }

    /**
     * Orders tables so FK children are deleted before their parents (useful on
     * SQLite when running inside an already-open transaction where PRAGMA
     * foreign_keys cannot be toggled).
     *
     * @param  list<string>  $tables
     * @param  list<array{child: string, parent: string}>  $foreignKeys
     * @return list<string>
     */
    private function orderChildrenFirst(array $tables, array $foreignKeys): array
    {
        $tableSet = array_flip($tables);
        $childrenOf = array_fill_keys($tables, []);
        $remainingChildren = array_fill_keys($tables, 0);

        foreach ($foreignKeys as $fk) {
            $child = $fk['child'];
            $parent = $fk['parent'];
            if ($child === $parent || ! isset($tableSet[$child]) || ! isset($tableSet[$parent])) {
                continue;
            }
            if (! in_array($child, $childrenOf[$parent], true)) {
                $childrenOf[$parent][] = $child;
                $remainingChildren[$parent]++;
            }
        }

        $queue = [];
        foreach ($tables as $table) {
            if ($remainingChildren[$table] === 0) {
                $queue[] = $table;
            }
        }

        $parentsOf = array_fill_keys($tables, []);
        foreach ($childrenOf as $parent => $children) {
            foreach ($children as $child) {
                $parentsOf[$child][] = $parent;
            }
        }

        $ordered = [];
        while ($queue !== []) {
            $current = array_shift($queue);
            $ordered[] = $current;
            foreach ($parentsOf[$current] as $parent) {
                $remainingChildren[$parent]--;
                if ($remainingChildren[$parent] === 0) {
                    $queue[] = $parent;
                }
            }
        }

        // Append any cyclic tables at the end (handled by withoutForeignKeyConstraints outside tx).
        foreach ($tables as $table) {
            if (! in_array($table, $ordered, true)) {
                $ordered[] = $table;
            }
        }

        return $ordered;
    }

    /** @return list<array{disk: string, path: string, source: string}> */
    private function storageFiles(array $allTables): array
    {
        $files = [];
        $seen = [];

        $add = function (?string $disk, ?string $path, string $source) use (&$files, &$seen): void {
            $trimmedPath = trim((string) $path);
            if ($trimmedPath === '') {
                return;
            }
            $resolvedDisk = trim((string) $disk) ?: (string) config('filesystems.default');
            $key = $resolvedDisk.'|'.$trimmedPath;
            if (isset($seen[$key])) {
                return;
            }
            $seen[$key] = true;
            $files[] = [
                'disk' => $resolvedDisk,
                'path' => $trimmedPath,
                'source' => $source,
            ];
        };

        if (in_array('paper_intake_pages', $allTables, true)
            && Schema::hasColumns('paper_intake_pages', ['disk', 'path'])) {
            $hasThumb = Schema::hasColumn('paper_intake_pages', 'thumb_path');
            $hasPurged = Schema::hasColumn('paper_intake_pages', 'purged_at');

            $query = DB::table('paper_intake_pages')
                ->select(array_filter(['disk', 'path', $hasThumb ? 'thumb_path' : null]));
            if ($hasPurged) {
                $query->whereNull('purged_at');
            }

            foreach ($query->get() as $row) {
                $add($row->disk, $row->path, 'paper');
                if ($hasThumb && ! empty($row->thumb_path)) {
                    $add($row->disk, $row->thumb_path, 'paper');
                }
            }
        }

        if (in_array('laboratory_attachments', $allTables, true)
            && Schema::hasColumns('laboratory_attachments', ['disk', 'path'])) {
            $hasPurged = Schema::hasColumn('laboratory_attachments', 'purged_at');
            $query = DB::table('laboratory_attachments')
                ->whereNotNull('path')
                ->select('disk', 'path')
                ->distinct();
            if ($hasPurged) {
                $query->whereNull('purged_at');
            }

            foreach ($query->get() as $row) {
                $add($row->disk, $row->path, 'laboratory');
            }
        }

        return $files;
    }

    private function deleteFiles(array $files): void
    {
        $failed = 0;
        $firstError = null;
        foreach ($files as $file) {
            try {
                Storage::disk($file['disk'])->delete($file['path']);
            } catch (Throwable $e) {
                $failed++;
                $firstError ??= $e->getMessage();
            }
        }

        if ($files !== []) {
            $deleted = count($files) - $failed;
            $this->line("Deleted {$deleted} storage file(s)".($failed ? ", {$failed} could not be removed." : '.'));
            if ($firstError !== null) {
                $this->warn('First storage cleanup error: '.$firstError);
            }
        }
    }
}
