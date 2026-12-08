<?php

namespace Tests\Feature;

use App\Models\BarangayHealthCenter;
use App\Models\Patient;
use App\Models\RuralHealthUnit;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class BhcPatientDuplicateCheckTest extends TestCase
{
    use RefreshDatabase;

    private RuralHealthUnit $rhu;

    private BarangayHealthCenter $bhc;

    private BarangayHealthCenter $otherBhc;

    private User $registrar;

    protected function setUp(): void
    {
        parent::setUp();
        $this->rhu = RuralHealthUnit::create(['name' => 'Duplicate Check RHU', 'status' => 'active']);
        $this->bhc = BarangayHealthCenter::create([
            'name' => 'Duplicate Check BHC',
            'status' => 'active',
            'rural_health_unit_id' => $this->rhu->id,
        ]);
        $this->otherBhc = BarangayHealthCenter::create([
            'name' => 'Other BHC',
            'status' => 'active',
            'rural_health_unit_id' => $this->rhu->id,
        ]);
        $this->registrar = User::create([
            'name' => 'BHC Registrar',
            'email' => 'bhc-duplicate-registrar@example.test',
            'password' => 'password123',
            'status' => 'active',
            'role' => 'bhc',
            'staff_role' => 'encoder',
            'barangay_health_center_id' => $this->bhc->id,
            'permissions' => ['patients.register'],
        ]);
        Sanctum::actingAs($this->registrar, ['akay:access']);
    }

    private function registration(array $overrides = []): array
    {
        return [
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            ...$overrides,
        ];
    }

    private function register(array $overrides = [])
    {
        return $this->postJson('/api/patients', $this->registration($overrides));
    }

    public function test_same_name_and_birthdate_warns_with_identity_only_matches(): void
    {
        $existing = Patient::create([
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'medical_background' => ['allergies' => 'Private clinical note'],
            'barangay_health_center_id' => $this->bhc->id,
        ]);

        $this->register(['first_name' => '  ana ', 'last_name' => 'CRUZ'])
            ->assertConflict()
            ->assertJsonPath('code', 'POSSIBLE_DUPLICATE_PATIENT')
            ->assertJsonPath('message', 'A patient with the same name, birthdate, and sex is already registered at this BHC.')
            ->assertJsonCount(1, 'matches')
            ->assertJsonPath('matches.0.id', $existing->id)
            ->assertJsonPath('matches.0.full_name', 'Ana Cruz')
            ->assertJsonPath('matches.0.birthdate', '1990-01-01')
            ->assertJsonPath('matches.0.sex', 'Female')
            ->assertJsonMissingPath('matches.0.medical_background');

        $this->assertSame(1, Patient::count());
    }

    public function test_confirmed_duplicate_registers_new_bhc_patient(): void
    {
        Patient::create([
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
        ]);

        $this->register(['confirm_possible_duplicate' => true])
            ->assertCreated()
            ->assertJsonPath('data.barangay_health_center_id', $this->bhc->id);

        $this->assertSame(2, Patient::count());
    }

    public function test_no_warning_for_a_different_birthdate(): void
    {
        Patient::create([
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
        ]);

        $this->register(['birthdate' => '1991-02-02'])->assertCreated();
        $this->assertSame(2, Patient::count());
    }

    public function test_missing_birthdate_skips_the_duplicate_lookup(): void
    {
        Patient::create([
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => null,
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
        ]);

        $this->postJson('/api/patients', [
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'sex' => 'Female',
        ])->assertCreated();

        $this->assertSame(2, Patient::count());
    }

    public function test_inactive_bhc_patient_does_not_warn(): void
    {
        Patient::create([
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'inactive',
            'barangay_health_center_id' => $this->bhc->id,
        ]);

        $this->register()->assertCreated();
        $this->assertSame(2, Patient::count());
    }

    public function test_other_bhc_or_rhu_patient_with_same_name_does_not_warn(): void
    {
        Patient::create([
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'barangay_health_center_id' => $this->otherBhc->id,
        ]);
        Patient::create([
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'rural_health_unit_id' => $this->rhu->id,
        ]);

        $this->register()->assertCreated();
        $this->assertSame(3, Patient::count());
    }

    public function test_resubmitting_the_same_bhc_patient_is_a_duplicate_warning(): void
    {
        $this->register()->assertCreated();

        $this->register()
            ->assertConflict()
            ->assertJsonPath('code', 'POSSIBLE_DUPLICATE_PATIENT');

        $this->assertSame(1, Patient::count());
    }

    public function test_updating_a_bhc_patient_does_not_trigger_duplicate_warning(): void
    {
        Patient::create([
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
        ]);
        $second = Patient::create([
            'first_name' => 'Bea',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
        ]);

        $this->patchJson("/api/patients/{$second->id}", [
            'first_name' => 'Ana',
            'last_name' => 'Cruz',
            'birthdate' => '1990-01-01',
        ])->assertOk();
    }

    public function test_different_sex_does_not_warn(): void
    {
        Patient::create([
            'first_name' => 'Alex',
            'middle_name' => 'Reyes',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
        ]);

        $this->register([
            'first_name' => 'Alex',
            'middle_name' => 'Reyes',
            'last_name' => 'Cruz',
            'sex' => 'Male',
        ])->assertCreated();

        $this->assertSame(2, Patient::count());
    }

    public function test_conflicting_non_empty_middle_name_does_not_warn(): void
    {
        Patient::create([
            'first_name' => 'Ana',
            'middle_name' => 'Reyes',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
        ]);

        $this->register(['middle_name' => 'Santos'])->assertCreated();
        $this->assertSame(2, Patient::count());
    }

    public function test_blank_or_matching_initial_middle_name_still_warns_while_wrong_initial_does_not(): void
    {
        $existing = Patient::create([
            'first_name' => 'Ana',
            'middle_name' => 'Reyes',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
        ]);

        // Blank incoming middle name warns against populated existing middle name.
        $this->register(['middle_name' => null])
            ->assertConflict()
            ->assertJsonPath('code', 'POSSIBLE_DUPLICATE_PATIENT')
            ->assertJsonPath('matches.0.id', $existing->id);

        // Matching initial (with or without period) warns.
        foreach (['R.', 'r'] as $initial) {
            $this->register(['middle_name' => $initial])
                ->assertConflict()
                ->assertJsonPath('code', 'POSSIBLE_DUPLICATE_PATIENT')
                ->assertJsonPath('matches.0.id', $existing->id);
        }

        // Non-matching initial does not warn.
        $this->register(['middle_name' => 'S.'])->assertCreated();
        $this->assertSame(2, Patient::count());
    }

    public function test_exact_middle_name_match_ranks_ahead_of_blank_middle_name_match(): void
    {
        $blank = Patient::create([
            'first_name' => 'Ana',
            'middle_name' => null,
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
        ]);
        $exact = Patient::create([
            'first_name' => 'Ana',
            'middle_name' => 'Reyes',
            'last_name' => 'Cruz',
            'sex' => 'Female',
            'birthdate' => '1990-01-01',
            'status' => 'active',
            'barangay_health_center_id' => $this->bhc->id,
        ]);

        $this->register(['middle_name' => '  reyes  '])
            ->assertConflict()
            ->assertJsonPath('matches.0.id', $exact->id)
            ->assertJsonPath('matches.1.id', $blank->id);
    }
}

