<?php

namespace Tests\Feature;

use App\Models\BarangayHealthCenter;
use App\Models\PaperIntake;
use App\Models\PaperIntakePage;
use App\Models\Patient;
use App\Models\RhuVisitQueueEntry;
use App\Models\RuralHealthUnit;
use App\Models\User;
use App\Services\StaffRoles;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Tests\TestCase;

class ClearMockDataCommandTest extends TestCase
{
    use RefreshDatabase;

    public function test_clears_paper_intakes_pages_and_storage_files_while_keeping_users_and_facilities(): void
    {
        Storage::fake('s3');

        $rhu = RuralHealthUnit::create(['name' => 'Keep RHU', 'status' => 'active']);
        $bhc = BarangayHealthCenter::create([
            'name' => 'Keep BHC',
            'status' => 'active',
            'rural_health_unit_id' => $rhu->id,
        ]);
        $user = User::create([
            'name' => 'Keep Midwife',
            'email' => 'keep@example.test',
            'password' => 'password123',
            'role' => 'bhc',
            'staff_role' => 'midwife',
            'status' => 'active',
            'barangay_health_center_id' => $bhc->id,
            'permissions' => StaffRoles::defaults('midwife'),
        ]);
        $patient = Patient::create([
            'first_name' => 'Mock',
            'last_name' => 'Patient',
            'sex' => 'Female',
            'status' => 'active',
            'barangay_health_center_id' => $bhc->id,
            'rural_health_unit_id' => $rhu->id,
            'created_by' => $user->id,
        ]);
        RhuVisitQueueEntry::create([
            'rural_health_unit_id' => $rhu->id,
            'patient_id' => $patient->id,
            'source' => RhuVisitQueueEntry::SOURCE_WALK_IN,
            'status' => RhuVisitQueueEntry::STATUS_WAITING,
            'checked_in_at' => now(),
            'checked_in_by' => $user->id,
            'check_in_key' => 'mock-'.Str::uuid(),
        ]);

        $intake = PaperIntake::create([
            'id' => (string) Str::uuid(),
            'patient_id' => $patient->id,
            'barangay_health_center_id' => $bhc->id,
            'consultation_uuid' => (string) Str::uuid(),
            'visit_date' => now()->toDateString(),
            'status' => PaperIntake::STATUS_CAPTURED,
            'captured_by' => $user->id,
            'captured_at' => now(),
            'version' => 1,
        ]);

        $photoPath = "paper-intakes/bhc_{$bhc->id}/{$intake->id}/page1.jpg";
        $thumbPath = "paper-intakes/bhc_{$bhc->id}/{$intake->id}/page1_thumb.jpg";
        Storage::disk('s3')->put($photoPath, 'photo-bytes');
        Storage::disk('s3')->put($thumbPath, 'thumb-bytes');

        PaperIntakePage::create([
            'id' => (string) Str::uuid(),
            'paper_intake_id' => $intake->id,
            'page_order' => 1,
            'label' => 'ITR Front',
            'rotation' => 0,
            'disk' => 's3',
            'path' => $photoPath,
            'thumb_path' => $thumbPath,
            'original_name' => 'itr-front.jpg',
            'mime_type' => 'image/jpeg',
            'size' => 11,
            'uploaded_by' => $user->id,
            'uploaded_at' => now(),
        ]);

        // Dry run keeps everything intact.
        $this->artisan('akay:clear-mock-data', ['--dry-run' => true])
            ->assertExitCode(0);
        $this->assertDatabaseCount('paper_intakes', 1);
        $this->assertDatabaseCount('paper_intake_pages', 1);
        Storage::disk('s3')->assertExists($photoPath);
        Storage::disk('s3')->assertExists($thumbPath);

        // Actual run wipes mock tables + both full photo & thumbnail, preserving users & facilities.
        $exit = \Illuminate\Support\Facades\Artisan::call('akay:clear-mock-data', ['--force' => true]);
        $this->assertSame(0, $exit, \Illuminate\Support\Facades\Artisan::output());

        $this->assertDatabaseCount('patients', 0);
        $this->assertDatabaseCount('rhu_visit_queue_entries', 0);
        $this->assertDatabaseCount('paper_intakes', 0);
        $this->assertDatabaseCount('paper_intake_pages', 0);
        Storage::disk('s3')->assertMissing($photoPath);
        Storage::disk('s3')->assertMissing($thumbPath);

        $this->assertDatabaseHas('users', ['id' => $user->id]);
        $this->assertDatabaseHas('barangay_health_centers', ['id' => $bhc->id]);
        $this->assertDatabaseHas('rural_health_units', ['id' => $rhu->id]);
    }
}
