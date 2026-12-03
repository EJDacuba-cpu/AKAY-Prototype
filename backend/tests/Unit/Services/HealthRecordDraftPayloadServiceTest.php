<?php

namespace Tests\Unit\Services;

use App\Services\HealthRecordDraftPayloadService;
use Illuminate\Validation\ValidationException;
use Tests\TestCase;

/**
 * Synchronization test between the frontend draft payload builder
 * (frontend/src/pages/bhc/AddHealthRecord.jsx:buildHealthRecordDraftPayload)
 * and the backend allowlist (HealthRecordDraftPayloadService::SCHEMA).
 *
 * These two lists are hand-maintained in two languages with no shared
 * contract. This test reconstructs the exact shape the frontend sends
 * (every top-level field, every pickDraftFields() allowlist, and the raw
 * tbData shape) and runs it through the real sanitizeNode() allowlist, so
 * any future field added on one side and forgotten on the other fails
 * here instead of as a 422 in production.
 */
class HealthRecordDraftPayloadServiceTest extends TestCase
{
    public function test_newborn_screening_is_removed_from_epi_drafts_on_read_and_write(): void
    {
        $service = new HealthRecordDraftPayloadService();
        $dose = ['vaccineName' => 'BCG', 'dose' => 'Birth dose', 'timeGiven' => '10:15'];
        foreach (['bhc_general_v2', 'rhu_itr_v1'] as $workflow) {
            foreach (['vaccineEntries', 'vaccinesGiven'] as $key) {
                $payload = ['consultationWorkflow' => $workflow, 'immunizationData' => [
                    'newborn_screening' => true,
                    $key => [['vaccineName' => 'Newborn Screening'], $dose],
                    'cpabAssessment' => ['status' => 'protected'],
                ]];
                $restored = $service->sanitizeStored($payload);
                $this->assertSame([$dose], $restored['immunizationData']['vaccineEntries']);
                $this->assertArrayNotHasKey('newborn_screening', $restored['immunizationData']);
                $this->assertSame(['status' => 'protected'], $restored['immunizationData']['cpabAssessment']);
                $this->assertSame($restored, $service->sanitize($payload));
            }
        }
    }

    public function test_incomplete_prescription_editor_survives_save_and_recovery(): void
    {
        $payload = [
            'prescriptions' => [
                ['id' => 'first', 'route' => 'PO', 'duration' => '2 weeks'],
                ['id' => 'second', 'medicineName' => 'Partial'],
            ],
            'prescriptionEditor' => [
                'mode' => 'edit', 'ownerDiagnosisId' => 'diagnosis',
                'draft' => [
                    'id' => 'second', 'medicineName' => 'Partial', 'strength' => '',
                    'route' => '__other__', 'frequency' => 'At bedtime',
                    'customFields' => ['route', 'frequency'],
                    'duration' => '2', 'durationEditor' => ['value' => '2', 'unit' => '', 'legacy' => ''],
                    'authorizedQuantity' => '2.5', 'authorizedUnit' => '',
                    'instructions' => 'Keep this text',
                ],
            ],
        ];
        $service = new HealthRecordDraftPayloadService();
        $this->assertSame($payload, $service->sanitize($payload));
        $this->assertSame($payload, $service->sanitizeStored($service->sanitize($payload)));
    }

    public function test_incomplete_higher_level_referral_plan_survives_draft_flush(): void
    {
        $payload = ['consultationWorkflow' => 'rhu_itr_v1', 'diagnoses' => [[
            'id' => 'a', 'name' => 'Asthma', 'nextAction' => 'refer_higher_level',
            'higherLevelReferralPlan' => ['reason' => 'Specialist assessment', 'intendedFacility' => '', 'clinicalPlan' => ''],
        ]]];
        $service = new HealthRecordDraftPayloadService();
        $this->assertSame($payload, $service->sanitize($payload));
        $this->assertSame($payload, $service->sanitize($service->sanitize($payload)));
    }

