import { apiRequest, unwrapData, unwrapList } from "./apiClient";
import { formatReferralStatus } from "../utils/formatters";
import {
  getReferralAttention,
  normalizeAttention,
} from "../utils/referralAttention";
import { refreshNotifications } from "./notificationService";
import { queryKeys } from "../utils/queryKeys";
import { arrivalToReferral } from "../utils/referralArrival";
import { fetchAllReportPages } from "./reportingLists";
// Re-exported so existing call sites keep importing gate helpers from the
// referral service, while the contract itself stays dependency-free.
export { isNoProviderAvailableError } from "../utils/referralGateErrors";

export function normalizeReferralStatus(status) {
  const original = String(status || "").trim();
  if (!original) return "Pending";

  const raw = original.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (raw === "pending") return "Pending";
  if (["received", "for monitoring"].includes(raw)) return "Received";
  if (raw === "no show") return "No-Show";
  if (["completed", "complete", "done"].includes(raw)) return "Completed";
  return original;
}

export function isReferralWorkflowConflict(error = {}) {
  return Number(error.status) === 409;
}

export async function refreshReferralWorkflowData(queryClient, trackingId = "") {
  const invalidations = [
    queryClient.invalidateQueries({ queryKey: queryKeys.referrals("bhc") }),
    queryClient.invalidateQueries({ queryKey: queryKeys.referrals("rhu") }),
    queryClient.invalidateQueries({ queryKey: queryKeys.incomingReferrals("rhu") }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary("bhc") }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary("rhu") }),
    queryClient.invalidateQueries({ queryKey: queryKeys.patients("rhu") }),
    queryClient.invalidateQueries({ queryKey: ["patient-details", "rhu"] }),
    queryClient.invalidateQueries({ queryKey: ["referral-details", "rhu"] }),
    queryClient.invalidateQueries({ queryKey: queryKeys.rhuVisits() }),
  ];

  if (trackingId) {
    invalidations.push(
      queryClient.invalidateQueries({
        queryKey: queryKeys.referralDetails("bhc", trackingId),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.referralDetails("rhu", trackingId),
      }),
    );
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("akay:referrals-updated"));
    window.dispatchEvent(new CustomEvent("akay:rhu-referrals-updated"));
  }

  await Promise.allSettled(invalidations);
  void refreshNotifications({ force: true, maxAgeMs: 0, soundEligible: false });
}

