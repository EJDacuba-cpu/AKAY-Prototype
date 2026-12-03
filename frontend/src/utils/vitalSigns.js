/**
 * Optional vital-sign encoding checks and non-diagnostic screening status
 * indicators shared by the BHC and RHU Physical Examination steps, consultation
 * drafts, and official health-record saves.
 *
 * Blank stays valid. Encoding bounds are unit ceilings; status indicators output
 * strictly Low, Normal, or High (never disease diagnoses).
 */
import { validateFbs } from "./fbs.js";

export const VITAL_STATUS_LOW = "Low";
export const VITAL_STATUS_NORMAL = "Normal";
export const VITAL_STATUS_HIGH = "High";
export const VITAL_STATUS_PLACEHOLDER = "--";
export const VITAL_STATUS_VALUES = Object.freeze([
  VITAL_STATUS_LOW,
  VITAL_STATUS_NORMAL,
  VITAL_STATUS_HIGH,
]);
export const SPO2_STATUS_VALUES = Object.freeze([
  VITAL_STATUS_LOW,
  VITAL_STATUS_NORMAL,
]);

export const BP_PAIR_MESSAGE = "Enter both systolic and diastolic blood pressure.";
export const BP_RANGE_MESSAGE = "Enter a blood pressure between 0 and 300 mmHg.";
export const PULSE_MESSAGE = "Enter a pulse rate between 0 and 350 bpm.";
export const SPO2_MESSAGE = "Enter an SpO₂ between 0 and 100%.";
export const TEMP_MESSAGE = "Enter a temperature between 10 and 50°C.";
export const WEIGHT_MESSAGE = "Enter a weight greater than 0 and at most 500 kg.";
export const HEIGHT_MESSAGE = "Enter a height greater than 0 and at most 250 cm.";
export const EMPTY_VITALS_REMINDER = "No vital signs were recorded for this visit.";

export const VITAL_ERROR_KEYS = [
  "systolicBp",
  "diastolicBp",
  "bloodPressure",
  "pulse",
  "spo2",
  "temp",
  "weight",
  "height",
  "fbs",
  "vital_signs.fbs",
];

const VITAL_FIELDS = [
  "systolicBp",
  "diastolicBp",
  "pulse",
  "spo2",
  "temp",
  "weight",
  "height",
  "fbs",
];

export function isVitalFilled(value) {
  return String(value ?? "").trim() !== "";
}

function parseNumber(value) {
  const text = String(value ?? "").trim();
  if (text === "") return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : Number.NaN;
}

function rangeError(value, { min, max, exclusiveMin = false, message }) {
  if (!isVitalFilled(value)) return "";
  const number = parseNumber(value);
  if (!Number.isFinite(number)) return message;
  if (exclusiveMin ? !(number > min) : number < min) return message;
  if (number > max) return message;
  return "";
}

function bloodPressureError(value) {
  return rangeError(value, { min: 0, max: 300, message: BP_RANGE_MESSAGE });
}

/** True when every optional vital (including FBS) is blank. */
export function areVitalSignsBlank(vitals = {}) {
  return !VITAL_FIELDS.some((field) => isVitalFilled(vitals[field]));
}

export function relatedVitalErrorKeys(field) {
  if (field === "systolicBp" || field === "diastolicBp" || field === "bloodPressure") {
    return ["systolicBp", "diastolicBp", "bloodPressure"];
  }
  if (field === "fbs" || field === "vital_signs.fbs") return ["fbs", "vital_signs.fbs"];
  return [field];
}

/**
 * Merge one field's encoding errors: clear when valid; show a new error only
 * on blur (`reveal`) or when that field already has a message.
 */
export function mergeVitalFieldErrors(current, nextErrors, field, { reveal = false } = {}) {
  const next = { ...current };
  for (const key of relatedVitalErrorKeys(field)) {
    if (nextErrors[key]) {
      if (reveal || next[key]) next[key] = nextErrors[key];
    } else {
      delete next[key];
    }
  }
  return next;
}

/**
 * Blocking errors for filled-but-invalid measurements. Empty when every
 * field is blank or within its encoding bounds.
 *
 * @returns {Record<string, string>}
 */
export function vitalSignsErrors({
  systolicBp = "",
  diastolicBp = "",
  pulse = "",
  spo2 = "",
  temp = "",
  weight = "",
  height = "",
  fbs = "",
} = {}) {
  const errors = {};
  const sysFilled = isVitalFilled(systolicBp);
  const diaFilled = isVitalFilled(diastolicBp);

  if (sysFilled !== diaFilled) {
    errors.bloodPressure = BP_PAIR_MESSAGE;
  }

  const systolicError = bloodPressureError(systolicBp);
  if (systolicError) errors.systolicBp = systolicError;
  const diastolicError = bloodPressureError(diastolicBp);
  if (diastolicError) errors.diastolicBp = diastolicError;

  const pulseError = rangeError(pulse, { min: 0, max: 350, message: PULSE_MESSAGE });
  if (pulseError) errors.pulse = pulseError;
  const spo2Error = rangeError(spo2, { min: 0, max: 100, message: SPO2_MESSAGE });
  if (spo2Error) errors.spo2 = spo2Error;
  const tempError = rangeError(temp, { min: 10, max: 50, message: TEMP_MESSAGE });
  if (tempError) errors.temp = tempError;
  const weightError = rangeError(weight, {
    min: 0,
    max: 500,
    exclusiveMin: true,
    message: WEIGHT_MESSAGE,
  });
  if (weightError) errors.weight = weightError;
  const heightError = rangeError(height, {
    min: 0,
    max: 250,
    exclusiveMin: true,
    message: HEIGHT_MESSAGE,
  });
  if (heightError) errors.height = heightError;

  const fbsError = validateFbs(fbs);
  if (fbsError) errors.fbs = fbsError;

  return errors;
}