    public function test_structured_prescriptions_keep_ids_and_diagnosis_links_in_drafts(): void
    {
        $payload = [
            'consultationWorkflow' => 'rhu_itr_v1',
            'prescriptionText' => 'legacy line',
            'prescriptions' => [[
                'id' => 'rx-shared',
                'diagnosisIds' => ['diag-htn', 'diag-dm'],
                'medicineName' => 'Losartan',
                'strength' => '50mg',
                'dose' => '1 tablet',
                'route' => 'PO',
                'frequency' => 'Once daily',
                'duration' => '30 days',
                'instructions' => '',
                'authorizedQuantity' => null,
                'authorizedUnit' => '',
                'source' => 'itr',
                'tbCaseId' => '',
            ]],
        ];
        $service = new HealthRecordDraftPayloadService();
        $sanitized = $service->sanitize($payload);
        $this->assertSame($payload, $sanitized);
        $this->assertSame('rx-shared', $sanitized['prescriptions'][0]['id']);
        $this->assertSame(['diag-htn', 'diag-dm'], $sanitized['prescriptions'][0]['diagnosisIds']);
        $this->assertSame('legacy line', $sanitized['prescriptionText']);
    }

    public function test_structured_prescriptions_keep_service_keys_in_drafts(): void
    {
        $payload = [
            'consultationWorkflow' => 'rhu_itr_v1',
            'prescriptions' => [[
                'id' => 'rx-service',
                'diagnosisIds' => [],
                'serviceKeys' => ['Maternal', 'EPI', 'Family Planning'],
                'medicineName' => 'Ferrous Sulfate',
                'strength' => '325mg',
                'dose' => '1 tablet',
                'route' => 'PO',
                'frequency' => 'Once daily',
                'duration' => '30 days',
                'instructions' => '',
                'authorizedQuantity' => 30,
                'authorizedUnit' => 'tablet',
                'source' => 'itr',
                'tbCaseId' => '',
            ]],
        ];
        $service = new HealthRecordDraftPayloadService();
        $sanitized = $service->sanitize($payload);
        $this->assertSame($payload, $sanitized);
        $this->assertSame(['Maternal', 'EPI', 'Family Planning'], $sanitized['prescriptions'][0]['serviceKeys']);
        $this->assertSame([], $sanitized['prescriptions'][0]['diagnosisIds']);
    }

    public function test_rhu_diagnosis_care_plan_survives_draft_flush_before_finalization(): void
    {
        $payload = [
            'consultationWorkflow' => 'rhu_itr_v1',
            'diagnoses' => [[
                'id' => 'd1', 'name' => 'Hypertension', 'activate' => true,
                'nextAction' => 'rhu_follow_up', 'receivingBhcId' => '',
                'monitoringRecommendation' => '',
                'tbManagement' => [
                    'diagnosisType' => '',
                    'drugResistance' => '',
                    'openTreatmentCard' => false,
                    'treatmentDecision' => '',
                    'dispositionReason' => '',
                    'dispositionPlan' => '',
                    // normalizeDraft always writes this key on tbManagement.
                    'tbCaseNumber' => '',
                ],
            ]],
        ];
        $service = new HealthRecordDraftPayloadService();
        $this->assertSame($payload, $service->sanitize($payload));
        $payload['diagnoses'][0]['unexpectedClinicalField'] = 'must still reject';
        $this->expectException(ValidationException::class);
        $service->sanitize($payload);
    }

    public function test_rhu_follow_up_continued_diagnosis_fields_survive_draft_sanitize(): void
    {
        $service = new HealthRecordDraftPayloadService();
        $payload = [
            'consultationWorkflow' => 'rhu_itr_v1',
            'rhuVisitId' => 6,
            'includeTb' => false,
            'rhuFollowUp' => false,
            'manageToBhc' => false,
            'diagnoses' => [[
                'id' => 'follow-up:1',
                'name' => 'Hypertension',
                'activate' => false,
                'nextAction' => 'rhu_follow_up',
                'receivingBhcId' => '',
                'monitoringRecommendation' => '',
                'tbManagement' => [
                    'diagnosisType' => '',
                    'drugResistance' => '',
                    'openTreatmentCard' => false,
                    'treatmentDecision' => '',
                    'dispositionReason' => '',
                    'dispositionPlan' => '',
                ],
                'continued' => true,
                'continuedConditionId' => 11,
            ]],
            'carePlan' => ['continuedFollowUpTaskIds' => [1]],
            'followUpSchedules' => [[
                'purposeKey' => 'entry:follow-up:1',
                'purpose' => 'Continue hypertension follow-up',
                'date' => '2026-11-20',
                'time' => '',
                'predecessorTaskId' => 1,
                'sourceEntryId' => 'follow-up:1',
            ]],
        ];

        $sanitized = $service->sanitize($payload);

        $this->assertTrue($sanitized['diagnoses'][0]['continued']);
        $this->assertSame(11, $sanitized['diagnoses'][0]['continuedConditionId']);
        $this->assertSame($sanitized, $service->sanitize($sanitized));
    }

