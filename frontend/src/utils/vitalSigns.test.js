import test from "node:test";
import assert from "node:assert/strict";
import { calculateBmi } from "./bmi.js";
import {
  BP_PAIR_MESSAGE,
  BP_RANGE_MESSAGE,
  EMPTY_VITALS_REMINDER,
  HEIGHT_MESSAGE,
  PULSE_MESSAGE,
  SPO2_MESSAGE,
  TEMP_MESSAGE,
  VITAL_STATUS_PLACEHOLDER,
  WEIGHT_MESSAGE,
  areVitalSignsBlank,
  getBloodPressureStatus,
  getFbsStatus,
  getPulseStatus,
  getSpo2Status,
  getTemperatureStatus,
  getVitalSignsStatus,
  mergeVitalFieldErrors,
  restoreDraftVitalSigns,
  vitalSignsErrors,
} from "./vitalSigns.js";

const blank = {
  systolicBp: "",
  diastolicBp: "",
  pulse: "",
  spo2: "",
  temp: "",
  weight: "",
  height: "",
  fbs: "",
};

test("blank optional vitals are valid", () => {
  assert.deepEqual(vitalSignsErrors(), {});
  assert.deepEqual(vitalSignsErrors(blank), {});
  assert.deepEqual(vitalSignsErrors({ ...blank, pulse: "  ", temp: null, fbs: undefined }), {});
  assert.equal(areVitalSignsBlank(), true);
  assert.equal(areVitalSignsBlank(blank), true);
  assert.equal(areVitalSignsBlank({ ...blank, pulse: "72" }), false);
  assert.match(EMPTY_VITALS_REMINDER, /No vital signs were recorded/);
});

test("unusual-but-plausible values pass encoding ceilings", () => {
  assert.deepEqual(
    vitalSignsErrors({
      systolicBp: "60",
      diastolicBp: "30",
      pulse: "220",
      spo2: "0",
      temp: "42",
      weight: "0.5",
      height: "40",
      fbs: "1000",
    }),
    {},
  );
  assert.deepEqual(
    vitalSignsErrors({
      pulse: "0",
      spo2: "100",
      temp: "10",
      weight: "500",
      height: "250",
      fbs: "0",
    }),
    {},
  );
});

test("encoding errors reject impossible typed values", () => {
  assert.deepEqual(vitalSignsErrors({ temp: "123" }), { temp: TEMP_MESSAGE });
  assert.deepEqual(vitalSignsErrors({ temp: "-1" }), { temp: TEMP_MESSAGE });
  assert.deepEqual(vitalSignsErrors({ pulse: "3123" }), { pulse: PULSE_MESSAGE });
  assert.deepEqual(vitalSignsErrors({ spo2: "101" }), { spo2: SPO2_MESSAGE });
  assert.deepEqual(vitalSignsErrors({ weight: "0" }), { weight: WEIGHT_MESSAGE });
  assert.deepEqual(vitalSignsErrors({ weight: "501" }), { weight: WEIGHT_MESSAGE });
  assert.deepEqual(vitalSignsErrors({ height: "0" }), { height: HEIGHT_MESSAGE });
  assert.deepEqual(vitalSignsErrors({ height: "251" }), { height: HEIGHT_MESSAGE });
  assert.deepEqual(vitalSignsErrors({ systolicBp: "301", diastolicBp: "80" }), {
    systolicBp: BP_RANGE_MESSAGE,
  });
});

test("an incomplete blood-pressure pair is rejected", () => {
  assert.deepEqual(vitalSignsErrors({ systolicBp: "120" }), {
    bloodPressure: BP_PAIR_MESSAGE,
  });
  assert.deepEqual(vitalSignsErrors({ diastolicBp: "80" }), {
    bloodPressure: BP_PAIR_MESSAGE,
  });
  assert.deepEqual(vitalSignsErrors({ systolicBp: "120", diastolicBp: "80" }), {});
});

test("BMI is derived from this visit's height and weight only", () => {
  assert.equal(calculateBmi(70, 170).toFixed(1), "24.2");
  assert.equal(calculateBmi("", 170), null);
  assert.equal(calculateBmi(70, ""), null);
  assert.equal(calculateBmi("abc", 170), null);
});

test("blur reveals a field error and a change to valid clears it", () => {
  const shown = mergeVitalFieldErrors({}, vitalSignsErrors({ pulse: "3123" }), "pulse", {
    reveal: true,
  });
  assert.deepEqual(shown, { pulse: PULSE_MESSAGE });
  const hidden = mergeVitalFieldErrors({}, vitalSignsErrors({ pulse: "3123" }), "pulse", {
    reveal: false,
  });
  assert.deepEqual(hidden, {});
  const cleared = mergeVitalFieldErrors(shown, vitalSignsErrors({ pulse: "88" }), "pulse");
  assert.deepEqual(cleared, {});
});

