<?php

namespace Tests\Feature;

use App\Models\BarangayHealthCenter;
use App\Models\Household;
use App\Models\Patient;
use App\Models\RuralHealthUnit;
use App\Models\User;
use App\Services\AuditLogger;
use App\Services\Households;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class BhcHouseholdsTest extends TestCase
{
    use RefreshDatabase;

    private int $patientSequence = 0;

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function staff(?BarangayHealthCenter $facility = null, array $permissions = ['patients.register', 'families.view', 'families.manage']): User
    {
        $facility ??= BarangayHealthCenter::create(['name' => 'Test BHC '.uniqid()]);
        $user = User::create(['name' => 'Registrar', 'email' => uniqid().'@example.test', 'password' => 'password123', 'status' => 'active', 'role' => 'bhc', 'staff_role' => 'encoder', 'barangay_health_center_id' => $facility->id, 'permissions' => $permissions]);
        Sanctum::actingAs($user, ['akay:access']);

        return $user;
    }

    private function register(array $household = [], array $patient = [])
    {
        $household = $household ?: ['kind' => 'new', 'serial_mode' => 'auto'];
        if (($household['kind'] ?? '') === 'new' && ! array_key_exists('address', $household)) {
            $household['address'] = $this->address();
        }
        $this->patientSequence++;

        return $this->postJson('/api/patients', [...['first_name' => 'Adult'.$this->patientSequence, 'last_name' => 'Patient'.$this->patientSequence, 'sex' => 'Female', 'birthdate' => '1990-01-01'], ...$patient, 'household' => $household]);
    }

    private function address(): array
    {
        return ['streetAddress' => 'Main street', 'purokArea' => 'Zone 1', 'barangay' => 'Local', 'municipality' => 'Bulakan'];
    }

    public function test_automatic_allocation_is_persisted_scoped_and_annual(): void
    {
        Carbon::setTestNow('2026-12-31 16:01:00 UTC');
        $this->staff();
        $first = $this->register()->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-2027-0001');
        $id = $first->json('data.household_id');
        $this->register()->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-2027-0002');
        $this->getJson('/api/bhc/households/'.$id)->assertOk()->assertJsonPath('data.members.0.household_id', $id);
        $this->staff();
        $this->register()->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-2027-0001');
        $this->getJson('/api/bhc/households/'.$id)->assertNotFound();
        Carbon::setTestNow();
    }

    public function test_registration_without_husband_fields_saves_auto_fsn_and_existing_household(): void
    {
        Carbon::setTestNow('2026-11-10');
        $this->staff();
        $head = $this->register([], ['sex' => 'Female', 'civil_status' => 'Married'])
            ->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-2026-0001')->json('data');
        $household = $this->getJson('/api/bhc/households/'.$head['household_id'])->assertOk()->json('data');
        $this->getJson('/api/bhc/households/lookup?search=FSN-2026-0001')
            ->assertOk()->assertJsonPath('data.0.id', $household['id']);
        $this->register([
            'kind' => 'existing', 'household_id' => $household['id'],
            'version' => $household['version'], 'relationship' => 'Husband',
        ], ['first_name' => 'Synthetic member', 'civil_status' => 'Married'])
            ->assertCreated()->assertJsonPath('data.household_id', $household['id'])
            ->assertJsonPath('data.family_serial_number', 'FSN-2026-0001')
            ->assertJsonPath('data.relationship_to_household_head', 'Husband');
        $this->assertDatabaseCount('patients', 2);
        $this->assertDatabaseCount('households', 1);
    }

    public function test_failed_registration_household_attachment_rolls_back_patient_and_fsn(): void
    {
        Carbon::setTestNow('2026-11-10');
        $this->staff();
        // A minor passes patient validation but cannot become a new household head.
        $this->register([], ['birthdate' => '2010-01-01'])->assertUnprocessable();
        $this->assertDatabaseCount('patients', 0);
        $this->assertDatabaseCount('households', 0);
        $this->register()->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-2026-0001');
    }

    public function test_manual_override_normalizes_advances_counter_and_rejects_legacy_collision(): void
    {
        Carbon::setTestNow('2026-10-16');
        $user = $this->staff();
        $this->register(['kind' => 'new', 'serial_mode' => 'manual', 'serial_number' => ' fsn-2026-0050 '])->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-2026-0050');
        $this->register()->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-2026-0051');
        $this->register(['kind' => 'new', 'serial_mode' => 'manual', 'serial_number' => 'FSN-2026-0050'])->assertUnprocessable()->assertJsonValidationErrors('household.serial_number');
        Patient::create(['first_name' => 'Legacy', 'last_name' => 'Patient', 'sex' => 'Male', 'barangay_health_center_id' => $user->barangay_health_center_id, 'family_serial_number' => ' old-001 ']);
        $this->register(['kind' => 'new', 'serial_mode' => 'manual', 'serial_number' => 'OLD-001'])->assertUnprocessable();
        Carbon::setTestNow();
    }

    public function test_join_correction_and_stale_versions_preserve_membership_and_privacy(): void
    {
        $this->staff();
        $first = $this->register()->assertCreated();
        $id = $first->json('data.household_id');
        $second = $this->register(['kind' => 'existing', 'household_id' => $id, 'relationship' => 'Son'], ['birthdate' => '2010-01-01'])->assertCreated();
        $household = $this->getJson('/api/bhc/households/'.$id)->assertOk()->json('data');
        $this->patchJson('/api/bhc/households/'.$id, ['version' => $household['version'], 'serial_number' => ' corrected '])->assertOk()->assertJsonPath('data.serial_number', 'CORRECTED')->assertJsonCount(2, 'data.members')->assertJsonMissingPath('data.members.0.medical_background');
        $this->assertSame('CORRECTED', Patient::find($second->json('data.id'))->family_serial_number);
        $this->patchJson('/api/bhc/households/'.$id, ['version' => $household['version'], 'serial_number' => 'STALE'])->assertConflict();
        $this->getJson('/api/patients/'.$second->json('data.id'))->assertOk()->assertJsonPath('data.household.serial_number', 'CORRECTED')->assertJsonMissingPath('data.medical_background');
    }

    public function test_foreign_join_and_minor_head_roll_back_patient_and_counter(): void
    {
        $this->staff();
        $id = $this->register()->assertCreated()->json('data.household_id');
        $this->staff();
        $this->register(['kind' => 'existing', 'household_id' => $id, 'relationship' => 'Son'])->assertNotFound();
        $this->register([], ['birthdate' => '2020-01-01'])->assertUnprocessable();
        $this->assertDatabaseCount('patients', 1);
        $this->register()->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-'.now('Asia/Manila')->year.'-0001');
    }

    public function test_registration_lookup_is_allowed_but_directory_is_not_granted(): void
    {
        $this->staff(null, ['patients.register']);
        $this->register()->assertCreated();
        $this->getJson('/api/bhc/households/lookup')->assertOk();
        $this->getJson('/api/bhc/households')->assertForbidden();
        $this->postJson('/api/bhc/households', [])->assertForbidden();
    }

    public function test_family_editor_candidates_are_local_identity_only_and_support_creation(): void
    {
        $local = BarangayHealthCenter::create(['name' => 'Candidates local']);
        $foreign = BarangayHealthCenter::create(['name' => 'Candidates foreign']);
        $head = Patient::create(['first_name' => 'Candidate', 'last_name' => 'Head', 'sex' => 'Female', 'birthdate' => '1980-01-01', 'barangay_health_center_id' => $local->id, 'medical_background' => ['private' => true]]);
        Patient::create(['first_name' => 'Foreign', 'last_name' => 'Person', 'sex' => 'Male', 'barangay_health_center_id' => $foreign->id]);
        $this->staff($local, ['families.view', 'families.manage']);
        $head->update(['philhealth_number' => 'PRIVATE-INSURANCE', 'guardian_contact_number' => 'PRIVATE-CONTACT']);
        $this->getJson('/api/bhc/households/candidates')->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('data.0.id', $head->id)->assertJsonMissingPath('data.0.medical_background')->assertJsonMissingPath('data.0.philhealth_number')->assertJsonMissingPath('data.0.guardian_contact_number');
        $this->postJson('/api/bhc/households', ['head_patient_id' => $head->id, 'serial_mode' => 'auto', 'address' => $this->address()])->assertCreated()->assertJsonPath('data.head_patient_id', $head->id);
    }

    public function test_candidates_are_readable_with_patients_register(): void
    {
        $local = BarangayHealthCenter::create(['name' => 'Register candidates']);
        Patient::create(['first_name' => 'Maria', 'middle_name' => 'L', 'last_name' => 'Santos', 'sex' => 'Female', 'birthdate' => '1990-05-05', 'barangay_health_center_id' => $local->id]);
        $this->staff($local, ['patients.register']);
        $this->getJson('/api/bhc/households/candidates')->assertOk()->assertJsonCount(1, 'data');
    }

    public function test_candidates_match_partial_full_name_and_patient_id(): void
    {
        $local = BarangayHealthCenter::create(['name' => 'Search candidates']);
        $patient = Patient::create(['first_name' => 'Maria', 'middle_name' => 'Luna', 'last_name' => 'Santos', 'sex' => 'Female', 'birthdate' => '1990-05-05', 'barangay_health_center_id' => $local->id]);
        $this->staff($local, ['patients.register']);
        $this->getJson('/api/bhc/households/candidates?search=maria san')
            ->assertOk()
            ->assertJsonPath('data.0.id', $patient->id)
            ->assertJsonPath('data.0.birthdate', '1990-05-05');
        $this->getJson('/api/bhc/households/candidates?search='.$patient->id)
            ->assertOk()
            ->assertJsonPath('data.0.id', $patient->id);
    }

    public function test_bhc_can_register_patient_without_household_or_fsn(): void
    {
        $this->staff(null, ['patients.register']);
        $this->postJson('/api/patients', [
            'first_name' => 'Walk',
            'last_name' => 'In',
            'sex' => 'Female',
            'birthdate' => '1992-04-04',
        ])->assertCreated()
            ->assertJsonPath('data.household_id', null)
            ->assertJsonPath('data.family_serial_number', null)
            ->assertJsonPath('data.relationship_to_household_head', null);
    }

    public function test_patch_without_household_preserves_membership(): void
    {
        $this->staff();
        $created = $this->register()->assertCreated()->json('data');
        $this->patchJson('/api/patients/'.$created['id'], [
            'first_name' => 'Renamed',
            'last_name' => $created['last_name'],
            'sex' => $created['sex'],
        ])->assertOk()
            ->assertJsonPath('data.household_id', $created['household_id'])
            ->assertJsonPath('data.family_serial_number', $created['family_serial_number'])
            ->assertJsonPath('data.first_name', 'Renamed');
    }

    public function test_attach_existing_patient_to_household_does_not_create_patient(): void
    {
        $this->staff();
        $head = $this->register()->assertCreated()->json('data');
        $unlinked = $this->postJson('/api/patients', [
            'first_name' => 'Member',
            'last_name' => 'Only',
            'sex' => 'Male',
            'birthdate' => '1991-02-02',
        ])->assertCreated()->json('data');
        $before = Patient::count();
        $household = $this->getJson('/api/bhc/households/'.$head['household_id'])->json('data');
        $this->patchJson('/api/patients/'.$unlinked['id'], [
            'household' => [
                'kind' => 'existing',
                'household_id' => $household['id'],
                'relationship' => 'Son',
                'version' => $household['version'],
            ],
        ])->assertOk()
            ->assertJsonPath('data.household_id', $household['id'])
            ->assertJsonPath('data.relationship_to_household_head', 'Son');
        $this->assertSame($before, Patient::count());
    }

    public function test_head_departure_requires_review_and_empty_household_is_archived(): void
    {
        $this->staff();
        $head = $this->register()->assertCreated()->json('data');
        $member = $this->register(['kind' => 'existing', 'household_id' => $head['household_id'], 'relationship' => 'Wife'])->assertCreated()->json('data');
        $this->patchJson('/api/patients/'.$head['id'], ['household' => ['kind' => 'new', 'serial_mode' => 'auto', 'address' => $this->address()]])->assertUnprocessable()->assertJsonValidationErrors('head_replacement');
        $source = $this->getJson('/api/bhc/households/'.$head['household_id'])->json('data');
        $this->patchJson('/api/patients/'.$head['id'], ['household' => ['kind' => 'new', 'serial_mode' => 'auto', 'address' => $this->address()], 'head_replacement' => ['household_id' => $source['id'], 'head_patient_id' => $member['id'], 'relationships' => [], 'version' => $source['version']]])->assertOk();
        $this->getJson('/api/bhc/households/'.$source['id'])->assertJsonPath('data.head_patient_id', $member['id'])->assertJsonPath('data.members.0.relationship_to_household_head', 'Household head');
        $this->patchJson('/api/patients/'.$member['id'], ['household' => ['kind' => 'new', 'serial_mode' => 'auto', 'address' => $this->address()]])->assertOk();
        $this->assertNotNull(Household::find($source['id'])->archived_at);
        $this->register(['kind' => 'new', 'serial_mode' => 'manual', 'serial_number' => $source['serial_number']])->assertUnprocessable();
    }

    public function test_auto_skips_legacy_values_and_handles_more_than_four_digits(): void
    {
        Carbon::setTestNow('2026-10-16');
        $user = $this->staff();
        Patient::create(['first_name' => 'Old', 'last_name' => 'Patient', 'sex' => 'Male', 'barangay_health_center_id' => $user->barangay_health_center_id, 'family_serial_number' => ' fsn-2026-0001 ']);
        $this->register()->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-2026-0002');
        $this->register(['kind' => 'new', 'serial_mode' => 'manual', 'serial_number' => 'FSN-2026-9999'])->assertCreated();
        $this->register()->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-2026-10000');
    }

    public function test_rhu_cannot_use_bhc_household_namespace_and_client_facility_does_not_choose_it(): void
    {
        $user = $this->staff();
        $foreign = BarangayHealthCenter::create(['name' => 'Spoofed BHC']);
        $created = $this->register([], ['barangay_health_center_id' => $foreign->id])->assertCreated();
        $created->assertJsonPath('data.barangay_health_center_id', $user->barangay_health_center_id);
        $id = $created->json('data.household_id');
        $rhu = RuralHealthUnit::create(['name' => 'RHU']);
        $rhuUser = User::create(['name' => 'RHU registrar', 'email' => 'rhu@example.test', 'password' => 'password123', 'status' => 'active', 'role' => 'rhu', 'staff_role' => 'nurse', 'rural_health_unit_id' => $rhu->id, 'permissions' => ['patients.register', 'families.view', 'families.manage']]);
        Sanctum::actingAs($rhuUser, ['akay:access']);
        $this->getJson('/api/bhc/households/lookup')->assertForbidden();
        $this->getJson('/api/bhc/households/'.$id)->assertForbidden();
        $this->register(['kind' => 'existing', 'household_id' => $id, 'relationship' => 'Son'])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('household');
        $this->assertDatabaseCount('patients', 1);
        $this->postJson('/api/patients', [
            'first_name' => 'Walk',
            'last_name' => 'In',
            'sex' => 'Female',
            'birthdate' => '1992-04-04',
        ])->assertCreated()
            ->assertJsonPath('data.rural_health_unit_id', $rhu->id)
            ->assertJsonPath('data.barangay_health_center_id', null)
            ->assertJsonPath('data.household_id', null);
        $this->getJson('/api/rhu/households')->assertNotFound();
        $this->getJson('/api/bhc/households')->assertForbidden();
    }

    public function test_fsn_only_edit_preserves_relationships_and_address_changes_sync_all_members(): void
    {
        $this->staff();
        $head = $this->register()->assertCreated()->json('data');
        $member = $this->register(['kind' => 'existing', 'household_id' => $head['household_id'], 'relationship' => 'Wife'])->assertCreated()->json('data');
        $household = $this->getJson('/api/bhc/households/'.$head['household_id'])->json('data');
        $this->patchJson('/api/bhc/households/'.$household['id'], ['version' => $household['version'], 'serial_number' => 'EDITED', 'head_patient_id' => $head['id'], 'relationships' => [], 'address' => [...$this->address(), 'streetAddress' => 'River Road']])->assertOk()->assertJsonPath('data.members.1.relationship_to_household_head', 'Wife');
        $this->assertSame('River Road', Patient::find($member['id'])->street_address);
        $this->getJson('/api/bhc/households?search=river')->assertOk()->assertJsonCount(1, 'data');
        $this->getJson('/api/bhc/households/candidates')->assertOk()->assertJsonPath('data.0.household.members_count', 2);
    }

    public function test_household_requires_complete_nonblank_address(): void
    {
        $this->staff();
        $this->register(['kind' => 'new', 'serial_mode' => 'auto', 'address' => []])->assertUnprocessable()->assertJsonValidationErrors('household.address.streetAddress');
        $this->assertDatabaseCount('patients', 0);
    }

    public function test_purok_is_optional_for_a_household_address(): void
    {
        $this->staff();
        $created = $this->register(['kind' => 'new', 'serial_mode' => 'auto', 'address' => [...$this->address(), 'purokArea' => '']])->assertCreated();
        $household = $this->getJson('/api/bhc/households/'.$created->json('data.household_id'))->assertOk()->json('data');
        $this->assertNull($household['address']['purokArea']);
        $this->patchJson('/api/bhc/households/'.$household['id'], ['version' => $household['version'], 'address' => [...$this->address(), 'purokArea' => 'Zone 4']])->assertOk()->assertJsonPath('data.address.purokArea', 'Zone 4');
        $this->patchJson('/api/bhc/households/'.$household['id'], ['version' => $household['version'] + 1, 'address' => [...$this->address(), 'purokArea' => '']])->assertOk()->assertJsonPath('data.address.purokArea', null);
        $this->assertNull(Patient::find($created->json('data.id'))->purok_area);
    }

    public function test_directory_filters_by_purok_and_barangay_within_the_facility_and_lists_options(): void
    {
        $this->staff();
        $this->register(['kind' => 'new', 'serial_mode' => 'auto', 'address' => [...$this->address(), 'purokArea' => 'Zone 2']])->assertCreated();
        $this->register(['kind' => 'new', 'serial_mode' => 'auto', 'address' => [...$this->address(), 'purokArea' => '', 'barangay' => 'Other']])->assertCreated();
        $this->register()->assertCreated();
        $this->getJson('/api/bhc/households?purok=Zone 2')->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('meta.total', 1);
        $this->getJson('/api/bhc/households?without_purok=1')->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('data.0.address.barangay', 'Other');
        $this->getJson('/api/bhc/households?barangay=Other&purok=Zone 1')->assertOk()->assertJsonCount(0, 'data');
        $this->getJson('/api/bhc/households?purok=Zone 1&search=zzz')->assertOk()->assertJsonCount(0, 'data')
            ->assertJsonPath('meta.filters.puroks', ['Zone 1', 'Zone 2'])->assertJsonPath('meta.filters.barangays', ['Local', 'Other'])->assertJsonPath('meta.filters.has_without_purok', true);
        $this->staff();
        $this->getJson('/api/bhc/households')->assertOk()->assertJsonPath('meta.filters.puroks', [])->assertJsonPath('meta.filters.has_without_purok', false);
    }

    public function test_directory_sorts_by_fsn_household_members_and_address(): void
    {
        $this->staff();
        $zed = $this->register(['kind' => 'new', 'serial_mode' => 'auto', 'address' => [...$this->address(), 'barangay' => 'Beta']], ['last_name' => 'Zed'])->assertCreated()->json('data');
        $this->register(['kind' => 'existing', 'household_id' => $zed['household_id'], 'relationship' => 'Wife'])->assertCreated();
        $abel = $this->register(['kind' => 'new', 'serial_mode' => 'auto', 'address' => [...$this->address(), 'barangay' => 'Alpha']], ['last_name' => 'Abel'])->assertCreated()->json('data');
        $names = fn (string $query) => collect($this->getJson('/api/bhc/households?'.$query)->assertOk()->json('data'))->pluck('id')->all();
        $this->assertSame([$zed['household_id'], $abel['household_id']], $names('sort=fsn&direction=asc'));
        $this->assertSame([$abel['household_id'], $zed['household_id']], $names('sort=fsn&direction=desc'));
        $this->assertSame([$abel['household_id'], $zed['household_id']], $names('sort=household&direction=asc'));
        $this->assertSame([$zed['household_id'], $abel['household_id']], $names('sort=members&direction=desc'));
        $this->assertSame([$abel['household_id'], $zed['household_id']], $names('sort=address&direction=asc'));
        $this->assertSame([$abel['household_id'], $zed['household_id']], $names(''), 'newest first by default');
        $this->getJson('/api/bhc/households?sort=nonsense')->assertUnprocessable()->assertJsonValidationErrors('sort');
    }

    public function test_identity_dates_are_calendar_dates_in_manila(): void
    {
        config(['app.timezone' => 'Asia/Manila']);
        date_default_timezone_set('Asia/Manila');
        $this->staff();
        $patient = $this->register([], ['birthdate' => '1990-01-02'])->assertCreated()->json('data');
        $this->getJson('/api/bhc/households/'.$patient['household_id'])->assertOk()->assertJsonPath('data.members.0.birthdate', '1990-01-02');
        $this->getJson('/api/bhc/households/candidates')->assertOk()->assertJsonPath('data.0.birthdate', '1990-01-02');
    }

    public function test_late_audit_failure_rolls_back_patient_household_and_counter(): void
    {
        $this->staff();
        $this->mock(AuditLogger::class)->shouldReceive('log')->once()->andThrow(new \RuntimeException('Audit unavailable'));
        $this->register()->assertInternalServerError();
        $this->assertDatabaseCount('patients', 0);
        $this->assertDatabaseCount('households', 0);
        $this->assertDatabaseCount('household_fsn_counters', 0);
        app()->forgetInstance(AuditLogger::class);
        $this->register()->assertCreated()->assertJsonPath('data.family_serial_number', 'FSN-'.now('Asia/Manila')->year.'-0001');
    }

    public function test_stale_patient_instance_is_refreshed_under_household_lock(): void
    {
        $user = $this->staff();
        $patient = Patient::create(['first_name' => 'Existing', 'last_name' => 'Adult', 'sex' => 'Female', 'birthdate' => '1980-01-01', 'barangay_health_center_id' => $user->barangay_health_center_id]);
        $stale = Patient::find($patient->id);
        $first = $this->postJson('/api/bhc/households', ['head_patient_id' => $patient->id, 'serial_mode' => 'auto', 'address' => $this->address()])->assertCreated()->json('data');
        $request = Request::create('/api/bhc/households', 'POST');
        $request->setUserResolver(fn () => $user);
        DB::transaction(fn () => app(Households::class)->attach($request, $stale, ['kind' => 'new', 'serial_mode' => 'auto', 'address' => $this->address()]));
        $this->assertNotNull(Household::find($first['id'])->archived_at);
        $this->assertNull(Household::find($first['id'])->head_patient_id);
    }

    public function test_legacy_api_cannot_create_or_rename_a_patient_into_an_existing_canonical_fsn(): void
    {
        $user = $this->staff();
        $household = $this->register()->assertCreated()->json('data');
        $input = ['first_name' => 'Legacy', 'last_name' => 'Patient', 'sex' => 'Male', 'family_serial_number' => strtolower($household['family_serial_number'])];
        $this->postJson('/api/patients', $input)->assertUnprocessable()->assertJsonValidationErrors('family_serial_number');
        $legacy = Patient::create(['first_name' => 'Legacy', 'last_name' => 'Patient', 'sex' => 'Male', 'barangay_health_center_id' => $user->barangay_health_center_id, 'family_serial_number' => 'OLD']);
        $this->patchJson('/api/patients/'.$legacy->id, ['family_serial_number' => $input['family_serial_number']])->assertUnprocessable();
        $this->assertSame('OLD', $legacy->fresh()->family_serial_number);
        $this->staff();
        $this->postJson('/api/patients', $input)->assertCreated();
    }

    public function test_head_birthdate_correction_cannot_leave_a_minor_as_household_head(): void
    {
        $this->staff();
        $head = $this->register()->assertCreated()->json('data');
        $this->patchJson('/api/patients/'.$head['id'], ['birthdate' => '2020-01-01'])->assertUnprocessable()->assertJsonValidationErrors('birthdate');
        $this->assertSame('1990-01-01', Patient::find($head['id'])->birthdate->toDateString());
    }
}