    public function test_shared_referral_draft_keeps_its_mode_and_common_fields_on_repeated_sanitize(): void
    {
        $service = new HealthRecordDraftPayloadService();
        $payload = $this->fullFrontendPayload();
        $payload['sharedConditionReferral'] = true;
        $payload['receivingRhuId'] = '7';
        $payload['referralForm']['urgencyLevel'] = 'Priority';
        $payload['referralForm']['reasonForReferral'] = 'One referral for two concerns';
        $payload['diagnoses'] = [['id' => 'c1', 'name' => 'Concern one', 'reportIn' => ['morbidity'], 'clinicalOutcome' => 'refer_to_rhu']];
        $sanitized = $service->sanitize($payload);
        $this->assertTrue($sanitized['sharedConditionReferral']);
        $this->assertSame('7', $sanitized['receivingRhuId']);
        $this->assertSame('One referral for two concerns', $sanitized['referralForm']['reasonForReferral']);
        $this->assertSame($sanitized, $service->sanitize($sanitized));
    }

    public function test_fully_populated_frontend_payload_survives_sanitization(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $sanitized = $service->sanitize($this->fullFrontendPayload());

        $this->assertIsArray($sanitized);
        $this->assertSame('118', $sanitized['maternalData']['laboratoryEntries'][1]['result']);
    }

    /**
     * Every new consultation sends tbData as the frontend's EMPTY_TB_DATA,
     * including its empty treatment outcome - even when no TB form is open.
     * Rejecting it fails every draft autosave, which then blocks finalizing.
     */
    public function test_untouched_tb_outcome_from_a_new_consultation_is_accepted(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $payload = $this->fullFrontendPayload();
        $payload['tbData']['outcome'] = ['status' => '', 'date' => ''];

        $sanitized = $service->sanitize($payload);

        $this->assertSame(['status' => '', 'date' => ''], $sanitized['tbData']['outcome']);
    }

    /**
     * EMPTY_TB_DATA.regimen always carries code/description/weightKg alongside
     * rows. Dropping them from the allowlist fails every draft that includes
     * the default TB card shape (including non-TB consultations).
     */
    public function test_empty_tb_regimen_header_fields_are_accepted(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $payload = $this->fullFrontendPayload();
        $payload['tbData']['regimen'] = [
            'code' => '',
            'description' => '',
            'weightKg' => '',
            'rows' => [
                [
                    'dateStart' => '',
                    'drug4fdc' => '',
                    'drug2fdc' => '',
                    'drugH' => '',
                    'drugR' => '',
                    'drugZ' => '',
                    'drugE' => '',
                    'strength' => '',
                    'unit' => '',
                ],
            ],
        ];

        $sanitized = $service->sanitize($payload);

        $this->assertSame('', $sanitized['tbData']['regimen']['code']);
        $this->assertSame('', $sanitized['tbData']['regimen']['description']);
        $this->assertSame('', $sanitized['tbData']['regimen']['weightKg']);
    }

    /**
     * Dispensed lines draft their FEFO expiry pick via allocationIntent().
     * Rejecting allocations/override_reason blocks leave/finalize after any
     * stock selection on Treatment.
     */
    public function test_dispensed_medicine_allocations_survive_sanitize(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $payload = $this->fullFrontendPayload();
        $payload['dispensedMedicines'] = [[
            'medicineId' => 1,
            'quantity' => 4,
            'confirmedGiven' => true,
            'remarks' => '',
            'allocations' => [
                ['expiry_group_id' => 12, 'quantity' => 4],
            ],
            'override_reason' => '',
        ]];

        $sanitized = $service->sanitize($payload);

        $this->assertSame([
            ['expiry_group_id' => 12, 'quantity' => 4],
        ], $sanitized['dispensedMedicines'][0]['allocations']);
        $this->assertSame('', $sanitized['dispensedMedicines'][0]['override_reason']);
    }