function normalizeReferral(referral = {}) {
  const patient = referral.patient || {};
  const healthRecord = referral.health_record || referral.healthRecord || {};
  const bhc = referral.barangay_health_center || referral.barangayHealthCenter || {};
  const rhu = referral.rural_health_unit || referral.ruralHealthUnit || {};

  return {
    ...referral,
    id: referral.id ? String(referral.id) : "",
    trackingId: referral.tracking_id || referral.trackingId || "",
    clientSubmissionId:
      referral.client_submission_id || referral.clientSubmissionId || "",
    patientId: referral.patient_id ? String(referral.patient_id) : referral.patientId || "",
    healthRecordId: referral.health_record_id
      ? String(referral.health_record_id)
      : healthRecord.id
        ? String(healthRecord.id)
        : referral.healthRecordId || referral.recordId || "",
    healthRecord,
    patient,
    patientName:
      patient.full_name ||
      patient.fullName ||
      patient.name ||
      referral.patientName ||
      referral.patient_name ||
      [patient.first_name, patient.middle_name, patient.last_name]
        .filter(Boolean)
        .join(" "),
    patientContact:
      patient.contact_number ||
      patient.contactNumber ||
      patient.contact ||
      referral.patient_contact ||
      referral.patientContact ||
      referral.contactNumber ||
      referral.contact ||
      "",
    ageSex:
      referral.ageSex ||
      referral.age_sex ||
      patient.ageSex ||
      [patient.age || referral.age, patient.sex || referral.sex]
        .filter(Boolean)
        .join(" / "),
    birthDate:
      referral.birthDate ||
      referral.birth_date ||
      patient.birthDate ||
      patient.birth_date ||
      patient.birthdate ||
      "",
    address:
      referral.patientAddress ||
      referral.patient_address ||
      patient.address ||
      patient.streetAddress ||
      [patient.street_address, patient.barangay, patient.municipality]
        .filter(Boolean)
        .join(", "),
    barangay: referral.barangay || referral.patientBarangay || patient.barangay || "",
    referringHci: bhc.name || referral.referringHci || "",
    receivingFacility: rhu.name || referral.receivingFacility || "",
    barangayHealthCenterId: referral.barangay_health_center_id || bhc.id || "",
    ruralHealthUnitId: referral.rural_health_unit_id || rhu.id || "",
    category: referral.referral_category || referral.category || "",
    referralCategory: referral.referral_category || referral.referralCategory || "",
    urgencyLevel: getReferralAttention(referral),
    reasonForReferral: referral.reason_for_referral || referral.reasonForReferral || "",
    chiefComplaint: referral.chief_complaint || referral.chiefComplaint || "",
    initialDiagnosis: referral.initial_diagnosis || referral.initialDiagnosis || "",
    initialActionsTaken: referral.initial_action_taken || referral.initialActionsTaken || "",
    referringPractitioner:
      referral.referring_practitioner || referral.referringPractitioner || "",
    availabilitySnapshot:
      referral.availability_snapshot || referral.availabilitySnapshot || null,
    rescheduledTo: referral.rescheduled_to || referral.rescheduledTo || "",
    rescheduleReason:
      referral.reschedule_reason || referral.rescheduleReason || "",
    rescheduledAt: referral.rescheduled_at || referral.rescheduledAt || "",
    referralDateTime: referral.referral_datetime || referral.referralDateTime || "",
    date: referral.referral_datetime?.slice?.(0, 10) || referral.date || "",
    status: normalizeReferralStatus(referral.status),
    statusDisplay: formatReferralStatus(referral.status),
    feedback: referral.feedback || null,
    statusHistory: referral.updates || referral.statusHistory || [],
    createdAt: referral.created_at || referral.createdAt || "",
    updatedAt: referral.updated_at || referral.updatedAt || "",
  };
}

function toPayload(referral = {}) {
  return {
    client_submission_id:
      referral.clientSubmissionId || referral.client_submission_id || null,
    patient_id: referral.patientId || referral.patient_id,
    rural_health_unit_id: referral.ruralHealthUnitId || referral.rural_health_unit_id || null,
    health_record_id:
      referral.healthRecordId || referral.health_record_id || referral.recordId || null,
    referral_category: referral.referralCategory || referral.category || null,
    urgency_level: normalizeAttention(referral.urgencyLevel),
    reason_for_referral: referral.reasonForReferral || referral.reason || "",
    chief_complaint: referral.chiefComplaint || null,
    initial_diagnosis: referral.initialDiagnosis || referral.diagnosis || null,
    initial_action_taken:
      referral.initialActionsTaken || referral.initialActionTaken || referral.medication || null,
    referring_practitioner: referral.referringPractitioner || null,
    referral_datetime:
      referral.referralDateTime ||
      (referral.referralDate
        ? `${referral.referralDate} ${referral.referralTime || "00:00"}`
        : null),
    remarks: referral.remarks || null,
    // Set only when this submission resumes a DOC-14 blocked attempt
    // (referral_holds); resolves that hold server-side on success.
    resume_hold_id: referral.resumeHoldId || null,
  };
}

export async function getReferralDestination() {
  const response = await apiRequest("/referral-routing");
  const data = unwrapData(response) || {};
  const bhc =
    data.referring_barangay_health_center ||
    data.referringBarangayHealthCenter ||
    {};
  const rhu =
    data.receiving_rural_health_unit || data.receivingRuralHealthUnit || {};

  return {
    referringBarangayHealthCenter: {
      ...bhc,
      id: bhc.id ? String(bhc.id) : "",
      name: bhc.name || "",
    },
    destinations: data.destinations || [],
    receivingRuralHealthUnit: {
      ...rhu,
      id: rhu.id ? String(rhu.id) : "",
      name: rhu.name || "",
    },
  };
}


