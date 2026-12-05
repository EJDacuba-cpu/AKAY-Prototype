<?php

namespace Tests\Feature;

use App\Models\BarangayHealthCenter;
use App\Models\HealthRecord;
use App\Models\PaperIntake;
use App\Models\PaperIntakePage;
use App\Models\Patient;
use App\Models\RhuVisitQueueEntry;
use App\Models\RuralHealthUnit;
use App\Models\User;
use App\Services\StaffRoles;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class PaperIntakeWorkflowTest extends TestCase
{
    use RefreshDatabase;

    private RuralHealthUnit $rhu;

    private BarangayHealthCenter $bhc;

    private BarangayHealthCenter $otherBhc;

    private User $midwife;

    private User $bhcEncoder;

    private User $otherBhcMidwife;

    private User $rhuEncoder;

    private User $rhuDoctor;

    private Patient $bhcPatient;

    protected function setUp(): void
    {
        parent::setUp();

        Storage::fake('s3');
        Config::set('paper_intakes.disk', 's3');

        $this->rhu = RuralHealthUnit::create(['name' => 'Central RHU', 'status' => 'active']);
        $this->bhc = BarangayHealthCenter::create([
            'name' => 'Barangay One BHC',
            'status' => 'active',
            'rural_health_unit_id' => $this->rhu->id,
        ]);
        $this->otherBhc = BarangayHealthCenter::create([
            'name' => 'Barangay Two BHC',
            'status' => 'active',
            'rural_health_unit_id' => $this->rhu->id,
        ]);

        $this->midwife = User::create([
            'name' => 'Midwife Ana',
            'email' => 'midwife@example.test',
            'password' => 'password123',
            'role' => 'bhc',
            'staff_role' => 'midwife',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
            'permissions' => StaffRoles::defaults('midwife'),
        ]);

        $this->bhcEncoder = User::create([
            'name' => 'Encoder Ben',
            'email' => 'encoder@example.test',
            'password' => 'password123',
            'role' => 'bhc',
            'staff_role' => 'encoder',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
            'permissions' => StaffRoles::defaults('encoder'),
        ]);

        $this->otherBhcMidwife = User::create([
            'name' => 'Other Midwife',
            'email' => 'other@example.test',
            'password' => 'password123',
            'role' => 'bhc',
            'staff_role' => 'midwife',
            'status' => 'active',
            'barangay_health_center_id' => $this->otherBhc->id,
            'permissions' => StaffRoles::defaults('midwife'),
        ]);

        $this->rhuEncoder = User::create([
            'name' => 'RHU Nurse Carla',
            'email' => 'rhu-encoder@example.test',
            'password' => 'password123',
            'role' => 'rhu',
            'staff_role' => 'nurse',
            'status' => 'active',
            'rural_health_unit_id' => $this->rhu->id,
            'permissions' => [...StaffRoles::defaults('nurse'), 'consultations.encode'],
        ]);

        $this->rhuDoctor = User::create([
            'name' => 'Dr. Mateo',
            'email' => 'rhu-doctor@example.test',
            'password' => 'password123',
            'role' => 'rhu',
            'staff_role' => 'doctor',
            'status' => 'active',
            'rural_health_unit_id' => $this->rhu->id,
            'permissions' => [...StaffRoles::defaults('doctor'), 'consultations.encode', 'consultations.finalize'],
        ]);

        $this->bhcPatient = Patient::create([
            'first_name' => 'Maria',
            'last_name' => 'Santos',
            'sex' => 'Female',
            'birthdate' => '1994-05-12',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
            'rural_health_unit_id' => $this->rhu->id,
            'created_by' => $this->midwife->id,
        ]);
    }

    private function fakePhoto(string $name = 'itr-page.png'): UploadedFile
    {
        $png = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', true);

        return UploadedFile::fake()->createWithContent($name, $png);
    }

    public function test_bhc_full_lifecycle_capture_discard_safe_finalize_and_immutable_source(): void
    {
        $visitDate = now()->subDays(4)->toDateString();

        // 1. Midwife captures paper form with 2 pages.
        Sanctum::actingAs($this->midwife, ['akay:access']);
        $createRes = $this->postJson('/api/paper-intakes', [
            'patient_id' => $this->bhcPatient->id,
            'visit_date' => $visitDate,
            'has_paper_dispensing' => true,
            'capture_note' => 'Front and back ITR',
        ])->assertCreated();

        $intakeId = $createRes->json('data.id');
        $consultationUuid = $createRes->json('data.consultation_uuid');

        $page1Res = $this->post('/api/paper-intakes/'.$intakeId.'/pages', [
            'photo' => $this->fakePhoto('itr-front.png'),
            'thumb' => $this->fakePhoto('itr-front-thumb.png'),
            'label' => 'ITR Front',
            'rotation' => 0,
        ])->assertCreated();

        $page2Res = $this->post('/api/paper-intakes/'.$intakeId.'/pages', [
            'photo' => $this->fakePhoto('itr-back.png'),
            'label' => 'ITR Back',
            'rotation' => 90,
        ])->assertCreated();

        $page1Id = $page1Res->json('data.id');
        $page2Id = $page2Res->json('data.id');

        // Reorder and rotate pages.
        $this->patchJson('/api/paper-intakes/'.$intakeId.'/pages', [
            'pages' => [
                ['id' => $page2Id, 'page_order' => 1, 'label' => 'ITR Back', 'rotation' => 0],
                ['id' => $page1Id, 'page_order' => 2, 'label' => 'ITR Front', 'rotation' => 90],
            ],
        ])->assertOk()->assertJsonPath('data.pages.0.id', $page2Id);

        // Other BHC cannot see or stream pages.
        Sanctum::actingAs($this->otherBhcMidwife, ['akay:access']);
        $this->getJson('/api/paper-intakes/'.$intakeId)->assertForbidden();
        $this->get('/api/paper-intakes/'.$intakeId.'/pages/'.$page1Id)->assertForbidden();

        // 2. Facility Encoder (consultations.encode only) picks up and starts encoding.
        Sanctum::actingAs($this->bhcEncoder, ['akay:access']);
        $this->get('/api/paper-intakes/'.$intakeId.'/pages/'.$page1Id.'?variant=thumb')->assertOk();

        $startRes = $this->postJson('/api/paper-intakes/'.$intakeId.'/start-encoding')
            ->assertOk()
            ->assertJsonPath('data.intake.status', PaperIntake::STATUS_ENCODING);

        $draftId = $startRes->json('data.draft_public_id');
        $draftVersion = $startRes->json('data.draft_version');

        // Discarding the draft MUST return the paper intake to captured without losing pages.
        $this->deleteJson('/api/health-record-drafts/'.$draftId, ['version' => $draftVersion])
            ->assertNoContent();

        $this->assertDatabaseHas('paper_intakes', [
            'id' => $intakeId,
            'status' => PaperIntake::STATUS_CAPTURED,
            'health_record_draft_id' => null,
        ]);
        $this->assertSame(2, PaperIntakePage::where('paper_intake_id', $intakeId)->whereNull('removed_at')->count());

        // 3. Re-start encoding by Midwife and finalize: date_recorded should match visit_date.
        Sanctum::actingAs($this->midwife, ['akay:access']);
        $restarted = $this->postJson('/api/paper-intakes/'.$intakeId.'/start-encoding')->assertOk();
        $newDraftId = $restarted->json('data.draft_public_id');
        $newVersion = $restarted->json('data.draft_version');
        $freshConsultationUuid = $restarted->json('data.intake.consultation_uuid');
        $this->assertNotSame($consultationUuid, $freshConsultationUuid);

        $recordRes = $this->withHeaders([
            'Idempotency-Key' => (string) Str::uuid(),
            'X-Draft-Version' => (string) $newVersion,
        ])->postJson('/api/health-records', [
            'patient_id' => $this->bhcPatient->id,
            'draft_public_id' => $newDraftId,
            'consultation_uuid' => $freshConsultationUuid,
            'consultation_workflow' => HealthRecord::WORKFLOW_BHC_GENERAL_V2,
            'chief_complaint' => 'Fever and cough for 2 days',
            'category' => 'General Consultation',
            'treatment_notes' => 'Advised hydration and rest.',
        ])->assertCreated();

        $recordId = $recordRes->json('data.id');
        $record = HealthRecord::findOrFail($recordId);
        $this->assertSame($visitDate, $record->date_recorded->toDateString());

        $this->assertDatabaseHas('paper_intakes', [
            'id' => $intakeId,
            'status' => PaperIntake::STATUS_ENCODED,
            'health_record_id' => $recordId,
        ]);

        // Record details includes immutable Source Document.
        $this->getJson('/api/health-records/'.$recordId)
            ->assertOk()
            ->assertJsonPath('data.paper_intake.id', $intakeId)
            ->assertJsonPath('data.paper_intake.page_count', 2);

        // Mutating pages after finalization is refused (409).
        $this->deleteJson('/api/paper-intakes/'.$intakeId.'/pages/'.$page1Id)->assertStatus(409);

        // Encoder without clinical.history cannot view finalized source document.
        Sanctum::actingAs($this->bhcEncoder, ['akay:access']);
        $this->getJson('/api/paper-intakes/'.$intakeId)->assertForbidden();
    }

    public function test_rhu_queue_capture_does_not_block_future_checkin_and_completes_on_finalize(): void
    {
        $visit = RhuVisitQueueEntry::create([
            'rural_health_unit_id' => $this->rhu->id,
            'patient_id' => $this->bhcPatient->id,
            'source' => RhuVisitQueueEntry::SOURCE_WALK_IN,
            'status' => RhuVisitQueueEntry::STATUS_WAITING,
            'checked_in_at' => now(),
            'checked_in_by' => $this->rhuEncoder->id,
            'check_in_key' => 'walkin-'.Str::uuid(),
        ]);

        // 1. RHU Nurse captures paper ITR from the waiting queue entry.
        Sanctum::actingAs($this->rhuEncoder, ['akay:access']);
        $captureRes = $this->postJson('/api/paper-intakes', [
            'patient_id' => $this->bhcPatient->id,
            'rhu_visit_id' => $visit->id,
            'visit_date' => now()->subDay()->toDateString(),
        ])->assertCreated();

        $intakeId = $captureRes->json('data.id');
        $this->post('/api/paper-intakes/'.$intakeId.'/pages', [
            'photo' => $this->fakePhoto('rhu-itr.png'),
            'label' => 'ITR Front',
        ])->assertCreated();

        // Queue entry left the active queue (closed_at set, status awaiting_encoding).
        $visit->refresh();
        $this->assertSame(RhuVisitQueueEntry::STATUS_AWAITING_ENCODING, $visit->status);
        $this->assertSame(RhuVisitQueueEntry::CLOSE_REASON_CAPTURED_FOR_ENCODING, $visit->close_reason);
        $this->assertNotNull($visit->closed_at);

        // Patient can check in again on a new walk-in visit without duplicate-active error!
        $this->postJson('/api/rhu-visits', [
            'patient_id' => $this->bhcPatient->id,
            'check_in_key' => 'return-visit-'.Str::uuid(),
        ])->assertCreated();

        // 2. RHU Encoder starts encoding and submits for Doctor (Option A).
        $startRes = $this->postJson('/api/paper-intakes/'.$intakeId.'/start-encoding')->assertOk();
        $draftId = $startRes->json('data.draft_public_id');
        $draftVersion = $startRes->json('data.draft_version');

        // Save chief complaint then submit for review.
        $updateRes = $this->putJson('/api/health-record-drafts/'.$draftId, [
            'patient_id' => $this->bhcPatient->id,
            'rhu_visit_id' => $visit->id,
            'consultation_uuid' => $visit->consultation_uuid,
            'classification' => 'General Consultation',
            'version' => $draftVersion,
            'payload' => [
                'consultationUuid' => $visit->consultation_uuid,
                'consultationWorkflow' => HealthRecord::WORKFLOW_RHU_ITR_V1,
                'paperIntakeId' => $intakeId,
                'chiefComplaint' => 'Headache and dizziness',
                'dateOfVisit' => now()->subDay()->toDateString(),
            ],
        ])->assertOk();

        $this->postJson('/api/health-record-drafts/'.$draftId.'/transition', [
            'action' => 'submit',
            'version' => $updateRes->json('data.version'),
        ])->assertOk()->assertJsonPath('data.review_state', 'review');

        // Summary reflects For Review count for RHU Doctor.
        Sanctum::actingAs($this->rhuDoctor, ['akay:access']);
        $this->getJson('/api/paper-intakes/summary')
            ->assertOk()
            ->assertJsonPath('data.for_review', 1);
    }

    public function test_flag_recapture_void_overdue_amber_and_safe_prune(): void
    {
        Sanctum::actingAs($this->midwife, ['akay:access']);
        $intake = PaperIntake::create([
            'id' => (string) Str::uuid(),
            'patient_id' => $this->bhcPatient->id,
            'barangay_health_center_id' => $this->bhc->id,
            'consultation_uuid' => (string) Str::uuid(),
            'visit_date' => now()->subDays(4)->toDateString(),
            'status' => PaperIntake::STATUS_CAPTURED,
            'captured_by' => $this->midwife->id,
            'captured_at' => now()->subDays(4),
            'version' => 1,
        ]);

        $pageRes = $this->post('/api/paper-intakes/'.$intake->id.'/pages', [
            'photo' => $this->fakePhoto('blurry.png'),
        ])->assertCreated();
        $pageId = $pageRes->json('data.id');
        $storedPath = PaperIntakePage::findOrFail($pageId)->path;

        // 4 days pending triggers 3-day amber overdue highlight.
        $this->getJson('/api/paper-intakes/summary?from='.now()->subDays(10)->toDateString().'&to='.now()->toDateString())
            ->assertOk()
            ->assertJsonPath('data.overdue_amber', 1)
            ->assertJsonPath('data.unencoded_in_period', 1);

        // Encoder flags unreadable page; start-encoding is blocked until resolved.
        Sanctum::actingAs($this->bhcEncoder, ['akay:access']);
        $this->postJson('/api/paper-intakes/'.$intake->id.'/flag-recapture', [
            'reason' => 'BP numbers are blurry on page 1',
        ])->assertOk()->assertJsonPath('data.status', PaperIntake::STATUS_NEEDS_RECAPTURE);

        $this->postJson('/api/paper-intakes/'.$intake->id.'/start-encoding')->assertStatus(409);

        // Midwife resolves recapture, then voids with reason.
        Sanctum::actingAs($this->midwife, ['akay:access']);
        $this->postJson('/api/paper-intakes/'.$intake->id.'/resolve-recapture')
            ->assertOk()
            ->assertJsonPath('data.status', PaperIntake::STATUS_CAPTURED);

        // Prune must NEVER purge active captured pages!
        Artisan::call('paper-intakes:prune');
        Storage::disk('s3')->assertExists($storedPath);

        // Voiding and aging past retention purges the storage object safely.
        $this->postJson('/api/paper-intakes/'.$intake->id.'/void', [
            'reason' => 'Duplicate capture',
        ])->assertOk()->assertJsonPath('data.status', PaperIntake::STATUS_VOIDED);

        $intake->update(['voided_at' => now()->subDays(31)]);
        Artisan::call('paper-intakes:prune');
        Storage::disk('s3')->assertMissing($storedPath);
    }
}