    public function test_draft_keeps_bhc_follow_up_flag(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $payload = $this->fullFrontendPayload();
        $payload['diagnoses'] = [['id' => 'd1', 'name' => 'Cough', 'carePlan' => 'refer', 'bhcFollowUp' => true]];

        $sanitized = $service->sanitize($payload);

        $this->assertTrue($sanitized['diagnoses'][0]['bhcFollowUp']);
    }

    public function test_v2_draft_keys_survive_sanitize_round_trip(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $payload = $this->fullFrontendPayload();
        $payload['consultationWorkflow'] = 'bhc_general_v2';
        $payload['diagnoses'] = [[
            'id' => 'd1',
            'name' => 'Cough',
            'reportIn' => ['morbidity', 'surveillance'],
        ]];
        $payload['carePlan']['bhcFollowUp'] = true;
        $payload['carePlan']['referToRhu'] = false;
        $payload['carePlan']['referralMultipleIssues'] = true;
        $payload['carePlan']['serviceReferrals'] = ['Maternal', 'EPI'];
        $payload['carePlan']['serviceSupportingLabs'] = [[
            'program' => 'Maternal',
            'supportingLaboratoryTests' => [['reference' => 'current:lab-1']],
        ]];

        $sanitized = $service->sanitize($payload);

        $this->assertSame('bhc_general_v2', $sanitized['consultationWorkflow']);
        $this->assertSame(['morbidity', 'surveillance'], $sanitized['diagnoses'][0]['reportIn']);
        $this->assertTrue($sanitized['carePlan']['bhcFollowUp']);
        $this->assertFalse($sanitized['carePlan']['referToRhu']);
        $this->assertTrue($sanitized['carePlan']['referralMultipleIssues']);
        $this->assertSame(['Maternal', 'EPI'], $sanitized['carePlan']['serviceReferrals']);
        $this->assertSame([
            [
                'program' => 'Maternal',
                'supportingLaboratoryTests' => [['reference' => 'current:lab-1']],
            ],
        ], $sanitized['carePlan']['serviceSupportingLabs']);
        $payload['noInterventionPerformed'] = true;
        $payload['noInterventionReason'] = 'Patient declined treatment';
        $noIntervention = $service->sanitize($payload);
        $this->assertTrue($noIntervention['noInterventionPerformed']);
        $this->assertSame('Patient declined treatment', $noIntervention['noInterventionReason']);
    }

    public function test_draft_accepts_blank_and_invalid_vitals(): void
    {
        $service = new HealthRecordDraftPayloadService();
        $payload = $this->fullFrontendPayload();
        $payload['systolicBp'] = '120';
        $payload['diastolicBp'] = '';
        $payload['temp'] = '123';
        $payload['pulse'] = '3123';

        $sanitized = $service->sanitize($payload);

        $this->assertSame('120', $sanitized['systolicBp']);
        $this->assertSame('', $sanitized['diastolicBp']);
        $this->assertSame('123', $sanitized['temp']);
        $this->assertSame('3123', $sanitized['pulse']);
    }

    public function test_condition_cards_and_outcome_screen_survive_draft_sanitization(): void
    {
        $payload = $this->fullFrontendPayload();
        $payload['consultationWorkflow'] = 'bhc_general_v2';
        $payload['nextScreen'] = 'outcome';
        $payload['diagnoses'] = [[
            'id' => 'card-1', 'name' => 'Suspected hypertension', 'reportIn' => ['morbidity'], 'clinicalOutcome' => 'refer_to_rhu',
            'referral' => ['urgencyLevel' => 'Priority', 'receivingRhuId' => '7', 'reasonForReferral' => 'Physician assessment'],
        ]];
        $sanitized = (new HealthRecordDraftPayloadService())->sanitize($payload);
        $this->assertSame('outcome', $sanitized['nextScreen']);
        $this->assertSame($payload['diagnoses'], $sanitized['diagnoses']);
    }