async function listReferrals(params = {}) {
  const query = new URLSearchParams(
    Object.entries(params).filter(([, value]) => value !== undefined && value !== ""),
  );
  const response = await apiRequest(`/referrals${query.size ? `?${query}` : ""}`);
  return unwrapList(response).map(normalizeReferral);
}

async function listIncomingReferrals(params = {}) {
  const query = new URLSearchParams(
    Object.entries(params).filter(([, value]) => value !== undefined && value !== ""),
  );
  const response = await apiRequest(`/incoming-referrals${query.size ? `?${query}` : ""}`);
  return unwrapList(response).map(normalizeReferral);
}

export function saveReferrals(referrals) {
  return Array.isArray(referrals) ? referrals.map(normalizeReferral) : [];
}

export async function getReferrals() {
  return listReferrals();
}

export async function getAllReferrals(params = {}) {
  return fetchAllReportPages("/referrals", { params, mapItem: normalizeReferral });
}

export async function getIncomingReferrals(params = {}) {
  return listIncomingReferrals(params);
}

export async function getReferralById(referralId) {
  const response = await apiRequest(`/referrals/${referralId}`);
  return normalizeReferral(unwrapData(response));
}

export async function getReferralByTrackingId(trackingId) {
  const resolution = await resolveReferralTrackingId(trackingId);
  return getReferralById(resolution.referralId);
}

export async function resolveReferralTrackingId(trackingId) {
  const response = await apiRequest("/referrals/tracking/resolve", {
    method: "POST",
    body: { tracking_id: String(trackingId || "").trim() },
  });
  const data = unwrapData(response) || {};

  return {
    referralId: String(data.referral_id || data.referralId || ""),
    trackingId: data.tracking_id || data.trackingId || "",
    status: data.status || "",
    displayUrl: data.display_url || data.displayUrl || "",
    arrival: data.arrival || null,
  };
}

export async function resolveReferralQrToken(token) {
  const response = await apiRequest("/referrals/qr/resolve", {
    method: "POST",
    body: { token },
  });
  const data = unwrapData(response) || {};

  return {
    referralId: String(data.referral_id || data.referralId || ""),
    trackingId: data.tracking_id || data.trackingId || "",
    status: data.status || "",
    displayUrl: data.display_url || data.displayUrl || "",
    arrival: data.arrival || null,
  };
}

export async function getReferralQrPayload(referralId) {
  const response = await apiRequest(`/referrals/${referralId}/qr`);
  const data = unwrapData(response) || {};
  return data.qr_value || data.qrValue || "";
}

export async function regenerateReferralQrPayload(referralId) {
  const response = await apiRequest(`/referrals/${referralId}/qr/regenerate`, {
    method: "POST",
  });
  const data = unwrapData(response) || {};
  return data.qr_value || data.qrValue || "";
}

export async function getReferralByRouteParam(routeParam) {
  const decoded = decodeURIComponent(String(routeParam || "").trim());
  if (!decoded) return null;

  if (/^\d+$/.test(decoded)) {
    return getReferralById(decoded);
  }

  return getReferralByTrackingId(decoded);
}

/**
 * RHU receiving desk: intake staff get the arrival summary; clinical staff
 * still resolve the referral but the page only renders identity fields.
 */
export async function getReferralArrivalWorkspace(routeParam) {
  const decoded = decodeURIComponent(String(routeParam || "").trim());
  if (!decoded) return null;

  if (/^\d+$/.test(decoded)) {
    return getReferralById(decoded);
  }

  const resolution = await resolveReferralTrackingId(decoded);
  if (resolution.arrival) {
    return arrivalToReferral(resolution.arrival);
  }
  if (!resolution.referralId) return null;
  return getReferralById(resolution.referralId);
}

export async function getReferralsByPatient(patient) {
  const patientId = patient?.id || patient?.patientId || patient;
  const referrals = await listReferrals(patientId ? { patient_id: patientId } : {});
  return referrals.filter((referral) => String(referral.patientId) === String(patientId));
}

export async function hasActiveReferralForPatient(patient) {
  const referrals = await getReferralsByPatient(patient);
  return referrals.some((referral) =>
    ["Pending", "Received"].includes(referral.status),
  );
}

