<?php

namespace App\Services;

use App\Models\Patient;
use Illuminate\Support\Carbon;

/**
 * Soft-warning duplicate detection for new BHC and RHU patient registrations.
 *
 * Basis: first_name, middle_name (blank- and initial-tolerant), last_name,
 * birthdate, and sex among active patients in the staff member's facility.
 */
class PatientDuplicateCheckService
{
    private const MAX_MATCHES = 5;

    /**
     * @return list<Patient>
     */
    public function findForBhc(
        int $bhcId,
        string $firstName,
        ?string $middleName,
        string $lastName,
        ?string $birthdate,
        ?string $sex
    ): array {
        return $this->findInFacility('barangay_health_center_id', $bhcId, $firstName, $middleName, $lastName, $birthdate, $sex);
    }

    /**
     * @return list<Patient>
     */
    public function findForRhu(
        int $rhuId,
        string $firstName,
        ?string $middleName,
        string $lastName,
        ?string $birthdate,
        ?string $sex
    ): array {
        return $this->findInFacility('rural_health_unit_id', $rhuId, $firstName, $middleName, $lastName, $birthdate, $sex);
    }

    /**
     * @return list<Patient>
     */
    private function findInFacility(
        string $facilityColumn,
        int $facilityId,
        string $firstName,
        ?string $middleName,
        string $lastName,
        ?string $birthdate,
        ?string $sex
    ): array {
        $normFirst = $this->normalizeName($firstName);
        $normLast = $this->normalizeName($lastName);
        $normSex = $this->normalizeSex($sex);

        if ($facilityId <= 0 || $normFirst === '' || $normLast === '' || $normSex === '' || $birthdate === null || trim($birthdate) === '') {
            return [];
        }

        $normMiddle = $this->normalizeName($middleName);

        // Narrow in SQL with portable predicates (identical on PostgreSQL & SQLite),
        // then apply whitespace-collapsed name and blank/initial-tolerant middle-name matching in PHP.
        $candidates = Patient::query()
            ->where($facilityColumn, $facilityId)
            ->where(fn ($inactive) => $inactive->whereNull('status')->orWhere('status', '!=', 'inactive'))
            ->whereDate('birthdate', Carbon::parse($birthdate)->toDateString())
            ->whereRaw('lower(trim(sex)) = ?', [$normSex])
            ->orderBy('id')
            ->get();

        $matched = [];
        foreach ($candidates as $candidate) {
            if ($this->normalizeName($candidate->first_name) !== $normFirst) {
                continue;
            }
            if ($this->normalizeName($candidate->last_name) !== $normLast) {
                continue;
            }

            $middleMatch = $this->middleNameMatchRank($normMiddle, $this->normalizeName($candidate->middle_name));
            if ($middleMatch === null) {
                continue;
            }

            $matched[] = [
                'rank' => $middleMatch,
                'patient' => $candidate,
            ];
        }

        usort($matched, static fn (array $a, array $b): int => [$a['rank'], $a['patient']->id] <=> [$b['rank'], $b['patient']->id]);

        return array_map(
            static fn (array $row): Patient => $row['patient'],
            array_slice($matched, 0, self::MAX_MATCHES)
        );
    }

    /**
     * 0 = exact middle-name match (including both blank),
     * 1 = compatible (either side blank, or single-letter initial matches),
     * null = conflicting non-empty middle names.
     */
    private function middleNameMatchRank(string $left, string $right): ?int
    {
        if ($left === $right) {
            return 0;
        }

        if ($left === '' || $right === '') {
            return 1;
        }

        $leftInitial = $this->singleInitial($left);
        if ($leftInitial !== null && str_starts_with($right, $leftInitial)) {
            return 1;
        }

        $rightInitial = $this->singleInitial($right);
        if ($rightInitial !== null && str_starts_with($left, $rightInitial)) {
            return 1;
        }

        return null;
    }

    private function singleInitial(string $normalized): ?string
    {
        $stripped = trim(str_replace('.', '', $normalized));

        return mb_strlen($stripped) === 1 ? $stripped : null;
    }

    private function normalizeName(?string $value): string
    {
        $collapsed = preg_replace('/\s+/u', ' ', trim((string) $value));

        return mb_strtolower($collapsed ?? '');
    }

    private function normalizeSex(?string $value): string
    {
        return mb_strtolower(trim((string) $value));
    }
}