    public function test_legacy_draft_with_care_plan_concerns_still_validates(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $payload = $this->fullFrontendPayload();
        $payload['diagnoses'] = [[
            'id' => 'd1',
            'name' => 'Cough',
            'reportAs' => 'morbidity',
            'carePlan' => 'refer',
            'bhcFollowUp' => true,
            'includeInSurveillance' => false,
        ]];

        $sanitized = $service->sanitize($payload);

        $this->assertSame($payload['diagnoses'], $sanitized['diagnoses']);
        $this->assertArrayNotHasKey('consultationWorkflow', $sanitized);
    }

    public function test_unknown_report_in_value_rejected(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $payload = $this->fullFrontendPayload();
        $payload['diagnoses'] = [['id' => 'd1', 'name' => 'Cough', 'reportIn' => ['morbidity', 'bogus']]];

        try {
            $service->sanitize($payload);
            $this->fail('Expected a ValidationException for the unknown reportIn value.');
        } catch (ValidationException $e) {
            $this->assertArrayHasKey('payload.diagnoses.0.reportIn.1', $e->errors());
            $this->assertArrayNotHasKey('payload.diagnoses.0.reportIn.0', $e->errors());
        }
    }

    public function test_every_known_report_in_destination_is_accepted(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $payload = $this->fullFrontendPayload();
        $payload['diagnoses'] = [[
            'id' => 'd1',
            'name' => 'Cough',
            'reportIn' => ['morbidity', 'notifiable', 'surveillance'],
        ]];

        $sanitized = $service->sanitize($payload);

        $this->assertSame(['morbidity', 'notifiable', 'surveillance'], $sanitized['diagnoses'][0]['reportIn']);
    }

    public function test_unknown_referral_form_fields_are_rejected(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $payload = $this->fullFrontendPayload();
        $payload['referralForm']['preferredDoctor'] = 'Dr. Anyone';

        $this->expectException(ValidationException::class);

        $service->sanitize($payload);
    }

    public function test_retired_preferred_doctor_field_is_dropped_from_old_drafts(): void
    {
        $service = new HealthRecordDraftPayloadService();

        $payload = $this->fullFrontendPayload();
        $payload['referralForm']['preferredRhuDoctorId'] = '42';

        $sanitized = $service->sanitize($payload);

        $this->assertArrayNotHasKey('preferredRhuDoctorId', $sanitized['referralForm']);
    }

