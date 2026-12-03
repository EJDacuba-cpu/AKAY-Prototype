<?php

namespace Tests\Unit\Services;

use App\Services\VitalSigns;
use PHPUnit\Framework\TestCase;

class VitalSignsTest extends TestCase
{
    public function test_blank_optional_vitals_are_valid(): void
    {
        $this->assertSame([], VitalSigns::errors([]));
        $this->assertSame([], VitalSigns::errors(['vital_signs' => []]));
        $this->assertSame([], VitalSigns::errors(['vital_signs' => [
            'systolicBp' => '',
            'diastolicBp' => null,
            'pulse' => '  ',
            'temperature' => '',
        ]]));
    }

    public function test_unusual_clinical_values_pass_encoding_ceilings(): void
    {
        $this->assertSame([], VitalSigns::errors(['vital_signs' => [
            'systolicBp' => 60,
            'diastolicBp' => 30,
            'pulse' => 220,
            'spo2' => 0,
            'temperature' => 42,
            'weight' => 0.5,
            'height' => 40,
            'fbs' => 1000,
        ]]));
    }

    public function test_encoding_errors_reject_impossible_typed_values(): void
    {
        $this->assertSame(
            ['vital_signs.temperature' => VitalSigns::TEMP_MESSAGE],
            VitalSigns::errors(['vital_signs' => ['temperature' => 123]])
        );
        $this->assertSame(
            ['vital_signs.pulse' => VitalSigns::PULSE_MESSAGE],
            VitalSigns::errors(['vital_signs' => ['pulse' => 3123]])
        );
        $this->assertSame(
            ['vital_signs.weight' => VitalSigns::WEIGHT_MESSAGE],
            VitalSigns::errors(['vital_signs' => ['weight' => 0]])
        );
        $this->assertSame(
            ['vital_signs.height' => VitalSigns::HEIGHT_MESSAGE],
            VitalSigns::errors(['vital_signs' => ['height' => 251]])
        );
    }

    public function test_an_incomplete_blood_pressure_pair_is_rejected(): void
    {
        $this->assertSame(
            [
                'vital_signs.systolicBp' => VitalSigns::BP_PAIR_MESSAGE,
                'vital_signs.diastolicBp' => VitalSigns::BP_PAIR_MESSAGE,
            ],
            VitalSigns::errors(['vital_signs' => ['systolicBp' => 120]])
        );
        $this->assertSame([], VitalSigns::errors(['vital_signs' => [
            'systolicBp' => 120,
            'diastolicBp' => 80,
        ]]));
    }

    public function test_screening_statuses_follow_adult_triage_thresholds_and_order(): void
    {
        $this->assertSame('', VitalSigns::bloodPressureStatus('', ''));
        $this->assertSame('', VitalSigns::bloodPressureStatus('39', '60'));
        $this->assertSame('', VitalSigns::bloodPressureStatus('120', '29'));
        $this->assertSame('Low', VitalSigns::bloodPressureStatus('89', '70'));
        $this->assertSame('Low', VitalSigns::bloodPressureStatus('130', '55'));
        $this->assertSame('High', VitalSigns::bloodPressureStatus('120', '70'));
        $this->assertSame('High', VitalSigns::bloodPressureStatus('115', '80'));
        $this->assertSame('Normal', VitalSigns::bloodPressureStatus('115', '75'));

        $this->assertSame('', VitalSigns::pulseStatus('19'));
        $this->assertSame('Low', VitalSigns::pulseStatus('59'));
        $this->assertSame('Normal', VitalSigns::pulseStatus('80'));
        $this->assertSame('High', VitalSigns::pulseStatus('101'));

        $this->assertSame('', VitalSigns::spo2Status('49'));
        $this->assertSame('', VitalSigns::spo2Status('101'));
        $this->assertSame('Low', VitalSigns::spo2Status('94'));
        $this->assertSame('Normal', VitalSigns::spo2Status('98'));

        $this->assertSame('', VitalSigns::temperatureStatus('29.9'));
        $this->assertSame('Low', VitalSigns::temperatureStatus('36.4'));
        $this->assertSame('Normal', VitalSigns::temperatureStatus('37.0'));
        $this->assertSame('High', VitalSigns::temperatureStatus('37.6'));

        $this->assertSame('', VitalSigns::fbsStatus('19'));
        $this->assertSame('Low', VitalSigns::fbsStatus('69'));
        $this->assertSame('Normal', VitalSigns::fbsStatus('99'));
        $this->assertSame('High', VitalSigns::fbsStatus('100'));

        $this->assertSame([
            'bloodPressure' => 'High',
            'pulse' => 'Normal',
            'spo2' => 'Low',
            'temp' => 'Low',
            'fbs' => 'Normal',
        ], VitalSigns::statuses([
            'systolicBp' => '130',
            'diastolicBp' => '80',
            'pulse' => '80',
            'spo2' => '80',
            'temp' => '34',
            'fbs' => '80',
        ]));
    }
}