test("blood pressure status evaluates only plausible pairs and respects Low -> High -> Normal order", () => {
  assert.equal(VITAL_STATUS_PLACEHOLDER, "--");
  assert.equal(getBloodPressureStatus("", ""), "");
  assert.equal(getBloodPressureStatus("120", ""), "");
  assert.equal(getBloodPressureStatus("", "80"), "");
  assert.equal(getBloodPressureStatus("39", "60"), "");
  assert.equal(getBloodPressureStatus("120", "29"), "");
  assert.equal(getBloodPressureStatus("12", "8"), "");

  // Low (< 90 systolic OR < 60 diastolic) takes precedence over High
  assert.equal(getBloodPressureStatus("40", "30"), "Low");
  assert.equal(getBloodPressureStatus("89", "70"), "Low");
  assert.equal(getBloodPressureStatus("110", "59"), "Low");
  assert.equal(getBloodPressureStatus("130", "55"), "Low");
  assert.equal(getBloodPressureStatus("85", "85"), "Low");

  // High (>= 120 systolic OR >= 80 diastolic)
  assert.equal(getBloodPressureStatus("120", "70"), "High");
  assert.equal(getBloodPressureStatus("115", "80"), "High");
  assert.equal(getBloodPressureStatus("130", "80"), "High");

  // Normal (90-119 systolic AND 60-79 diastolic)
  assert.equal(getBloodPressureStatus("90", "60"), "Normal");
  assert.equal(getBloodPressureStatus("110", "70"), "Normal");
  assert.equal(getBloodPressureStatus("119", "79"), "Normal");
});

test("pulse rate status evaluates at >= 20 bpm into Low, Normal, or High", () => {
  assert.equal(getPulseStatus(""), "");
  assert.equal(getPulseStatus("8"), "");
  assert.equal(getPulseStatus("19"), "");
  assert.equal(getPulseStatus("20"), "Low");
  assert.equal(getPulseStatus("59"), "Low");
  assert.equal(getPulseStatus("60"), "Normal");
  assert.equal(getPulseStatus("80"), "Normal");
  assert.equal(getPulseStatus("100"), "Normal");
  assert.equal(getPulseStatus("101"), "High");
  assert.equal(getPulseStatus("125"), "High");
});

test("SpO2 status evaluates between 50 and 100% into Low or Normal with no High state", () => {
  assert.equal(getSpo2Status(""), "");
  assert.equal(getSpo2Status("9"), "");
  assert.equal(getSpo2Status("49"), "");
  assert.equal(getSpo2Status("101"), "");
  assert.equal(getSpo2Status("50"), "Low");
  assert.equal(getSpo2Status("80"), "Low");
  assert.equal(getSpo2Status("94.9"), "Low");
  assert.equal(getSpo2Status("95"), "Normal");
  assert.equal(getSpo2Status("98"), "Normal");
  assert.equal(getSpo2Status("100"), "Normal");
});

test("temperature status evaluates at >= 30°C into Low, Normal, or High", () => {
  assert.equal(getTemperatureStatus(""), "");
  assert.equal(getTemperatureStatus("3"), "");
  assert.equal(getTemperatureStatus("29.9"), "");
  assert.equal(getTemperatureStatus("30"), "Low");
  assert.equal(getTemperatureStatus("34"), "Low");
  assert.equal(getTemperatureStatus("36.4"), "Low");
  assert.equal(getTemperatureStatus("36.5"), "Normal");
  assert.equal(getTemperatureStatus("37.0"), "Normal");
  assert.equal(getTemperatureStatus("37.5"), "Normal");
  assert.equal(getTemperatureStatus("37.6"), "High");
  assert.equal(getTemperatureStatus("39.0"), "High");
});

test("FBS status evaluates at >= 20 mg/dL into Low, Normal, or High without diagnostic labels", () => {
  assert.equal(getFbsStatus(""), "");
  assert.equal(getFbsStatus("8"), "");
  assert.equal(getFbsStatus("19"), "");
  assert.equal(getFbsStatus("20"), "Low");
  assert.equal(getFbsStatus("69"), "Low");
  assert.equal(getFbsStatus("70"), "Normal");
  assert.equal(getFbsStatus("80"), "Normal");
  assert.equal(getFbsStatus("99"), "Normal");
  assert.equal(getFbsStatus("99.5"), "Normal");
  assert.equal(getFbsStatus("100"), "High");
  assert.equal(getFbsStatus("126"), "High");
});

test("getVitalSignsStatus and restoreDraftVitalSigns adapt saved BHC and RHU drafts", () => {
  const preIndicatorDraft = {
    systolicBp: 130,
    diastolicBp: 80,
    pulse: 80,
    spo2: 80,
    temperature: 34,
    weight: 78,
    height: 175,
    fbs: 80,
  };
  const restored = restoreDraftVitalSigns(preIndicatorDraft);
  assert.deepEqual(restored, {
    systolicBp: "130",
    diastolicBp: "80",
    temp: "34",
    pulse: "80",
    spo2: "80",
    weight: "78",
    height: "175",
    fbs: "80",
    vitalSignsStatus: {
      bloodPressure: "High",
      pulse: "Normal",
      spo2: "Low",
      temp: "Low",
      fbs: "Normal",
    },
  });

  // Zero or incomplete draft fields stay preserved as strings while status stays blank
  const zeroFbsDraft = restoreDraftVitalSigns({ fbs: 0, systolicBp: "120" });
  assert.equal(zeroFbsDraft.fbs, "0");
  assert.equal(zeroFbsDraft.systolicBp, "120");
  assert.deepEqual(zeroFbsDraft.vitalSignsStatus, {
    bloodPressure: "",
    pulse: "",
    spo2: "",
    temp: "",
    fbs: "",
  });

  for (const label of Object.values(getVitalSignsStatus(preIndicatorDraft))) {
    assert.doesNotMatch(label, /Hypertension|Diabetes/i);
  }
});