    private function fullFrontendPayload(): array
    {
        return [
            'dateOfVisit' => '2026-08-27',
            'timeOfVisit' => '09:30',
            'chiefComplaint' => 'Fever and cough',
            'summaryOfPresentIllness' => 'Onset three days ago',
            'diagnosis' => 'Upper respiratory tract infection',
            'medication' => 'Paracetamol',
            'noInterventionPerformed' => false,
            'noInterventionReason' => '',
            'attendingStaff' => 'Nurse Reyes',
            'consultationNotes' => 'Advised rest and hydration',
            'systolicBp' => '120',
            'diastolicBp' => '80',
            'temp' => '37.5',
            'weight' => '60',
            'height' => '165',
            'vitalSignsStatus' => [
                'bloodPressure' => 'High',
                'pulse' => '',
                'spo2' => '',
                'temp' => 'Normal',
                'fbs' => '',
            ],
            'followUpStatus' => 'Routine Monitoring',
            'followUpDate' => '2026-09-03',
            'followUpTime' => '10:00',
            'monitoringNotes' => 'Check temperature daily',
            'patientCondition' => 'Improving',
            'morbidityReportingStatus' => 'not_included',
            'hfmdSurveillance' => false,
            'needsReferral' => false,
            'careDecisionStep' => true,
            'referralDetailsStep' => false,
            'expectedDeliveryDate' => '2026-12-01',
            'aog' => '28 weeks',
            'maternalData' => [
                'lmp' => '2026-02-01',
                'pmp' => '2026-01-01',
                'cycleDuration' => '28',
                'gravida' => '2',
                'para' => '1',
                'term' => '1',
                'preterm' => '0',
                'abortion' => '0',
                'living' => '1',
                'bmi' => '22.5',
                'treatment' => 'Iron supplementation',
                'previousFpMethodUsed' => 'Pills',
                'previousFpMethodOther' => '',
                'previousPregnancyHistory' => [
                    [
                        'pregnancyNo' => '1',
                        'placeOfDelivery' => 'RHU',
                        'year' => '2023',
                        'notes' => 'Normal delivery',
                    ],
                ],
                'riskAssessment' => [
                    'ageRisk' => false,
                    'heightRisk' => false,
                    'grandMultipara' => false,
                    'previousCs' => false,
                    'recurrentMiscarriageOrStillbirth' => false,
                    'postpartumHemorrhage' => false,
                    'tuberculosis' => false,
                    'heartDisease' => false,
                    'diabetes' => false,
                    'bronchialAsthma' => false,
                    'goiter' => false,
                    'hypertensive' => false,
                    'alcoholUser' => false,
                    'smoker' => false,
                ],
                'laboratoryResults' => [
                    'hemoglobin' => '120',
                    'cbc' => 'Normal',
                    'hbsag' => 'Non-reactive',
                    'bloodType' => 'O+',
                    'hiv' => 'Non-reactive',
                    'syphilis' => 'Non-reactive',
                    'urinalysis' => 'Normal',
                ],
                'laboratoryResultDates' => [
                    'hemoglobin' => '2026-08-01',
                    'cbc' => '2026-08-01',
                    'hbsag' => '2026-08-01',
                    'bloodType' => '2026-08-01',
                    'hiv' => '2026-08-01',
                    'syphilis' => '2026-08-01',
                    'urinalysis' => '2026-08-01',
                ],
                'laboratoryEntries' => [
                    [
                        'test' => 'hemoglobin',
                        'result' => '120',
                        'datePerformed' => '2026-08-01',
                    ],
                    [
                        'test' => 'hemoglobin',
                        'result' => '118',
                        'datePerformed' => '2026-08-15',
                    ],
                ],
                'tetanusToxoidStatus' => [
                    'tt1' => '2026-01-01',
                    'tt2' => '2026-02-01',
                    'tt3' => '',
                    'tt4' => '',
                    'tt5' => '',
                ],
                'ultrasound' => [
                    'result' => 'Single live intrauterine pregnancy',
                    'dateDone' => '2026-08-01',
                ],
            ],
            'immunizationData' => [
                'bcg_vaccine' => '2026-01-01',
                'hepb_birth' => '2026-01-01',
                'pentavalent_dose1' => '',
                'pentavalent_dose2' => '',
                'pentavalent_dose3' => '',
                'opv_dose1' => '',
                'opv_dose2' => '',
                'opv_dose3' => '',
                'ipv_dose1' => '',
                'ipv_dose2' => '',
                'pcv_dose1' => '',
                'pcv_dose2' => '',
                'pcv_dose3' => '',
                'mmr_dose1' => '',
                'mmr_dose2' => '',
                'feeding_status' => 'Exclusively breastfed',
                'vaccineEntries' => [
                    [
                        'vaccineName' => 'BCG',
                        'customVaccineName' => '',
                        'dose' => '0.05ml',
                        'dateGiven' => '2026-01-01',
                        'weight' => '3.2',
                        'height' => '50',
                        'temperature' => '36.8',
                        'nextScheduleDate' => '2026-02-01',
                        'siteRoute' => 'Intradermal, right deltoid',
                        'reason' => 'Routine',
                        'remarks' => 'No adverse reaction',
                    ],
                ],
                'breastfeedingMonitoring' => [
                    'month1' => 'Exclusive',
                    'month2' => 'Exclusive',
                    'month3' => '',
                    'month4' => '',
                    'month5' => '',
                    'month6' => '',
                ],
                'cpabAssessment' => [
                    'status' => 'not_assessed',
                    'notes' => '',
                ],
                'maternalTtTdEvidence' => [
                    [
                        'id' => 'cpab-1',
                        'vaccineType' => 'TT',
                        'dose' => '2',
                        'dateAdministered' => '2025-12-01',
                        'evidenceSource' => 'maternal_card',
                    ],
                ],
            ],
            'familyPlanningData' => [
                'clientType' => 'New Acceptor',
                'methodUsed' => 'Pills',
                'previousMethod' => '',
                'fpVisitType' => 'Initial',
                'source' => 'RHU',
                'dateRegistered' => '2026-08-01',
                'dateOfVisit' => '2026-08-27',
                'nextAppointmentDate' => '2026-09-27',
                'remarks' => 'No concerns',
                'actionTaken' => 'Counseled on method',
                'hasClinicalConcern' => false,
                'concern' => '',
                'findings' => '',
                'adviceGiven' => 'Continue current method',
            ],
            'tbData' => [
                'caseFinding' => [
                    'diagnosingFacility' => 'Sample RHU',
                    'ntpFacilityCode' => 'NTP-001',
                    'provinceHuc' => 'Sample Province',
                    'region' => 'Region IV-A',
                    'referredBy' => 'public',
                    'screeningCategory' => 'PCF',
                    'dateOfScreening' => '2026-07-01',
                ],
                'laboratory' => [
                    'xpert' => [
                        'collectionDate' => '2026-07-01',
                        'examDate' => '2026-07-02',
                        'result' => 'MTB detected',
                    ],
                    'smearOrLamp' => [
                        'collectionDate' => '',
                        'examDate' => '',
                        'result' => '',
                    ],
                    'chestXray' => [
                        'collectionDate' => '',
                        'examDate' => '',
                        'result' => '',
                    ],
                    'tst' => [
                        'collectionDate' => '',
                        'examDate' => '',
                        'result' => '',
                    ],
                    'other' => [
                        'label' => '',
                        'collectionDate' => '',
                        'examDate' => '',
                        'result' => '',
                    ],
                ],
                'diagnosis' => [
                    'diagnosisType' => 'tb_disease',
                    'dateOfDiagnosis' => '2026-07-05',
                    'dateOfNotification' => '2026-07-06',
                    'tbCaseNumber' => 'TB-2026-001',
                    'attendingPhysician' => 'Dr. Santos',
                    'referredTo' => 'RHU TB Clinic',
                ],
                'classification' => [
                    'bacteriologicalStatus' => 'bacteriologically_confirmed',
                    'anatomicalSite' => 'pulmonary',
                    'extrapulmonarySite' => '',
                    'drugResistance' => 'drug_susceptible',
                    'registrationGroup' => 'new',
                ],
                'regimen' => [
                    'code' => '',
                    'description' => '2HRZE/4HR',
                    'weightKg' => '60',
                    'rows' => [
                        [
                            'dateStart' => '2026-07-10',
                            'drug4fdc' => '2',
                            'drug2fdc' => '',
                            'drugH' => '',
                            'drugR' => '',
                            'drugZ' => '',
                            'drugE' => '',
                            'strength' => '',
                            'unit' => 'tablet',
                        ],
                    ],
                ],
                'treatmentSupporter' => [
                    'locationOfTreatment' => 'facility',
                    'supporterName' => 'Nurse Cruz',
                    'supporterDesignation' => 'BHW',
                    'supporterType' => 'Health Worker',
                    'contactInfo' => '09171234567',
                    'datSupported' => true,
                    'scheduleOfTreatment' => 'Daily',
                ],
                'phases' => [
                    'intensiveStart' => '2026-07-10',
                    'intensiveEnd' => '2026-09-10',
                    'continuationStart' => '2026-09-11',
                    'continuationEnd' => '2026-12-11',
                ],
                'adverseEvents' => [
                    [
                        'dateOfAe' => '2026-07-15',
                        'specificAe' => 'Nausea',
                        'dateReportedToFda' => '2026-07-16',
                    ],
                ],
                'doseCalendar' => [
                    'adherencePercent' => 92,
                    'months' => [
                        [
                            'monthIndex' => 0,
                            'label' => 'Month 1',
                            'days' => array_fill(0, 31, ''),
                            'monthlyTotal' => 20,
                            'cumulativeDoses' => 20,
                            'monthlyPercent' => 92,
                            'weightKg' => '60',
                            'heightCm' => '165',
                        ],
                    ],
                ],
                // Final NTP treatment outcome (TbTreatmentCardForm EMPTY_TB_DATA.outcome).
                'outcome' => [
                    'status' => 'cured',
                    'date' => '2027-01-10',
                ],
            ],
            'referralForm' => [
                'urgencyLevel' => 'Routine',
                'dateOfReferral' => '2026-08-27',
                'timeOfReferral' => '11:00',
                'referringPractitioner' => 'Nurse Reyes',
                'chiefComplaint' => 'Fever and cough',
                'initialDiagnosis' => 'Upper respiratory tract infection',
                'initialActionsTaken' => 'Symptomatic treatment given',
                'reasonForReferral' => 'Needs further evaluation',
                'clinicalSummary' => 'Stable, ambulatory patient',
            ],
            'dispensedMedicines' => [
                [
                    'medicineId' => 1,
                    'quantity' => 2,
                ],
            ],
        ];
    }

