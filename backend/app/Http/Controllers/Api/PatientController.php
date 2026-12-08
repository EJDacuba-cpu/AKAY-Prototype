<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\PatientRequest;
use App\Models\Patient;
use App\Services\ActionPermissions;
use App\Services\AuditLogger;
use App\Services\FacilityAccessService;
use App\Services\Households;
use App\Services\PatientDetail;
use App\Services\PatientDuplicateCheckService;
use App\Services\PatientIdentity;
use App\Services\PatientRelationships;
use App\Services\RhuVisitQueueService;
use App\Support\StoredFunction;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class PatientController extends Controller
{
    public function __construct(
        private readonly FacilityAccessService $facilityAccess
    ) {}

    public function index(Request $request)
    {
        $perPage = max(1, min(100, $request->integer('per_page', 25)));
        $page = max(1, $request->integer('page', 1));

        if (StoredFunction::available() && $request->user()->isAdmin()) {
            $rows = StoredFunction::select(
                'SELECT * FROM akay_patient_list(?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    $request->user()->role,
                    $request->user()->barangay_health_center_id,
                    $request->user()->rural_health_unit_id,
                    $request->query('search'),
                    $request->query('patient_category'),
                    $request->query('barangay'),
                    $request->query('status'),
                    $perPage,
                    ($page - 1) * $perPage,
                ]
            );

            return response()->json(['data' => StoredFunction::paginatedResponse($rows, $request)]);
        }

        $user = $request->user();
        $query = $this->facilityAccess
            ->scopePatients(Patient::query(), $user)
            ->with([
                'barangayHealthCenter',
                'ruralHealthUnit',
                'mother' => fn ($query) => $this->facilityAccess
                    ->scopePatients($query, $user),
            ]);

        $search = trim((string) $request->query('search', ''));
        if ($search !== '') {
            // Lower-cased on both sides: PostgreSQL LIKE is case-sensitive; SQLite's is not.
            // Tokenize so "Testing Bee" matches across first/middle/last name fields.
            // '!' is the escape character because it needs no quoting on any driver.
            $tokens = array_slice(preg_split('/\s+/', $search, -1, PREG_SPLIT_NO_EMPTY) ?: [], 0, 8);
            $query->where(function ($q) use ($search, $tokens): void {
                if (ctype_digit($search)) {
                    $q->orWhere((new Patient)->getQualifiedKeyName(), (int) $search);
                }

                if ($tokens === []) {
                    return;
                }

                $q->orWhere(function ($nameMatch) use ($tokens): void {
                    foreach ($tokens as $token) {
                        $like = '%'.str_replace(['!', '%', '_'], ['!!', '!%', '!_'], mb_strtolower($token)).'%';
                        $nameMatch->where(function ($fieldMatch) use ($like, $token): void {
                            foreach (['first_name', 'middle_name', 'last_name', 'suffix', 'philhealth_number', 'contact_number', 'barangay'] as $column) {
                                $fieldMatch->orWhereRaw("LOWER({$column}) LIKE ? ESCAPE '!'", [$like]);
                            }
                            if (preg_match('/^\\p{L}\\.$/u', $token)) {
                                $fieldMatch->orWhereRaw("LOWER(SUBSTR(TRIM(COALESCE(middle_name, '')), 1, 1)) = ?", [mb_strtolower(mb_substr($token, 0, 1))]);
                            }
                        });
                    }
                });
            });
        }

        foreach (['patient_category', 'barangay', 'status'] as $filter) {
            if ($request->query($filter)) {
                $query->where($filter, $request->query($filter));
            }
        }

        $sex = trim((string) $request->query('sex', ''));
        if (in_array($sex, ['Male', 'Female', 'Other'], true)) {
            $query->where('sex', $sex);
        }

        $civilStatus = trim((string) $request->query('civil_status', ''));
        if ($civilStatus !== '') {
            $query->where('civil_status', $civilStatus);
        }

        $dateRegistered = trim((string) $request->query('date_registered', ''));
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $dateRegistered)) {
            $query->whereDate('created_at', $dateRegistered);
        }

        $this->applyAgeGroupFilter($query, trim((string) $request->query('age_group', '')));

        $results = $query->latest('id')->paginate($perPage, ['*'], 'page', $page);
        if (! $user->isAdmin() && ! ActionPermissions::allows($user, 'clinical.history')) {
            $results->through(fn (Patient $patient) => PatientIdentity::response($patient));
        }

        $payload = ['data' => $results];
        // Opt-in so report crawls (multi-page /patients) do not pay for facet queries.
        if ($request->boolean('include_filter_options')) {
            $payload['filter_options'] = $this->directoryFilterOptions($user);
        }

        return response()->json($payload);
    }

    /**
     * Distinct barangay / civil_status values for the caller's facility scope.
     * Independent of the current search/filters so dropdowns stay complete
     * even when only the first directory page is loaded.
     */
    private function directoryFilterOptions($user): array
    {
        $base = $this->facilityAccess->scopePatients(Patient::query(), $user);

        $barangays = (clone $base)
            ->whereNotNull('barangay')
            ->where('barangay', '!=', '')
            ->distinct()
            ->orderBy('barangay')
            ->limit(500)
            ->pluck('barangay')
            ->values()
            ->all();

        $civilStatuses = (clone $base)
            ->whereNotNull('civil_status')
            ->where('civil_status', '!=', '')
            ->distinct()
            ->orderBy('civil_status')
            ->limit(50)
            ->pluck('civil_status')
            ->values()
            ->all();

        return [
            'barangays' => $barangays,
            'civil_statuses' => $civilStatuses,
        ];
    }

    /**
     * Directory age buckets match the Patient Directory filter labels.
     * Birthdate-null rows are excluded from age-filtered result sets.
     */
    private function applyAgeGroupFilter($query, string $ageGroup): void
    {
        if ($ageGroup === '' || $ageGroup === 'All Age Groups') {
            return;
        }

        $today = now()->startOfDay();
        $query->whereNotNull('birthdate');

        if ($ageGroup === 'Child') {
            // Age <= 17 completed years.
            $query->whereDate('birthdate', '>', $today->copy()->subYears(18)->toDateString());

            return;
        }

        if ($ageGroup === 'Adult') {
            // Age 18–59 completed years.
            $query
                ->whereDate('birthdate', '<=', $today->copy()->subYears(18)->toDateString())
                ->whereDate('birthdate', '>', $today->copy()->subYears(60)->toDateString());

            return;
        }

        if ($ageGroup === 'Senior') {
            // Age >= 60 completed years.
            $query->whereDate('birthdate', '<=', $today->copy()->subYears(60)->toDateString());
        }
    }

    /**
     * The household behind a Family Serial Number: every active patient the
     * user can see who shares the serial, oldest first so the parents lead.
     * Identity fields only - it is a picker for linking a child's parents.
     */
    public function household(Request $request)
    {
        $serial = trim((string) $request->validate([
            'serial' => ['required', 'string', 'max:100'],
        ])['serial']);

        $members = $this->facilityAccess
            ->scopePatients(Patient::query(), $request->user())
            ->where('family_serial_number', $serial)
            ->where(fn ($query) => $query
                ->whereNull('status')
                ->orWhere('status', '!=', 'inactive'))
            ->orderByRaw('birthdate IS NULL, birthdate')
            ->limit(50)
            ->get()
            ->map(fn (Patient $patient) => [
                ...$patient->only(['id', 'first_name', 'middle_name', 'last_name', 'sex', 'age']),
                'birthdate' => $patient->birthdate?->toDateString(),
                'full_name' => $patient->full_name,
            ]);

        return response()->json(['data' => $members]);
    }

    public function store(PatientRequest $request, AuditLogger $auditLogger)
    {
        $data = $this->normalizeProfileFields($request->validated());
        $this->authorizeParentLinks($request, $data);
        $user = $request->user();
        $canAccessHistory = $user->isAdmin() || ActionPermissions::allows($user, 'clinical.history');
        $data['created_by'] = $user->id;

        // Check-in is a separate action. A leftover check_in field is ignored
        // after duplicate detection, and never creates a queue visit here.
        $checkIn = $data['check_in'] ?? null;
        $confirmDuplicate = (bool) ($data['confirm_possible_duplicate'] ?? false);
        unset($data['check_in'], $data['confirm_possible_duplicate']);
        if ($checkIn !== null) {
            abort_unless($user->isRhu(), 403, 'Only RHU staff can check a patient in.');
        }
        if ($user->isRhu()) {
            $duplicates = $confirmDuplicate ? [] : app(RhuVisitQueueService::class)->findPossibleDuplicates(
                $user,
                (string) ($data['first_name'] ?? ''),
                (string) ($data['last_name'] ?? ''),
                $data['birthdate'] ?? null,
                $data['middle_name'] ?? null,
                $data['sex'] ?? null
            );
            if ($duplicates !== []) {
                return response()->json([
                    'message' => 'A patient with the same name, birthdate, and sex is already registered at this RHU.',
                    'code' => 'POSSIBLE_DUPLICATE_PATIENT',
                    'matches' => array_map(fn (array $row): array => [
                        ...PatientIdentity::response($row['patient'], false),
                        'active_visit_id' => $row['active_visit_id'],
                    ], $duplicates),
                ], 409);
            }
        }

        if ($user->isBhc()) {
            $duplicates = $confirmDuplicate ? [] : app(PatientDuplicateCheckService::class)->findForBhc(
                (int) $user->barangay_health_center_id,
                (string) ($data['first_name'] ?? ''),
                $data['middle_name'] ?? null,
                (string) ($data['last_name'] ?? ''),
                $data['birthdate'] ?? null,
                $data['sex'] ?? null
            );
            if ($duplicates !== []) {
                return response()->json([
                    'message' => 'A patient with the same name, birthdate, and sex is already registered at this BHC.',
                    'code' => 'POSSIBLE_DUPLICATE_PATIENT',
                    'matches' => array_map(
                        fn (Patient $patient): array => PatientIdentity::response($patient, false),
                        $duplicates
                    ),
                ], 409);
            }
        }

        if ($user->isBhc()) {
            unset($data['rural_health_unit_id']);
            $data['barangay_health_center_id'] = $user->barangay_health_center_id;
            $data['rural_health_unit_id'] = null;
        }

        if ($user->isRhu()) {
            unset($data['barangay_health_center_id']);
            $data['barangay_health_center_id'] = null;
            $data['rural_health_unit_id'] = $user->rural_health_unit_id;
        }

        $householdInput = $data['household'] ?? null;
        unset($data['household'], $data['head_replacement']);
        $patient = DB::transaction(function () use ($request, $data, $householdInput, $auditLogger) {
            $user = $request->user();
            // Household/FSN attach is BHC-only. RHU creates patients without membership.
            if ($user->isBhc()) {
                $households = app(Households::class);
                $owner = $households->owner($user);
                $households->lock($owner);
                $households->validateLegacySerial($owner, $data);
            }
            if ($householdInput) {
                abort_unless($user->isBhc(), 422, 'RHU registration does not support household membership.');
                app(Households::class)->owner($request->user());
                ActionPermissions::ensure($request->user(), 'patients.register');
                if (! empty($data['family_serial_number'])) {
                    throw ValidationException::withMessages(['family_serial_number' => 'Choose the FSN through the household selection.']);
                }
            }
            $patient = Patient::create($data);
            if ($householdInput) {
                app(Households::class)->attach($request, $patient, $householdInput);
            }
            $auditLogger->log($request, 'created', 'patients', "Created patient {$patient->full_name}.");

            return $patient;
        });

        $patient->load(['barangayHealthCenter', 'ruralHealthUnit', 'mother', 'father', 'household']);
        if (! $canAccessHistory) {
            $response = $patient->makeHidden(['medical_background', 'mother', 'father'])->toArray();
            $response['mother'] = $patient->mother ? PatientIdentity::response($patient->mother) : null;
            $response['father'] = $patient->father ? PatientIdentity::response($patient->father) : null;

            return response()->json(['data' => $response], 201);
        }

        return response()->json(['data' => $patient], 201);
    }

    public function show(Request $request, Patient $patient)
    {
        $this->facilityAccess->authorizePatient($request->user(), $patient);

        if (! $request->user()->isAdmin() && ! ActionPermissions::allows($request->user(), 'clinical.history')) {
            return response()->json(['data' => PatientIdentity::withParents($patient, $request->user())]);
        }

        if (StoredFunction::available() && $request->user()->isAdmin()) {
            $data = StoredFunction::selectJson(
                'SELECT akay_patient_details(?, ?, ?, ?) AS data',
                [
                    $patient->id,
                    $request->user()->role,
                    $request->user()->barangay_health_center_id,
                    $request->user()->rural_health_unit_id,
                ]
            );

            abort_unless($data, 404);

            return response()->json(['data' => $data]);
        }

        return response()->json(['data' => app(PatientDetail::class)->for($patient, $request->user())]);
    }

    public function update(PatientRequest $request, Patient $patient, AuditLogger $auditLogger)
    {
        $this->facilityAccess->authorizePatientModification($request->user(), $patient);
        $data = $this->normalizeProfileFields($request->validated(), $patient);
        $householdInput = $data['household'] ?? null;
        $replacement = $data['head_replacement'] ?? null;
        $parentBase = $data['parent_link_base'] ?? [];
        unset($data['household'], $data['head_replacement'], $data['parent_link_base']);
        if (! $request->user()->isAdmin() && ! ActionPermissions::allows($request->user(), 'clinical.history')) {
            $data = array_intersect_key($data, array_flip(PatientIdentity::FIELDS));
        }
        if (! $request->user()->isAdmin()) {
            unset(
                $data['barangay_health_center_id'],
                $data['rural_health_unit_id'],
                $data['facility_id']
            );
        }
        DB::transaction(function () use ($request, $patient, $data, $householdInput, $replacement, $parentBase, $auditLogger) {
            $user = $request->user();
            if ($householdInput || $replacement) {
                abort_unless($user->isBhc(), 422, 'RHU registration does not support household membership.');
            }
            if ($user->isBhc()) {
                // Acquire the same facility lock before any patient row write;
                // FSN corrections lock in this order too, avoiding deadlocks.
                $households = app(Households::class);
                $owner = $households->owner($user);
                $households->lock($owner);
                $patient->refresh();
                if (! $patient->household_id) {
                    $households->validateLegacySerial($owner, $data, $patient);
                }
            }
            // Validate against the saved graph after acquiring the existing facility lock.
            $parentChanges = [];
            foreach (['mother_patient_id', 'father_patient_id'] as $field) {
                if (! array_key_exists($field, $data)) {
                    continue;
                }
                $before = $patient->{$field} === null ? null : (int) $patient->{$field};
                $after = $data[$field] === null ? null : (int) $data[$field];
                if (array_key_exists($field, $parentBase)) {
                    $expected = $parentBase[$field] === null ? null : (int) $parentBase[$field];
                    abort_if($before !== $expected, 409, 'This parent link changed. Reload the patient and review the saved connection.');
                }
                if ($before !== $after) {
                    if (! $user->isAdmin()) {
                        ActionPermissions::ensure($user, 'families.view');
                        ActionPermissions::ensure($user, 'families.manage');
                    }
                    $parentChanges[] = $field.': '.($before ?? 'none').' -> '.($after ?? 'none');
                }
            }
            $this->authorizeParentLinks($request, $data);
            if ($householdInput) {
                app(Households::class)->owner($request->user());
                ActionPermissions::ensure($request->user(), 'patients.register');
            }
            if ($patient->household_id && array_key_exists('family_serial_number', $data) && $data['family_serial_number'] !== $patient->family_serial_number) {
                throw ValidationException::withMessages(['family_serial_number' => 'Use Edit Family to correct the household FSN.']);
            }
            if ($patient->household_id && ! $householdInput) {
                $this->guardHouseholdAddress($patient, $data);
            }
            if ($householdInput && ! empty($data['family_serial_number']) && ! $patient->household_id) {
                throw ValidationException::withMessages(['family_serial_number' => 'Choose the FSN through the household selection.']);
            }
            $patient->update($data);
            if ($householdInput) {
                app(Households::class)->attach($request, $patient, $householdInput, $replacement);
            }
            if ($user->isBhc() || $patient->household_id) {
                app(Households::class)->validateHeadPatient($patient);
            }
            $auditLogger->log($request, 'updated', 'patients', "Updated patient {$patient->full_name}.");
            if ($parentChanges) {
                $auditLogger->log($request, 'parent_links_updated', 'patients', "Patient {$patient->id}: ".implode('; ', $parentChanges).'.');
            }
        });

        return response()->json(['data' => ! $request->user()->isAdmin() && ! ActionPermissions::allows($request->user(), 'clinical.history')
            ? PatientIdentity::withParents($patient->fresh(), $request->user())
            : $patient->fresh()->load([
                'barangayHealthCenter', 'ruralHealthUnit', 'household',
                'mother' => fn ($query) => $this->facilityAccess->scopePatients($query, $request->user())->select(PatientIdentity::PARENT_COLUMNS),
                'father' => fn ($query) => $this->facilityAccess->scopePatients($query, $request->user())->select(PatientIdentity::PARENT_COLUMNS),
            ])]);
    }

    public function destroy(Request $request, Patient $patient, AuditLogger $auditLogger)
    {
        $this->facilityAccess->authorizePatientModification($request->user(), $patient);
        $patient->update(['status' => 'inactive']);
        $auditLogger->log($request, 'deactivated', 'patients', "Deactivated patient {$patient->full_name}.");

        return response()->json(['data' => $patient->fresh()]);
    }

    /** A household member's address belongs to the household; only Edit Family (or a household move) changes it. */
    private function guardHouseholdAddress(Patient $patient, array $data): void
    {
        foreach (['street_address', 'purok_area', 'barangay', 'municipality'] as $field) {
            if (array_key_exists($field, $data) && trim((string) $data[$field]) !== trim((string) $patient->{$field})) {
                throw ValidationException::withMessages([$field => 'Use Edit Family to change the household address.']);
            }
        }
    }

    /**
     * A linked mother or father must be a registered patient the user can see,
     * of the matching sex, and not the patient themself.
     */
    private function authorizeParentLinks(Request $request, array $data): void
    {
        foreach (['mother', 'father'] as $role) {
            $parentId = $data["{$role}_patient_id"] ?? null;
            if (! $parentId) {
                continue;
            }

            $currentPatient = $request->route('patient');
            $parent = Patient::find($parentId);
            abort_unless($parent, 422, "Selected {$role} patient was not found.");
            app(PatientRelationships::class)->assertParentCandidate($request, $currentPatient instanceof Patient ? $currentPatient : null, $parent, $role, "{$role}_patient_id");
        }
    }

    private function normalizeProfileFields(array $data, ?Patient $patient = null): array
    {
        foreach ([
            'occupation',
            'education_level',
            'education_completed',
            'philhealth_status',
            'philhealth_number',
            'spouse_name',
            'spouse_occupation',
            'purok_area',
            'nhts_status',
            'family_serial_number',
            'mother_patient_id',
            'father_patient_id',
            'mother_birth_date',
            'father_birth_date',
        ] as $field) {
            if (array_key_exists($field, $data) && $data[$field] === '') {
                $data[$field] = null;
            }
        }

        $effectiveBirthdate = $data['birthdate'] ?? $patient?->birthdate;
        $effectiveCivilStatus = $data['civil_status'] ?? $patient?->civil_status;
        $effectivePhilhealthStatus =
            $data['philhealth_status'] ?? $patient?->philhealth_status;

        if (
            array_key_exists('philhealth_status', $data)
            && $effectivePhilhealthStatus !== 'With PhilHealth'
        ) {
            $data['philhealth_number'] = null;
        }

        if (Patient::isInfantBirthdate($effectiveBirthdate)) {
            foreach ([
                'civil_status',
                'occupation',
                'education_level',
                'education_completed',
                'nhts_status',
                'spouse_name',
                'spouse_occupation',
            ] as $field) {
                unset($data[$field]);
            }

            return $data;
        }

        $profileDecisionChanged = $patient === null
            || array_key_exists('registration_type', $data)
            || array_key_exists('birthdate', $data)
            || array_key_exists('civil_status', $data);

        if ($profileDecisionChanged && $effectiveCivilStatus !== 'Married') {
            $data['spouse_name'] = null;
            $data['spouse_occupation'] = null;
        }

        return $data;
    }
}