export async function getReferralByHealthRecordId(recordId) {
  const referrals = await listReferrals();
  return referrals.find((referral) => String(referral.healthRecordId) === String(recordId)) || null;
}

export async function createReferral(referralData) {
  const response = await apiRequest("/referrals", {
    method: "POST",
    body: toPayload(referralData),
  });
  return normalizeReferral(unwrapData(response));
}

export async function updateReferralStatus(referralId, status, changes = {}) {
  const response = await apiRequest(`/referrals/${referralId}/status`, {
    method: "PATCH",
    body: { status: normalizeReferralStatus(status), remarks: changes.remarks || null },
  });
  const data = unwrapData(response);
  // Intake without Health Records is sent who arrived, not the referral.
  return data?.arrival ? arrivalToReferral(data.arrival) : normalizeReferral(data);
}

/**
 * D-1 FINAL - record a new intended visit date on a No-Show referral.
 *
 * The referral deliberately REMAINS No-Show: this is an attribute write, not a
 * status transition. The server rejects any referral that is not No-Show, and
 * rejects a missing or past date (DOC-14b - there is no default).
 */
export async function rescheduleReferral(referralId, { rescheduledTo, reason } = {}) {
  const response = await apiRequest(`/referrals/${referralId}/reschedule`, {
    method: "POST",
    body: {
      rescheduled_to: rescheduledTo,
      reschedule_reason: reason || null,
    },
  });
  return normalizeReferral(unwrapData(response));
}

export async function updateReferralByTrackingId(trackingId, changes) {
  const referral = await getReferralByTrackingId(trackingId);
  const nextChanges = typeof changes === "function" ? changes(referral) : changes;

  if (nextChanges?.status) {
    return updateReferralStatus(referral.id, nextChanges.status, nextChanges);
  }

  return referral;
}

export async function submitReturnSlip(trackingId, feedbackData = {}) {
  const referral = await getReferralByTrackingId(trackingId);
  const response = await apiRequest("/feedback", {
    method: "POST",
    body: {
      referral_id: referral.id,
      received_at: feedbackData.receivedAt || feedbackData.received_at || null,
      rhu_diagnosis:
        feedbackData.rhuDiagnosis || feedbackData.diagnosis || feedbackData.rhu_diagnosis || "RHU feedback submitted",
      action_taken: feedbackData.actionTaken || feedbackData.action_taken || null,
      treatment_notes:
        feedbackData.treatmentNotes || feedbackData.treatment_management_notes || null,
      recommendation: feedbackData.recommendation || null,
      receiving_practitioner:
        feedbackData.receivingPractitioner || feedbackData.receiving_practitioner || null,
      remarks: feedbackData.remarks || null,
      // RHU-confirmed condition statuses; absent when nothing was confirmed.
      ...(feedbackData.conditionConfirmations?.length
        ? { condition_confirmations: feedbackData.conditionConfirmations }
        : {}),
      // RHU review of legacy BHC monitorings (corrected or discontinued); applied before the confirmations.
      ...(feedbackData.legacyMonitoringDiscontinuations?.length
        ? { legacy_monitoring_discontinuations: feedbackData.legacyMonitoringDiscontinuations }
        : {}),
    },
  });

  return normalizeReferral(unwrapData(response)?.referral || { ...referral, status: "Completed" });
}

export async function autoMarkNoShowReferrals() {
  return getReferrals();
}

export default {
  getReferrals,
  getIncomingReferrals,
  getReferralById,
  getReferralByTrackingId,
  getReferralByRouteParam,
  getReferralArrivalWorkspace,
  resolveReferralTrackingId,
  resolveReferralQrToken,
  getReferralQrPayload,
  regenerateReferralQrPayload,
  getReferralsByPatient,
  hasActiveReferralForPatient,
  getReferralByHealthRecordId,
  getReferralDestination,
  createReferral,
  updateReferralStatus,
  rescheduleReferral,
  updateReferralByTrackingId,
  submitReturnSlip,
  refreshReferralWorkflowData,
  autoMarkNoShowReferrals,
  saveReferrals,
};