/**
 * Screening/triage indicator for adult Blood Pressure (mmHg).
 * Evaluates only once plausible numbers are entered (systolic >= 40 and diastolic >= 30).
 */
export function getBloodPressureStatus(systolicBp, diastolicBp) {
  const systolic = parseNumber(systolicBp);
  const diastolic = parseNumber(diastolicBp);
  if (
    !Number.isFinite(systolic) ||
    !Number.isFinite(diastolic) ||
    systolic < 40 ||
    diastolic < 30
  ) {
    return "";
  }
  if (systolic < 90 || diastolic < 60) return VITAL_STATUS_LOW;
  if (systolic >= 120 || diastolic >= 80) return VITAL_STATUS_HIGH;
  return VITAL_STATUS_NORMAL;
}

/**
 * Screening/triage indicator for adult Pulse Rate (bpm).
 * Evaluates only when pulse >= 20.
 */
export function getPulseStatus(pulse) {
  const value = parseNumber(pulse);
  if (!Number.isFinite(value) || value < 20) return "";
  if (value < 60) return VITAL_STATUS_LOW;
  if (value <= 100) return VITAL_STATUS_NORMAL;
  return VITAL_STATUS_HIGH;
}

/**
 * Screening/triage indicator for Oxygen Saturation / SpO2 (%).
 * Evaluates only when 50 <= spo2 <= 100. No "High" state exists for SpO2.
 */
export function getSpo2Status(spo2) {
  const value = parseNumber(spo2);
  if (!Number.isFinite(value) || value < 50 || value > 100) return "";
  if (value < 95) return VITAL_STATUS_LOW;
  return VITAL_STATUS_NORMAL;
}

/**
 * Screening/triage indicator for adult Temperature (°C).
 * Evaluates only when temperature >= 30.
 */
export function getTemperatureStatus(temperature) {
  const value = parseNumber(temperature);
  if (!Number.isFinite(value) || value < 30) return "";
  if (value < 36.5) return VITAL_STATUS_LOW;
  if (value <= 37.5) return VITAL_STATUS_NORMAL;
  return VITAL_STATUS_HIGH;
}

/**
 * Screening/triage indicator for Fasting Blood Sugar / FBS (mg/dL).
 * Evaluates only when fbs >= 20.
 */
export function getFbsStatus(fbs) {
  const value = parseNumber(fbs);
  if (!Number.isFinite(value) || value < 20) return "";
  if (value < 70) return VITAL_STATUS_LOW;
  if (value < 100) return VITAL_STATUS_NORMAL;
  return VITAL_STATUS_HIGH;
}

/**
 * Computes all five vital sign screening indicators from a vital signs map.
 * Accepts both draft keys (`temp`, `systolicBp`) and record keys (`temperature`, `systolic_bp`).
 */
export function getVitalSignsStatus(vitals = {}) {
  const source = vitals && typeof vitals === "object" ? vitals : {};
  return {
    bloodPressure: getBloodPressureStatus(
      source.systolicBp ?? source.systolic_bp,
      source.diastolicBp ?? source.diastolic_bp,
    ),
    pulse: getPulseStatus(source.pulse),
    spo2: getSpo2Status(source.spo2),
    temp: getTemperatureStatus(source.temp ?? source.temperature),
    fbs: getFbsStatus(source.fbs),
  };
}

function toDraftInputString(value) {
  return value === undefined || value === null ? "" : String(value);
}

/**
 * Restores vital-sign input strings and derived status indicators from any
 * saved BHC or RHU consultation draft payload (including pre-indicator drafts,
 * numeric values such as 0, or nested/legacy vital keys).
 */
export function restoreDraftVitalSigns(payload = {}) {
  const source = payload && typeof payload === "object" ? payload : {};
  const nested =
    source.vitalSigns && typeof source.vitalSigns === "object"
      ? source.vitalSigns
      : source.vital_signs && typeof source.vital_signs === "object"
        ? source.vital_signs
        : {};

  const systolicBp = toDraftInputString(
    source.systolicBp ?? nested.systolicBp ?? nested.systolic_bp,
  );
  const diastolicBp = toDraftInputString(
    source.diastolicBp ?? nested.diastolicBp ?? nested.diastolic_bp,
  );
  const temp = toDraftInputString(
    source.temp ?? source.temperature ?? nested.temperature ?? nested.temp,
  );
  const pulse = toDraftInputString(source.pulse ?? nested.pulse);
  const spo2 = toDraftInputString(source.spo2 ?? nested.spo2);
  const weight = toDraftInputString(source.weight ?? nested.weight);
  const height = toDraftInputString(source.height ?? nested.height);
  const fbs = toDraftInputString(source.fbs ?? nested.fbs);

  return {
    systolicBp,
    diastolicBp,
    temp,
    pulse,
    spo2,
    weight,
    height,
    fbs,
    vitalSignsStatus: getVitalSignsStatus({
      systolicBp,
      diastolicBp,
      pulse,
      spo2,
      temp,
      fbs,
    }),
  };
}