    public function test_rhu_additional_concern_draft_fields_survive_sanitize_with_chief_complaint(): void
    {
        $service = new HealthRecordDraftPayloadService();
        $payload = [
            'consultationWorkflow' => 'rhu_itr_v1',
            'chiefComplaint' => 'Today RHU complaint',
            'summaryOfPresentIllness' => 'Started this morning',
            'showAdditionalConcern' => true,
            'additionalChiefComplaint' => 'Second concern',
            'additionalHistoryOfPresentIllness' => 'Since dawn',
            'rhuVisitId' => 19,
            'selectedPrograms' => [],
            'includeTb' => false,
            'rhuFollowUp' => false,
            'manageToBhc' => false,
            'diagnoses' => [],
            'followUpSchedules' => [],
            'bodyFindings' => [],
            'bodyFindingReassessments' => [],
            'carePlan' => ['continuedFollowUpTaskIds' => []],
            'familyPlanningData' => ['clientType' => '', 'methodUsed' => '', 'actionTaken' => ''],
            'immunizationData' => ['vaccineEntries' => []],
            'tbData' => null,
        ];

        $sanitized = $service->sanitize($payload);

        $this->assertSame('Today RHU complaint', $sanitized['chiefComplaint']);
        $this->assertTrue($sanitized['showAdditionalConcern']);
        $this->assertSame('Second concern', $sanitized['additionalChiefComplaint']);
        $this->assertSame('Since dawn', $sanitized['additionalHistoryOfPresentIllness']);
        $this->assertSame($sanitized, $service->sanitize($sanitized));
    }

    public function test_vital_signs_status_indicators_survive_bhc_and_rhu_drafts_and_reject_diagnoses(): void
    {
        $service = new HealthRecordDraftPayloadService();

        foreach (['bhc_general_v2', 'rhu_itr_v1'] as $workflow) {
            $payload = [
                'consultationWorkflow' => $workflow,
                'systolicBp' => '130',
                'diastolicBp' => '80',
                'pulse' => '80',
                'spo2' => '80',
                'temp' => '34',
                'fbs' => '80',
                'vitalSignsStatus' => [
                    'bloodPressure' => 'High',
                    'pulse' => 'Normal',
                    'spo2' => 'Low',
                    'temp' => 'Low',
                    'fbs' => 'Normal',
                ],
            ];
            $sanitized = $service->sanitize($payload);
            $this->assertSame($payload['vitalSignsStatus'], $sanitized['vitalSignsStatus']);
            $this->assertSame($sanitized, $service->sanitizeStored($sanitized));
        }

        // Pre-indicator saved drafts without vitalSignsStatus remain valid on read and write.
        $legacyDraft = ['consultationWorkflow' => 'bhc_general_v2', 'systolicBp' => '130', 'diastolicBp' => '80'];
        $this->assertSame($legacyDraft, $service->sanitizeStored($legacyDraft));

        $this->expectException(ValidationException::class);
        $service->sanitize([
            'consultationWorkflow' => 'bhc_general_v2',
            'vitalSignsStatus' => [
                'bloodPressure' => 'Hypertension',
                'pulse' => 'Normal',
                'spo2' => 'Normal',
                'temp' => 'Normal',
                'fbs' => 'Diabetes',
            ],
        ]);
    }
}
