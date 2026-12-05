import PreviousMethodSelect from "../../components/features/health-records/PreviousMethodSelect";
import { prescriptionEditorForDraft } from "../../utils/prescriptionFields";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBlocker, useLocation, useNavigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import DashboardLayout from "../../components/layout/DashboardLayout";
import { HealthRecordFormSkeleton } from "../../components/common/loading/SkeletonLoaders";
import { Card } from "../../components/ui/card";
import "../../components/features/health-records/wizard/consultation-ehr.css";
import ModalShell from "../../components/common/modals/ModalShell";
import { transitionDraft } from "../../services/healthRecordDraftService";
import { getPaperIntake } from "../../services/paperIntakeService";
import PaperConsultationDock from "../../components/features/paper-intakes/PaperConsultationDock";
import PaperReviewVerificationCard from "../../components/features/paper-intakes/PaperReviewVerificationCard";
import BhcReferralSlip from "../../components/features/patients/profile/BhcReferralSlip";
import RhuBhcReferralReference from "../../components/features/health-records/wizard/RhuBhcReferralReference";
import RhuPreviousVitalsReference from "../../components/features/health-records/wizard/RhuPreviousVitalsReference";
import { Button } from "../../components/ui/button";
import {
  isCompletedRhuConsultationVisit,
  rhuVisitLoadError,
  visitUnavailableError,
} from "../../utils/rhuVisitLoadError";
import useRhuReferralSlipData from "../../hooks/useRhuReferralSlipData";
import { referralSlipModel } from "../../utils/referralSlipView";
import { errorStateVariant } from "../../utils/errorStateVariant";
import { ConnectionErrorState, NoticeModal, SuccessModal } from "../../components/common";
import { locationToPath } from "../../utils/profileNavigation";
import { saveDraftBeforeNavigation } from "../../utils/backgroundNavigation";
import PatientHistoryPanel from "../../components/features/patients/history/PatientHistoryPanel";
import InterviewVisitQuestions from "../../components/features/health-records/wizard/InterviewVisitQuestions";
import BodyPreviewPanel, { BodyFindingsList } from "../../components/features/health-records/wizard/BodyPreviewPanel";
import ConsultationProgramPanel from "../../components/features/health-records/wizard/ConsultationProgramPanel";
import PrenatalAssessmentForm from "../../components/features/health-records/PrenatalAssessmentForm";
import {
  ConsultationActionBar,
  ConsultationWorkspaceBody,
} from "../../components/features/health-records/wizard/ConsultationWorkflow";
import { ConsultationReviewStep } from "../../components/features/health-records/wizard/HealthRecordWizardSteps";
import { restoreEpiDraft } from "../../utils/epiVaccineCatalog";
import ImmunizationVisitFields from "../../components/features/health-records/ImmunizationVisitFields";
import RhuDiagnosisCarePlanSection from "../../components/features/health-records/wizard/RhuDiagnosisCarePlanSection";
import TbTreatmentCardForm, {
  EMPTY_TB_DATA,
  normalizeTbData,
} from "../../components/features/health-records/TbTreatmentCardForm";
import { formatBodyFindings, normalizeBodyFindings } from "../../utils/bodyFindings";
import { summarizeBodyFindings, BODY_FINDING_STATUS_LABELS } from "../../utils/bodyFindingsSummary";
import { PreviousBodyFindings } from "../../components/features/health-records/BodyFindingReassessment";
import { compactReviewSections, patientReviewRow } from "../../utils/consultationReview";
import {
  clinicalReviewRows,
  rhuBackgroundReviewRows,
  rhuDiagnosisReviewRows,
  rhuProgramReviewRows,
  rhuServiceReviewRows,
  rhuVitalReviewRows,
} from "../../utils/rhuConsultationReview";
import {
  PROGRAM_CLASSIFICATIONS,
  classificationForPrimaryProgram,
  consultationProgramRestriction,
  getConsultationPrograms,
  lockProgramsWhilePatientLoads,
  programEnrollLabel,
  toggleConsultationProgram,
} from "../../utils/consultationPrograms";
import {
  EMPTY_MATERNAL_DATA,
  applyRiskFactorChange,
  collectPrenatalHistory,
  applyPregnancyDating,
  resolvePregnancyVisitDate,
  seedPregnancyDatingTrackers,
  mergeMaternalData,
  sanitizeRiskAssessment,
  thisVisitDoseEntry,
  withLaboratoryEntries,
} from "../../utils/prenatalForm";
import {
  getPrenatalEnrollment,
  prenatalProgramCopy,
} from "../../utils/prenatalEnrollment";
import {
  NUTRITION_INTENT_CONTINUE,
  NUTRITION_INTENT_ENROLL,
  NUTRITION_STATUS_ACTIVE,
  NUTRITION_STATUS_NOT_ENROLLED,
  getNutritionEnrollment,
  nutritionProgramCopy,
} from "../../utils/nutritionEnrollment";
import { queryKeys } from "../../utils/queryKeys";
import { getCareOverview } from "../../services/careOverviewService";
import { applyRiskFlags, getMaternalRiskFlags } from "../../utils/maternalRisk";
import { getLatestRecordedHeight } from "../../utils/currentPatientVitals";
import {
  ASSESSMENT_STEP,
  EXIT_STEP,
  INTERVIEW_STEP,
  NEXT_STEP,
  REVIEW_STEP,
  RHU_ITR_STEP_OPTIONS,
  TB_INTAKE_STEP,
  FORM_4B_STEP,
  buildConsultationSteps,
  findFirstErrorStepKey,
  getFormSequence,
  getGlobalStepKey,
  getNextStepKey,
  getPreviousStepKey,
  getProgramFormSteps,
  getStepOrder,
  pickErrorsForStep,
  programStepKey,
  remapServerErrorKeys,
  resolveFormStep,
  resolveRestoredPosition,
  resolveStepHeading,
} from "../../utils/consultationSteps";
import { attachPredecessors, entryPurposeKey, followUpScheduleErrors, getContinuedServicePrograms, restoreFollowUpSchedules } from "../../utils/followUpSchedules";
import {
  diagnosesForRhuSave,
  diagnosisNextAction,
  rhuCarePlanErrors,
  restoreRhuDiagnoses,
  restoreRhuFollowUpSchedules,
} from "../../utils/rhuCarePlan";
import {
  formatPrescriptionLine,
  normalizePrescriptions,
  prescriptionErrors,
  prescriptionReviewGroups,
  prescriptionsForSave,
  restorePrescriptions,
} from "../../utils/rhuPrescriptions";
import {
  legacyServiceOnlyPrescriptions,
  normalizeServiceUsages,
  serviceUsageErrors,
  serviceUsagesForSave,
} from "../../utils/serviceUsages";
import {
  existingRegisteredTbCase,
  isRecognizedTbDiagnosis,
  rhuTbAssessmentErrors,
} from "../../utils/rhuTbCaseManagement";
import { canConfirmTbDiagnosis } from "../../utils/tbAssessment";
import {
  applyEstablishedTbDiseaseAssessment,
  establishedTbDiseaseLock,
} from "../../utils/establishedTbDisease";
import { excludePriorReportSelections, focusedRhuFollowUps, reportedFollowUpDiagnosisIds } from "../../utils/rhuFollowUpFocus";
import { selectedRhuFollowUpIds } from "../../utils/rhuVisitRoutes";
import {
  applyServiceHandoff,
  applyServiceNextAction,
  applyServiceSupportingLabs,
  pruneServiceHandoffs,
  pruneServiceSchedules,
  pruneServiceSupportingLabs,
  restoreServiceHandoffs,
  restoreServiceSupportingLabs,
  serviceHandoffErrors,
  serviceHandoffsForSave,
  serviceSupportingLabsForSave,
  updateServiceHandoff,
} from "../../utils/serviceNextActions";
import { getPatientConditions } from "../../services/patientConditionService";
import { defaultInformant } from "../../utils/patientHistory";
import {
  overlayBackgroundUpdate,
  restoreBackgroundUpdate,
  toDraftBackgroundUpdate,
  toRecordBackgroundUpdate,
} from "../../utils/backgroundUpdate";
import { getInitialVisitFpMethod, resolveHistoricalFpMethod } from "../../utils/familyPlanning";
import { backgroundUpdateErrors as stagedHistoryErrors } from "../../utils/backgroundValidation";
import { omitHiddenSocialFromUpdate } from "../../utils/backgroundEditing";
import { calculateBmi, formatBmi } from "../../utils/bmi";
import { shouldShowBmiDisplay } from "../../utils/infantVisibility";
import {
  areVitalSignsBlank,
  EMPTY_VITALS_REMINDER,
  getVitalSignsStatus,
  restoreDraftVitalSigns,
  vitalSignsErrors,
} from "../../utils/vitalSigns";
import { VitalStatusRow } from "../../components/features/health-records/VitalStatusBadge";
import {
  historyErrorMessages,
  visitAnswerDraftFields,
  visitAnswerErrorMessages,
  visitAnswerRecordFields,
  visitAnswerRows,
} from "../../utils/historyStep";
import { formatPatientName } from "../../utils/formatters";
import { createIdempotencyKey } from "../../utils/idempotency";
import { RHU_DRAFTS_ENABLED } from "../../utils/featureFlags";
import { getCurrentUser } from "../../utils/auth";
import { formDraftOwnerContext } from "../../utils/formDraftRequest";
import RhuConsultationRecoveryDialog from "../../components/features/rhu-queue/RhuConsultationRecoveryDialog";
import useRhuConsultationRecovery from "../../hooks/useRhuConsultationRecovery";
import FormDraftStatus from "../../components/common/drafts/FormDraftStatus";
import FormDraftRecoveryDialog from "../../components/common/drafts/FormDraftRecoveryDialog";
import { restoreDiagnoses } from "../../utils/diagnoses";
import { LaboratoryTestsEditor } from "../../components/features/health-records/LaboratoryEvidence";
import { getPatientLaboratoryTests } from "../../services/laboratoryService";
import { evidenceOptions, laboratoryErrors, laboratorySummary, restoreLaboratoryTests } from "../../utils/laboratoryTests";
import useDraftAutosave from "../../hooks/useDraftAutosave";
import useClinicalRegistry from "../../hooks/useClinicalRegistry";
import { consultationPatientQueryKey, getConsultationPatientQuery } from "../../services/consultationPatientQuery";
import { rhuEntryKey, rhuRecoveryMatches } from "../../utils/rhuDraftResume";
import { createRhuHealthRecord, getHealthRecordById, getHealthRecordsByPatient } from "../../services/healthRecordService";
import PrescriptionPreviewModal from "../../components/features/health-records/PrescriptionPreviewModal";
import { prescriptionPrintData, savedPrescriptionRows } from "../../utils/prescriptionPrint";
import { getFollowUpTask, getFollowUpTasks } from "../../services/followUpTaskService";
import { getRhuVisit, listCatchmentBhcs, listRhuVisits } from "../../services/rhuVisitService";
import useAccess from "../../hooks/useAccess";
import { additionalConcernPayload, isReferredRhuVisit } from "../../utils/rhuVisitReferral";

function restorePrescriptionText(payload = {}) {
  const text = String(payload.prescriptionText || "");
  if (text.trim()) return text;
  return (Array.isArray(payload.prescribedMedicines) ? payload.prescribedMedicines : [])
    .map((line) => {
      const name = line.medicineName || line.name || "";
      const qty = [line.quantity, line.unit].filter(Boolean).join(" ");
      const instructions = line.instructions || "";
      return [name, qty, instructions].filter(Boolean).join(" · ");
    })
    .filter(Boolean)
    .join("\n");
}

const WIZARD_FORM = "form";
const WIZARD_NEXT = "next";
const WIZARD_REVIEW = "review";
const EMPTY_HEALTH_RECORDS = [];
const CHILD_VACCINE_OPTIONS = [
  "BCG",
  "Hepatitis B",
  "Pentavalent",
  "OPV",
  "IPV",
  "PCV",
  "MMR",
];

export default function RhuConsultationWorkspace() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const access = useAccess();
  const currentUser = getCurrentUser() || {};
  const recoveryOwner = String(formDraftOwnerContext(currentUser));
  const canEncode = access.can("consultations.encode");
  const canFinalize = access.can("consultations.finalize");
  const canConfirmTb = canConfirmTbDiagnosis(currentUser);
  const canViewBackground = access.can("clinical.history");
  const visitId = Number(params.get("visitId") || 0) || null;
  const patientId = String(params.get("patientId") || "");
  const [entryHandoff] = useState(() => queryClient.getQueryData(rhuEntryKey(recoveryOwner, visitId, patientId)));
  const followUpTaskId = Number(params.get("followUpTaskId") || 0) || null;
  const followUpIdsParam = String(params.get("followUpIds") || "");
  const followUpIdsFromQuery = useMemo(
    () => followUpIdsParam
      .split(",")
      .map((part) => Number(part.trim()))
      .filter((id) => Number.isInteger(id) && id > 0),
    [followUpIdsParam],
  );

  const [visit, setVisit] = useState(null);
  const isReferred = isReferredRhuVisit(visit);
  const referralData = useRhuReferralSlipData({ patientId, referralId: visit?.referral?.id || visit?.referral_id, enabled: isReferred && canViewBackground });
  const slip = referralSlipModel(referralData.referral, referralData.record);
  const sendingBhc = slip.referringHci || visit?.referral?.sending_bhc?.name || visit?.referral?.sending_bhc;
  const [referralSlipOpen, setReferralSlipOpen] = useState(false);
  const [showAdditionalConcern, setShowAdditionalConcern] = useState(false);
  const [additionalChiefComplaint, setAdditionalChiefComplaint] = useState("");
  const [additionalHistoryOfPresentIllness, setAdditionalHistoryOfPresentIllness] = useState("");
  const [visitError, setVisitError] = useState(null);
  const [visitRetrying, setVisitRetrying] = useState(false);
  const visitLoadGeneration = useRef(0);
  const visitLoadInFlight = useRef(false);
  const [wizardPhase, setWizardPhase] = useState(WIZARD_FORM);
  const [formStep, setFormStep] = useState(canEncode ? INTERVIEW_STEP : NEXT_STEP);
  const [nextScreen, setNextScreen] = useState(NEXT_STEP);
  const [chiefComplaint, setChiefComplaint] = useState("");
  const [summaryOfPresentIllness, setSummaryOfPresentIllness] = useState("");
  const [informant, setInformant] = useState(null);
  const [similarIllness, setSimilarIllness] = useState(null);
  const [backgroundUpdate, setBackgroundUpdate] = useState(null);
  const [systolicBp, setSystolicBp] = useState("");
  const [diastolicBp, setDiastolicBp] = useState("");
  const [temp, setTemp] = useState("");
  const [pulse, setPulse] = useState("");
  const [spo2, setSpo2] = useState("");
  const [weight, setWeight] = useState("");
  const [height, setHeight] = useState("");
  const [fbs, setFbs] = useState("");
  const vitalSignsStatus = useMemo(
    () => getVitalSignsStatus({ systolicBp, diastolicBp, pulse, spo2, temp, fbs }),
    [systolicBp, diastolicBp, pulse, spo2, temp, fbs],
  );
  const [physicalExam, setPhysicalExam] = useState("");
  const [laboratoryTests, setLaboratoryTests] = useState([]);
  const laboratoryHistory = useQuery({
    queryKey: ["patient-laboratory-tests", patientId],
    queryFn: () => getPatientLaboratoryTests(patientId),
    enabled: Boolean(patientId) && canViewBackground,
  });
  const [bodyFindings, setBodyFindings] = useState([]);
  const [bodyFindingReassessments, setBodyFindingReassessments] = useState([]);
  const [savedPrograms, setSelectedPrograms] = useState([]);
  const [savedPrimaryProgram, setPrimaryProgram] = useState("");
  // Draft resume keeps the saved enroll/continue until care-overview or records settle.
  const [restoredNutritionIntent, setRestoredNutritionIntent] = useState("");
  const [tbData, setTbData] = useState(EMPTY_TB_DATA);
  const [conditionReferences, setConditionReferences] = useState([]);
  const followUpFocusApplied = useRef(false);
  const pregnancyDatingRef = useRef({ autoEdd: "", autoAog: "" });
  const [maternalData, setMaternalData] = useState(EMPTY_MATERNAL_DATA);
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState("");
  const [aog, setAog] = useState("");
  const [familyPlanningData, setFamilyPlanningData] = useState({ clientType: "", previousMethod: "", methodUsed: "", actionTaken: "" });
  const [immunizationEntries, setImmunizationEntries] = useState([]);
  const [cpabAssessment, setCpabAssessment] = useState({ status: "not_assessed", notes: "" });
  const [maternalTtTdEvidence, setMaternalTtTdEvidence] = useState([]);
  const [immunizationBreastfeeding, setImmunizationBreastfeeding] = useState({});
  const [immunizationRemarks, setImmunizationRemarks] = useState("");
  const [draftDiagnoses, setDiagnoses] = useState([]);
  const [diagnosisDraft, setDiagnosisDraft] = useState("");
  const [legacyAssessmentNotes, setLegacyAssessmentNotes] = useState("");
  const [legacyDiagnosisText, setLegacyDiagnosisText] = useState("");
  const restoredAssessmentNotes = [legacyDiagnosisText, legacyAssessmentNotes].filter(Boolean).join("\n\n");
  const [prescriptions, setPrescriptions] = useState([]);
  const [prescriptionEditor, setPrescriptionEditor] = useState(null);
  const [serviceUsages, setServiceUsages] = useState([]);
  const [legacyServicePrescriptionReviewed, setLegacyServicePrescriptionReviewed] = useState(false);
  const [prescriptionText, setPrescriptionText] = useState("");
  const [treatmentNotes, setTreatmentNotes] = useState("");
  const [followUpSchedules, setFollowUpSchedules] = useState([]);
  const [serviceHandoffs, setServiceHandoffs] = useState([]);
  const [serviceSupportingLabs, setServiceSupportingLabs] = useState([]);
  const [catchmentBhcs, setCatchmentBhcs] = useState([]);
  const [openConditions, setOpenConditions] = useState([]);
  const [linkedFollowUpTaskIds, setLinkedFollowUpTaskIds] = useState(() =>
    selectedRhuFollowUpIds({ queryIds: followUpIdsFromQuery, singularId: followUpTaskId, visit: null }),
  );
  const [linkedFollowUps, setLinkedFollowUps] = useState([]);
  const [loadedFollowUpKey, setLoadedFollowUpKey] = useState("");
  const followUpKey = patientId && linkedFollowUpTaskIds.length
    ? [patientId, ...linkedFollowUpTaskIds].join(":")
    : "";
  const followUpsLoading = Boolean(followUpKey && loadedFollowUpKey !== followUpKey);
  const linkedFollowUpTaskId = linkedFollowUpTaskIds[0] || null;
  const [parentHealthRecordId, setParentHealthRecordId] = useState(null);
  const [validationErrors, setValidationErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(null);
  const [prescriptionPreview, setPrescriptionPreview] = useState(null);
  const [loadingPrescription, setLoadingPrescription] = useState(false);
  const openPrescriptionPreview = async () => {
    if (loadingPrescription || !saveSuccess?.recordId) return;
    setLoadingPrescription(true);
    const notice = toast.loading("Loading saved prescription…");
    try {
      const saved = await getHealthRecordById(saveSuccess.recordId);
      setPrescriptionPreview(prescriptionPrintData(saved));
    } catch (error) {
      toast.error(error.message || "Unable to load the saved prescription. Please try again.");
    } finally {
      toast.dismiss(notice);
      setLoadingPrescription(false);
    }
  };
  const [activeDraft, setActiveDraft] = useState(null);
  const [paperDockOpen, setPaperDockOpen] = useState(true);
  const [paperVerified, setPaperVerified] = useState(false);
  const requestedPaperIntakeId = String(params.get("paperIntakeId") || "").trim();
  const resolvedPaperIntakeId = requestedPaperIntakeId || activeDraft?.paperIntakeId || "";
  const paperIntakeQuery = useQuery({
    queryKey: queryKeys.paperIntake(resolvedPaperIntakeId),
    queryFn: () => getPaperIntake(resolvedPaperIntakeId),
    enabled: Boolean(resolvedPaperIntakeId),
    staleTime: 60_000,
    retry: false,
  });
  const paperIntake = paperIntakeQuery.data || null;
  const [draftConflictOpen, setDraftConflictOpen] = useState(false);
  const officialSubmission = useRef(null);
  const [bodyDialog, setBodyDialog] = useState(null);
  const [bodyPreviewSide, setBodyPreviewSide] = useState("front");
  const { registry } = useClinicalRegistry();

  const patientQuery = useQuery({
    ...getConsultationPatientQuery(patientId),
    enabled: Boolean(patientId),
  });
  const patient = patientQuery.data || null;
  const recordsQuery = useQuery({
    queryKey: ["rhu-consultation-records", patientId],
    queryFn: () => getHealthRecordsByPatient(patientId),
    enabled: Boolean(patientId) && canViewBackground,
  });
  const careOverviewQuery = useQuery({
    queryKey: queryKeys.careOverview(patientId),
    queryFn: () => getCareOverview(patientId),
    enabled: Boolean(patientId),
    staleTime: 30_000,
  });
  const patientRecords = recordsQuery.data ?? EMPTY_HEALTH_RECORDS;
  // Facility civil day (Asia/Manila). Prefer consultation/date; map created_at
  // through Manila so UTC evenings do not shift AOG by a day.
  const rhuVisitDate = resolvePregnancyVisitDate(
    paperIntake?.visit_date,
    visit?.consultationDate,
    visit?.date,
    visit?.created_at,
  );
  const selectedFollowUps = useMemo(() => linkedFollowUps.filter((task) =>
    String(task.patientId) === String(patientId) && linkedFollowUpTaskIds.some((id) => Number(id) === Number(task.id))
  ), [linkedFollowUps, linkedFollowUpTaskIds, patientId]);
  const reportedDiagnosisIds = useMemo(
    () => reportedFollowUpDiagnosisIds(selectedFollowUps, patientRecords),
    [selectedFollowUps, patientRecords],
  );
  const diagnoses = useMemo(
    () => excludePriorReportSelections(draftDiagnoses, reportedDiagnosisIds),
    [draftDiagnoses, reportedDiagnosisIds],
  );
  const continuedPrograms = useMemo(() => {
    const selectedTasks = selectedFollowUps.map((task) => {
      const source = patientRecords.find((record) => String(record.id) === String(task.healthRecordId))
        || task.healthRecord;
      return {
        purposeKey: task.purposeKey,
        sourceSelectedPrograms: getConsultationPrograms(source),
      };
    });
    return getContinuedServicePrograms(selectedTasks, patient, rhuVisitDate);
  }, [selectedFollowUps, patientRecords, patient, rhuVisitDate]);
  const selectedPrograms = useMemo(
    () => continuedPrograms.length ? [...new Set([...savedPrograms, ...continuedPrograms])] : savedPrograms,
    [continuedPrograms, savedPrograms],
  );
  const primaryProgram = savedPrimaryProgram || continuedPrograms[0] || "";
  const initialVisitFpMethod = linkedFollowUpTaskIds.length
    ? getInitialVisitFpMethod(patientRecords, parentHealthRecordId)
    : "";
  const previousMethod = familyPlanningData.previousMethod || initialVisitFpMethod;
  const previousBodyFindings = useMemo(() => {
    const sources = Array.isArray(patientRecords) ? [...patientRecords] : [];
    const slipRecord = referralData?.record;
    if (slipRecord?.id && !sources.some((record) => String(record.id) === String(slipRecord.id))) {
      sources.push(slipRecord);
    }
    return summarizeBodyFindings(sources, "ongoing").findings;
  }, [patientRecords, referralData?.record]);
  function changeBodyReassessments(next) {
    setBodyFindingReassessments(next);
    setValidationErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith("monitoring_data.bodyFindingReassessments"))));
  }
  const prenatalEnrollment = useMemo(
    () => getPrenatalEnrollment(patient || {}, patientRecords),
    [patient, patientRecords],
  );
  const nutritionRecordsReady = Array.isArray(recordsQuery.data);
  const nutritionEnrollment = useMemo(
    () => getNutritionEnrollment(
      patient || {},
      nutritionRecordsReady ? recordsQuery.data : [],
      new Date(),
      careOverviewQuery.isSuccess ? careOverviewQuery.data?.nutritionCare : undefined,
    ),
    [patient, nutritionRecordsReady, recordsQuery.data, careOverviewQuery.isSuccess, careOverviewQuery.data],
  );
  const prenatalHistory = useMemo(
    () => collectPrenatalHistory(patientRecords),
    [patientRecords],
  );
  const historicalFpMethod = useMemo(
    () => resolveHistoricalFpMethod({
      background: overlayBackgroundUpdate(patient?.medicalBackground, backgroundUpdate),
      maternalData,
      records: patientRecords,
    }),
    [patient?.medicalBackground, backgroundUpdate, maternalData, patientRecords],
  );
  const prenatalIntent = selectedPrograms.includes("Maternal") ? prenatalEnrollment.intent : "";
  const nutritionEnrollmentKnown = careOverviewQuery.isSuccess || (careOverviewQuery.isError && nutritionRecordsReady);
  const nutritionSelected = selectedPrograms.includes("Nutrition");
  const nutritionIntent = nutritionSelected
    ? (nutritionEnrollmentKnown ? nutritionEnrollment.intent : (restoredNutritionIntent || nutritionEnrollment.intent))
    : "";
  const nutritionPanelEnrolled = nutritionEnrollmentKnown
    ? nutritionEnrollment.enrolled
    : restoredNutritionIntent === NUTRITION_INTENT_CONTINUE;
  const nutritionPanelStatus = nutritionEnrollmentKnown
    ? nutritionEnrollment.status
    : (nutritionPanelEnrolled ? NUTRITION_STATUS_ACTIVE : NUTRITION_STATUS_NOT_ENROLLED);

  const loadVisit = useCallback(async ({ retry = false } = {}) => {
    if (visitLoadInFlight.current) return;
    const generation = ++visitLoadGeneration.current;
    visitLoadInFlight.current = true;
    if (retry) setVisitRetrying(true);
    try {
      let match = null;
      if (visitId) {
        match = await getRhuVisit(visitId);
      } else {
        const visits = await listRhuVisits();
        match = visits.find(
          (entry) =>
            String(entry.patient?.id || entry.patient_id) === String(patientId) &&
            entry.status === "in_consultation",
        );
      }
      if (generation !== visitLoadGeneration.current) return;
      // Post-finalize Back remounts this URL with a closed visit — leave quietly.
      // Visit is never set, so the leave blocker (needs an open draft visit) stays off.
      if (
        match
        && String(match.patient?.id || match.patient_id) === String(patientId)
        && isCompletedRhuConsultationVisit(match)
      ) {
        navigate("/rhu/patients", { replace: true });
        return;
      }
      const validPaperVisit =
        match?.status === "awaiting_encoding" && match?.close_reason === "captured_for_encoding";
      if (!match || (match.status !== "in_consultation" && !validPaperVisit) || String(match.patient?.id || match.patient_id) !== patientId) {
        throw visitUnavailableError("Start this consultation from Today's Queue.");
      }
      if (entryHandoff && (entryHandoff.owner !== recoveryOwner || Date.now() - entryHandoff.createdAt > 60_000
        || entryHandoff.consultationUuid !== (match.consultation_uuid || match.consultationUuid)
        || (entryHandoff.draft && !rhuRecoveryMatches({ visit: match, patientId, draft: entryHandoff.draft })))) {
        throw visitUnavailableError("The consultation entry changed. Reopen it from Today's Queue.");
      }
      setVisit(match);
      setLinkedFollowUpTaskIds(
        selectedRhuFollowUpIds({ queryIds: followUpIdsFromQuery, singularId: followUpTaskId, visit: match }),
      );
      setVisitError(null);
    } catch (error) {
      if (generation !== visitLoadGeneration.current) return;
      // Keep any already-loaded visit/form/draft state; only surface recovery UI.
      setVisitError(rhuVisitLoadError(error));
    } finally {
      if (generation === visitLoadGeneration.current) {
        visitLoadInFlight.current = false;
        setVisitRetrying(false);
      }
    }
  }, [visitId, patientId, entryHandoff, recoveryOwner, followUpIdsFromQuery, followUpTaskId, navigate]);

  useEffect(() => {
    void loadVisit();
    return () => {
      visitLoadGeneration.current += 1;
      visitLoadInFlight.current = false;
    };
  }, [loadVisit]);

  useEffect(() => {
    if (!canFinalize) return;
    listCatchmentBhcs()
      .then((rows) => setCatchmentBhcs(Array.isArray(rows) ? rows : []))
      .catch(() => setCatchmentBhcs([]));
  }, [canFinalize]);

  useEffect(() => {
    if (!patientId || !canViewBackground) return;
    getPatientConditions(patientId)
      .then((payload) => setOpenConditions(payload?.conditions || []))
      .catch(() => setOpenConditions([]));
  }, [patientId, canViewBackground]);

  useEffect(() => {
    if (informant || !patient) return;
    setInformant(defaultInformant(patient, new Date()));
  }, [patient, informant]);

  useEffect(() => {
    const next = applyPregnancyDating({
      lmp: maternalData.lmp,
      edc: expectedDeliveryDate,
      aog,
      visitDate: rhuVisitDate,
      previousAutoEdd: pregnancyDatingRef.current.autoEdd,
      previousAutoAog: pregnancyDatingRef.current.autoAog,
    });
    pregnancyDatingRef.current = { autoEdd: next.autoEdd, autoAog: next.autoAog };
    if (next.edc !== expectedDeliveryDate) setExpectedDeliveryDate(next.edc);
    if (next.aog !== aog) setAog(next.aog);
  }, [maternalData.lmp, expectedDeliveryDate, aog, rhuVisitDate]);

  useEffect(() => {
    if (selectedPrograms.includes("Maternal")) applyPrenatalPrefill();
  }, [prenatalEnrollment.prefill, selectedPrograms]);

  useEffect(() => {
    if (!selectedPrograms.includes("Maternal") || !weight || !height) return;
    const parsedWeight = Number(weight);
    const parsedHeight = Number(height);
    if (!Number.isFinite(parsedWeight) || !Number.isFinite(parsedHeight)) return;
    if (parsedWeight <= 0 || parsedHeight <= 0) return;
    const heightInMeters = parsedHeight / 100;
    const nextBmi = (parsedWeight / (heightInMeters * heightInMeters)).toFixed(1);
    setMaternalData((prev) => (prev.bmi === nextBmi ? prev : { ...prev, bmi: nextBmi }));
  }, [height, selectedPrograms, weight]);

  useEffect(() => {
    followUpFocusApplied.current = false;
    setConditionReferences([]);
  }, [linkedFollowUpTaskIds.join(",")]);

  useEffect(() => {
    if (!linkedFollowUpTaskIds.length || !patientId) return;
    let ignore = false;
    getFollowUpTasks({ patient_id: patientId, active: true })
      .then((tasks) => {
        const selected = linkedFollowUpTaskIds
          .map((id) => tasks.find((task) => Number(task.id) === Number(id)))
          .filter(Boolean);
        if (ignore) return;
        setLinkedFollowUps(selected);
        if (!selected.length) return;
        const parentId = Number(selected[0].healthRecordId || selected[0].originalHealthRecordId) || null;
        setParentHealthRecordId(parentId);
        const lock = establishedTbDiseaseLock({
          conditions: openConditions,
          patientRecords,
        });
        const focus = focusedRhuFollowUps({
          tasks: selected,
          parentRecords: patientRecords,
          conditions: openConditions,
          establishedLock: lock,
        });
        setConditionReferences(focus.references);
        if (focus.diagnoses.length && !followUpFocusApplied.current) {
          setDiagnoses((current) => (current.length ? current : focus.diagnoses));
          followUpFocusApplied.current = true;
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!ignore) setLoadedFollowUpKey(followUpKey);
      });
    return () => { ignore = true; };
  }, [linkedFollowUpTaskIds, patientId, patientRecords, openConditions, followUpKey]);

  const consultationUuid = visit?.consultation_uuid || visit?.consultationUuid || "";
  const existingTbCase = useMemo(() => existingRegisteredTbCase(patientRecords), [patientRecords]);
  const establishedLock = useMemo(
    () => establishedTbDiseaseLock({ conditions: openConditions, patientRecords }),
    [openConditions, patientRecords],
  );
  const includeTb = useMemo(() => {
    return Boolean(existingTbCase) && diagnoses.some((entry) => isRecognizedTbDiagnosis(entry.name, registry));
  }, [diagnoses, existingTbCase, registry]);
  useEffect(() => {
    if (!existingTbCase?.tbData) return;
    setTbData((current) => {
      if (String(current?.diagnosis?.tbCaseNumber || "").trim()) return current;
      return normalizeTbData(existingTbCase.tbData);
    });
  }, [existingTbCase]);
  useEffect(() => {
    if (!establishedLock) return;
    setDiagnoses((current) => {
      let changed = false;
      const next = current.map((entry) => {
        const locked = applyEstablishedTbDiseaseAssessment(entry, establishedLock);
        if (locked !== entry) changed = true;
        return locked;
      });
      return changed ? next : current;
    });
  }, [establishedLock]);
  const programFormSteps = useMemo(
    () => getProgramFormSteps(selectedPrograms, primaryProgram),
    [selectedPrograms, primaryProgram],
  );
  const stepOptions = { ...RHU_ITR_STEP_OPTIONS, includeTb };
  const consultationSteps = useMemo(
    () => buildConsultationSteps({ programSteps: programFormSteps, ...stepOptions }),
    [programFormSteps, includeTb],
  );
  const formSequence = useMemo(
    () => getFormSequence(programFormSteps, stepOptions),
    [programFormSteps, includeTb],
  );
  const stepOrder = useMemo(
    () => getStepOrder(programFormSteps, [], stepOptions),
    [programFormSteps, includeTb],
  );
  const activeFormStep = resolveFormStep(formStep, formSequence, programFormSteps);
  const currentGlobalStepKey =
    wizardPhase === WIZARD_REVIEW ? REVIEW_STEP : wizardPhase === WIZARD_NEXT ? nextScreen : getGlobalStepKey(activeFormStep);
  const currentStepKey =
    wizardPhase === WIZARD_REVIEW ? REVIEW_STEP : wizardPhase === WIZARD_NEXT ? nextScreen : activeFormStep;
  const recovery = useRhuConsultationRecovery({
    visit, patientId, owner: recoveryOwner,
    currentUserId: currentUser.id,
    enabled: RHU_DRAFTS_ENABLED,
    handoff: entryHandoff,
    onRestore: (draft) => { restoreDraft(draft); },
    onDiscarded: () => navigate("/rhu/patients"),
  });
  const recoveryReady = recovery.ready;
  const recoveryError = recovery.error;
  useEffect(() => {
    if (visit && entryHandoff && recoveryReady) queryClient.removeQueries({ queryKey: rhuEntryKey(recoveryOwner, visitId, patientId), exact: true });
  }, [visit, entryHandoff, recoveryReady, queryClient, recoveryOwner, visitId, patientId]);
  const encodeLocked = !canEncode;
  const finalizeLocked = !canFinalize;
  const assessmentLocked = encodeLocked || !recoveryReady || saving || Boolean(saveSuccess);
  const clinicalLocked = finalizeLocked || !recoveryReady || saving || Boolean(saveSuccess);

  const draftPayload = useMemo(
    () => ({
      wizardPhase: wizardPhase === WIZARD_REVIEW ? REVIEW_STEP : wizardPhase,
      formStep: wizardPhase === WIZARD_NEXT ? nextScreen : wizardPhase === WIZARD_REVIEW ? REVIEW_STEP : activeFormStep,
      chiefComplaint,
      summaryOfPresentIllness,
      showAdditionalConcern,
      additionalChiefComplaint,
      additionalHistoryOfPresentIllness,
      ...visitAnswerDraftFields({ informant, similarIllness, allowed: canViewBackground }),
      backgroundUpdate: canViewBackground
        ? toDraftBackgroundUpdate(omitHiddenSocialFromUpdate(backgroundUpdate, patient, new Date(), { includeBhcProfileFields: false }))
        : undefined,
      systolicBp,
      diastolicBp,
      temp,
      pulse,
      spo2,
      weight,
      height,
      fbs,
      vitalSignsStatus,
      physicalExam,
      laboratoryTests,
      bodyFindings,
      bodyFindingReassessments,
      selectedPrograms,
      primaryProgram,
      includeTb,
      tbData: includeTb ? tbData : null,
      maternalData: {
        ...maternalData,
        ...withLaboratoryEntries(maternalData.laboratoryEntries),
      },
      expectedDeliveryDate,
      aog,
      prenatalIntent,
      nutritionIntent,
      familyPlanningData: { ...familyPlanningData, previousMethod },
      immunizationData: {
        vaccineEntries: immunizationEntries,
        breastfeedingMonitoring: immunizationBreastfeeding,
        cpabAssessment,
        maternalTtTdEvidence,
      },
      consultationNotes: immunizationRemarks,
      diagnoses,
      diagnosisDraft,
      diagnosis: legacyDiagnosisText || undefined,
      assessmentNotes: legacyAssessmentNotes || undefined,
      prescriptions,
      prescriptionEditor: prescriptionEditorForDraft(prescriptionEditor),
      serviceUsages,
      legacyServicePrescriptionReviewed,
      prescriptionText,
      medication: treatmentNotes,
      followUpSchedules,
      rhuFollowUp: diagnoses.some((entry) => diagnosisNextAction(entry) === "rhu_follow_up") || followUpSchedules.some((item) => item.purposeKey === "visit"),
      manageToBhc: diagnoses.some((entry) => diagnosisNextAction(entry) === "manage_to_bhc"),
      consultationWorkflow: "rhu_itr_v1",
      followUpDate: followUpSchedules[0]?.date || "",
      followUpTime: followUpSchedules[0]?.time || "",
      followUpReason: followUpSchedules[0]?.purpose || "",
      rhuVisitId: visit?.id,
      carePlan: {
        continuedFollowUpTaskIds: linkedFollowUpTaskIds,
        serviceHandoffs: pruneServiceHandoffs(serviceHandoffs, selectedPrograms),
        serviceSupportingLabs: pruneServiceSupportingLabs(serviceSupportingLabs, selectedPrograms),
      },
    }),
    [
      wizardPhase,
      activeFormStep,
      chiefComplaint,
      summaryOfPresentIllness,
      showAdditionalConcern,
      additionalChiefComplaint,
      additionalHistoryOfPresentIllness,
      informant,
      similarIllness,
      canViewBackground,
      backgroundUpdate,
      patient,
      systolicBp,
      diastolicBp,
      temp,
      pulse,
      spo2,
      weight,
      height,
      fbs,
      vitalSignsStatus,
      physicalExam,
      laboratoryTests,
      bodyFindings,
      bodyFindingReassessments,
      selectedPrograms,
      primaryProgram,
      serviceHandoffs,
      serviceSupportingLabs,
      includeTb,
      tbData,
      nextScreen,
      maternalData,
      expectedDeliveryDate,
      aog,
      prenatalIntent,
      nutritionIntent,
      familyPlanningData,
      previousMethod,
      immunizationEntries,
      immunizationBreastfeeding,
      immunizationRemarks,
      cpabAssessment,
      maternalTtTdEvidence,
      diagnoses,
      diagnosisDraft,
      legacyDiagnosisText,
      legacyAssessmentNotes,
      prescriptions,
      prescriptionEditor,
      serviceUsages,
      legacyServicePrescriptionReviewed,
      prescriptionText,
      treatmentNotes,
      followUpSchedules,
      visit?.id,
      linkedFollowUpTaskIds,
    ],
  );

  const canSaveCurrentDraft = RHU_DRAFTS_ENABLED
    && recoveryReady
    && Boolean(patientId && consultationUuid && visit?.id)
    && (canEncode || canFinalize);
  const autosave = useDraftAutosave({
    enabled: canSaveCurrentDraft && !saveSuccess,
    patientId,
    // Must match finalize `category` for every service (EPI→Immunization, Maternal, FP, Nutrition).
    classification: classificationForPrimaryProgram(primaryProgram),
    payload: draftPayload,
    draft: activeDraft,
    sectionKey: currentStepKey,
    consultationUuid,
    rhuVisitId: visit?.id,
    draftOwnerContext: recoveryOwner,
    onDraftSaved: (saved) => { setActiveDraft((current) => ({ ...current, ...saved })); },
  });

  // Leaving mid-consultation (Back to Queue, sidebar, browser Back) asks first,
  // then saves the draft — same Leave Consultation pattern as BHC.
  const pageLocation = useLocation();
  const bypassLeaveGuardRef = useRef(false);
  const leaveBlocker = useBlocker(
    ({ nextLocation }) =>
      !bypassLeaveGuardRef.current
      && canSaveCurrentDraft
      && !saveSuccess
      && locationToPath(nextLocation) !== locationToPath(pageLocation),
  );
  const leaveBlockerRef = useRef(leaveBlocker);
  useEffect(() => {
    leaveBlockerRef.current = leaveBlocker;
  });
  const [leavingConsultation, setLeavingConsultation] = useState(false);
  const [leaveError, setLeaveError] = useState("");
  async function leaveAndResumeLater() {
    if (leavingConsultation || saving) return;
    setLeavingConsultation(true);
    setLeaveError("");
    try {
      const error = await saveDraftBeforeNavigation({
        flush: () => autosave.flushBeforeLeave(),
        protectLocal: async () => false,
        notifyLocal: () => {},
        requireServer: true,
      });
      if (error) {
        setLeaveError(error);
        return;
      }
      leaveBlockerRef.current.proceed?.();
    } finally {
      setLeavingConsultation(false);
    }
  }

  function restoreDraft(draft) {
    const payload = draft.payload || {};
    setActiveDraft(draft.id ? draft : null);
    setChiefComplaint(payload.chiefComplaint || "");
    setShowAdditionalConcern(Boolean(payload.showAdditionalConcern));
    setAdditionalChiefComplaint(payload.additionalChiefComplaint || "");
    setAdditionalHistoryOfPresentIllness(payload.additionalHistoryOfPresentIllness || "");
    setSummaryOfPresentIllness(payload.summaryOfPresentIllness || "");
    setInformant(payload.informant || (patient ? defaultInformant(patient, new Date()) : null));
    setSimilarIllness(payload.similarIllness || null);
    setBackgroundUpdate(restoreBackgroundUpdate(payload.backgroundUpdate));
    const restoredVitals = restoreDraftVitalSigns(payload);
    setSystolicBp(restoredVitals.systolicBp);
    setDiastolicBp(restoredVitals.diastolicBp);
    setTemp(restoredVitals.temp);
    setPulse(restoredVitals.pulse);
    setSpo2(restoredVitals.spo2);
    setWeight(restoredVitals.weight);
    setHeight(restoredVitals.height);
    setFbs(restoredVitals.fbs);
    setPhysicalExam(payload.physicalExam || "");
    setLaboratoryTests(restoreLaboratoryTests(payload));
    setBodyFindings(normalizeBodyFindings(payload.bodyFindings));
    setBodyFindingReassessments(Array.isArray(payload.bodyFindingReassessments) ? payload.bodyFindingReassessments : []);
    const programs = getConsultationPrograms(payload);
    setSelectedPrograms(programs);
    setPrimaryProgram(payload.primaryProgram || programs[0] || "");
    setRestoredNutritionIntent(
      payload.nutritionIntent === NUTRITION_INTENT_ENROLL || payload.nutritionIntent === NUTRITION_INTENT_CONTINUE
        ? payload.nutritionIntent
        : "",
    );
    setTbData(payload.tbData ? normalizeTbData(payload.tbData) : EMPTY_TB_DATA);
    setMaternalData(mergeMaternalData(payload.maternalData || {}));
    setExpectedDeliveryDate(payload.expectedDeliveryDate || "");
    setAog(payload.aog || "");
    pregnancyDatingRef.current = seedPregnancyDatingTrackers({
      lmp: payload.maternalData?.lmp || "",
      edc: payload.expectedDeliveryDate || "",
      aog: payload.aog || "",
      visitDate: resolvePregnancyVisitDate(
        visit?.consultationDate,
        visit?.date,
        visit?.created_at,
      ),
    });
    setFamilyPlanningData({ clientType: "", previousMethod: "", methodUsed: "", actionTaken: "", ...payload.familyPlanningData });
    setImmunizationEntries(restoreEpiDraft(payload.immunizationData).vaccineEntries);
    setImmunizationBreastfeeding(payload.immunizationData?.breastfeedingMonitoring || {});
    setImmunizationRemarks(payload.consultationNotes || "");
    setCpabAssessment({ status: "not_assessed", notes: "", ...payload.immunizationData?.cpabAssessment });
    setMaternalTtTdEvidence(payload.immunizationData?.maternalTtTdEvidence || []);
    const legacyDiagnosis = !payload.diagnoses?.length && payload.diagnosis
      ? restoreDiagnoses({ diagnosis: payload.diagnosis }).diagnoses
      : [];
    const restoredDiagnoses = restoreRhuDiagnoses(legacyDiagnosis.length ? { ...payload, diagnoses: legacyDiagnosis } : payload);
    setDiagnoses(restoredDiagnoses);
    setDiagnosisDraft(payload.diagnosisDraft || "");
    setLegacyDiagnosisText(legacyDiagnosis.length ? "" : payload.diagnosis || "");
    setLegacyAssessmentNotes(payload.assessmentNotes || "");
    setPrescriptions(restorePrescriptions(payload));
    setPrescriptionEditor(payload.prescriptionEditor?.draft ? payload.prescriptionEditor : null);
    setServiceUsages(normalizeServiceUsages(payload.serviceUsages));
    setLegacyServicePrescriptionReviewed(payload.legacyServicePrescriptionReviewed === true);
    setPrescriptionText(restorePrescriptionText(payload));
    setTreatmentNotes(payload.medication || "");
    const restoredSchedules = restoreFollowUpSchedules(payload.followUpSchedules);
    setFollowUpSchedules(restoredSchedules.length ? restoredSchedules : restoreRhuFollowUpSchedules(payload, restoredDiagnoses));
    const carePlan = payload.carePlan || payload.care_plan || {};
    setServiceHandoffs(restoreServiceHandoffs(carePlan, programs));
    setServiceSupportingLabs(restoreServiceSupportingLabs(carePlan, programs));
    const restoredFollowUpIds = carePlan.continuedFollowUpTaskIds ?? carePlan.continued_follow_up_task_ids;
    setLinkedFollowUpTaskIds(Array.isArray(restoredFollowUpIds) && restoredFollowUpIds.length
      ? selectedRhuFollowUpIds({ queryIds: restoredFollowUpIds })
      : selectedRhuFollowUpIds({ queryIds: followUpIdsFromQuery, singularId: followUpTaskId, visit }));
    setValidationErrors({});
    const restored = resolveRestoredPosition(payload, stepOptions);
    const storedScreen = typeof payload.formStep === "string" ? payload.formStep : restored.formStep;
    if (restored.phase === REVIEW_STEP || restored.phase === "review" || storedScreen === REVIEW_STEP) {
      setWizardPhase(WIZARD_REVIEW);
    } else if (restored.phase === "next" || storedScreen === NEXT_STEP || storedScreen === FORM_4B_STEP || storedScreen === TB_INTAKE_STEP) {
      setWizardPhase(WIZARD_NEXT);
      setNextScreen(
        storedScreen === TB_INTAKE_STEP
          ? TB_INTAKE_STEP
          : NEXT_STEP,
      );
    } else {
      setWizardPhase(WIZARD_FORM);
      setFormStep(!canEncode && canFinalize ? NEXT_STEP : restored.formStep || INTERVIEW_STEP);
      if (!canEncode && canFinalize) {
        setWizardPhase(WIZARD_NEXT);
        setNextScreen(NEXT_STEP);
      }
    }
  }

  const monitoredNames = useMemo(
    () => Object.values(registry?.monitored_conditions || {}).map((item) => item.name || item.label).filter(Boolean),
    [registry],
  );

  function clearError(key) {
    setValidationErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function clearErrorsStartingWith(prefixes) {
    setValidationErrors((current) => {
      const keys = Object.keys(current).filter((key) => prefixes.some((prefix) => key.startsWith(prefix)));
      if (!keys.length) return current;
      const next = { ...current };
      keys.forEach((key) => delete next[key]);
      return next;
    });
  }

  function historyUpdateForSave() {
    return omitHiddenSocialFromUpdate(backgroundUpdate, patient, new Date(), { includeBhcProfileFields: false });
  }

  function validateCurrent() {
    const errors = {};
    if (currentStepKey === INTERVIEW_STEP) {
      if (!String(chiefComplaint).trim()) {
        errors.chiefComplaint = "Chief complaint is required.";
      }
      if (canViewBackground) {
        Object.assign(errors, stagedHistoryErrors(historyUpdateForSave(), { sections: ["family", "medical", "social"] }));
      }
    }
    if (currentStepKey === ASSESSMENT_STEP) {
      Object.assign(errors, laboratoryErrors(laboratoryTests));
      Object.assign(errors, vitalSignsErrors({ systolicBp, diastolicBp, pulse, spo2, temp, weight, height, fbs }));
    }
    if (currentStepKey === programStepKey("Maternal") && selectedPrograms.includes("Maternal")) {
      if (prenatalIntent === "enroll" && !String(maternalData.lmp || "").trim()) {
        errors["maternalData.lmp"] = "Record the last menstrual period to enroll in Maternal Care.";
      }
      if (canViewBackground) {
        Object.assign(errors, stagedHistoryErrors(historyUpdateForSave(), { sections: ["obstetric"] }));
      }
    }
    if (currentStepKey === NEXT_STEP && canFinalize) {
      Object.assign(errors, rhuTbAssessmentErrors(diagnoses, { registry, canConfirmTb }));
      Object.assign(errors, rhuCarePlanErrors(diagnoses, {
        schedules: followUpSchedules,
        catchmentBhcIds: catchmentBhcs.map((bhc) => bhc.id),
        isReferralVisit: isReferredRhuVisit(visit),
        conditions: openConditions,
      }));
      Object.assign(errors, serviceHandoffErrors(serviceHandoffs, {
        selectedPrograms,
        catchmentBhcIds: catchmentBhcs.map((bhc) => bhc.id),
      }));
      Object.assign(errors, followUpScheduleErrors({ extraSchedules: followUpSchedules }));
      Object.assign(errors, structuredPrescriptionErrors());
      Object.assign(errors, serviceUsageAndLegacyErrors());
    }
    setValidationErrors(errors);
    return errors;
  }

  function setValidationErrorsAndFocus(errors) {
    const nextErrors = Object.fromEntries(
      Object.entries(errors || {}).filter(([, value]) => Boolean(value)),
    );
    setValidationErrors(nextErrors);
    const fieldKeys = Object.keys(nextErrors);
    if (!fieldKeys.length) return false;
    window.requestAnimationFrame(() => {
      const isFocusTargetVisible = (node) => {
        if (!(node instanceof Element)) return false;
        const style = window.getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
          return false;
        }
        const rect = node.getBoundingClientRect();
        return rect.width > 0 || rect.height > 0;
      };
      let element = null;
      for (const field of fieldKeys) {
        const matches = document.querySelectorAll(`[name="${field}"], [data-field="${field}"]`);
        element = [...matches].find(isFocusTargetVisible) || null;
        if (element) break;
      }
      if (!element) return;
      const stage = element.closest("[data-consult-scroll], .ehr-consult__stage, .ehr-consult__form");
      if (stage instanceof HTMLElement) {
        const stageRect = stage.getBoundingClientRect();
        const targetRect = element.getBoundingClientRect();
        const footerReserve = 96;
        const headerReserve = 24;
        const nextTop = stage.scrollTop
          + (targetRect.top - stageRect.top)
          - Math.max(headerReserve, (stageRect.height - footerReserve - targetRect.height) / 2);
        stage.scrollTo({ top: Math.max(0, nextTop), behavior: "smooth" });
      } else {
        element.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      if (typeof element.focus === "function") {
        element.focus({ preventScroll: true });
      }
    });
    return true;
  }

  function goToStepKey(key) {
    if (key === REVIEW_STEP) {
      setWizardPhase(WIZARD_REVIEW);
      return;
    }
    if (key === NEXT_STEP || key === FORM_4B_STEP || key === TB_INTAKE_STEP) {
      setWizardPhase(WIZARD_NEXT);
      setNextScreen(key === TB_INTAKE_STEP ? TB_INTAKE_STEP : NEXT_STEP);
      return;
    }
    setWizardPhase(WIZARD_FORM);
    setFormStep(key);
  }

  async function handlePrevious() {
    // Clear step errors so returning to a screen does not keep a stale banner.
    setValidationErrors({});
    if (wizardPhase === WIZARD_REVIEW) {
      setWizardPhase(WIZARD_NEXT);
      setNextScreen(includeTb ? TB_INTAKE_STEP : NEXT_STEP);
      return;
    }
    if (wizardPhase === WIZARD_NEXT) {
      if (nextScreen === TB_INTAKE_STEP || nextScreen === FORM_4B_STEP) {
        setNextScreen(NEXT_STEP);
        return;
      }
      // Return to the last form screen (BHC parity). Using getPreviousStepKey on
      // the last item skipped that screen and jumped one step too far back.
      const lastFormStep = formSequence[formSequence.length - 1] || INTERVIEW_STEP;
      setWizardPhase(WIZARD_FORM);
      setFormStep(lastFormStep);
      return;
    }
    const previous = getPreviousStepKey(formSequence, activeFormStep);
    if (previous === EXIT_STEP) {
      // Navigate; useBlocker opens Leave Consultation when a draft can still save.
      navigate("/rhu/patients");
      return;
    }
    setFormStep(previous);
  }

  async function handleContinue() {
    const errors = validateCurrent();
    if (setValidationErrorsAndFocus(errors)) return;
    if (wizardPhase === WIZARD_REVIEW) {
      if (!canFinalize) {
        toast.error("This account cannot finalize the consultation.");
        return;
      }
      if (paperIntake && !paperVerified) {
        toast.error("Confirm that the encoded clinical details match the attached paper form before finalizing.");
        return;
      }
      void saveRecord();
      return;
    }
    if (wizardPhase === WIZARD_NEXT) {
      if (nextScreen === NEXT_STEP && includeTb) {
        setNextScreen(TB_INTAKE_STEP);
        return;
      }
      // Legacy drafts may still land on FORM_4B_STEP; remap away from removed Form 4B.
      if (nextScreen === FORM_4B_STEP) {
        if (includeTb) {
          setNextScreen(TB_INTAKE_STEP);
          return;
        }
        setWizardPhase(WIZARD_REVIEW);
        return;
      }
      setWizardPhase(WIZARD_REVIEW);
      return;
    }
    const next = getNextStepKey(formSequence, activeFormStep);
    if (next === NEXT_STEP) {
      if (!canFinalize) {
        // Option A RHU handoff: flush encoder progress and transition paper draft
        // to `review` so RHU Doctors see it under "Ready for Doctor".
        if (paperIntake) {
          try {
            await autosave.flushBeforeLeave?.();
            const identity = autosave.getDraftIdentity?.() || activeDraft;
            if (identity?.id && identity?.version && identity.reviewState !== "review") {
              await transitionDraft(identity.id, "submit", identity.version);
            }
            queryClient.invalidateQueries({ queryKey: queryKeys.paperIntakes("rhu") });
            queryClient.invalidateQueries({ queryKey: ["paper-intake-summary", "rhu"] });
            bypassLeaveGuardRef.current = true;
            toast.success("Encoded assessment saved and marked Ready for Doctor.");
            navigate("/rhu/for-encoding?tab=for_review");
            return;
          } catch (error) {
            toast.error(error?.message || "Unable to hand off consultation to doctor.");
            return;
          }
        }
        toast.success("Assessment saved. A clinician with finalize access can diagnose and close this visit.");
        navigate("/rhu/patients");
        return;
      }
      setWizardPhase(WIZARD_NEXT);
      setNextScreen(NEXT_STEP);
      return;
    }
    setFormStep(next);
  }

  function handleMaternalChange(field, value) {
    clearError(`maternalData.${field}`);
    setMaternalData((prev) => ({ ...prev, [field]: value }));
  }

  function handleNestedMaternalChange(group, field, value) {
    setMaternalData((prev) => ({
      ...prev,
      [group]: {
        ...(prev[group] || EMPTY_MATERNAL_DATA[group] || {}),
        [field]: value,
      },
    }));
  }

  function handleRiskAssessmentChange(key, checked) {
    setMaternalData((previous) => ({
      ...previous,
      riskAssessment: applyRiskFactorChange(previous.riskAssessment, key, checked),
    }));
  }

  function applyPrenatalPrefill() {
    if (!prenatalEnrollment.enrolled || !prenatalEnrollment.prefill) return;
    const prefill = prenatalEnrollment.prefill;
    setMaternalData((current) => (current.lmp ? current : prefill));
    // Seed identity dates once; applyPregnancyDating refreshes auto EDC/AOG
    // (including legacy 280-day EDC → Naegele) without freezing stale values.
    setExpectedDeliveryDate((current) => current || prefill.expectedDeliveryDate || "");
    setAog((current) => current || prefill.aog || "");
    if (!pregnancyDatingRef.current.autoEdd && !pregnancyDatingRef.current.autoAog) {
      pregnancyDatingRef.current = seedPregnancyDatingTrackers({
        lmp: prefill.lmp || "",
        edc: prefill.expectedDeliveryDate || "",
        aog: prefill.aog || "",
        visitDate: rhuVisitDate,
      });
    }
  }

  function structuredPrescriptionErrors() {
    return { ...prescriptionErrors(prescriptions, diagnoses), ...(prescriptionEditor?.draft ? { prescriptions: "Save or cancel the open prescription before completing the consultation." } : {}) };
  }

  function serviceUsageAndLegacyErrors() {
    const errors = {
      ...serviceUsageErrors(serviceUsages, selectedPrograms),
    };
    if (legacyServiceOnlyPrescriptions(prescriptions).length > 0 && !legacyServicePrescriptionReviewed) {
      errors.legacyServicePrescriptionReviewed =
        "Review legacy service-linked prescriptions before completing this consultation.";
    }
    return errors;
  }

  function handlePrescriptionsChange(next) {
    setPrescriptions(normalizePrescriptions(next));
    clearErrorsStartingWith(["prescriptions"]);
  }

  function handleServiceUsagesChange(next) {
    setServiceUsages(normalizeServiceUsages(next));
    clearErrorsStartingWith(["serviceUsages"]);
  }

  function handleDiagnosisChange(next) {
    setDiagnoses((current) => current.map((row) => (row.id === next.id ? {
      ...next,
      laboratoryEvidenceConfirmed: row.receivingBhcId !== next.receivingBhcId || row.nextAction !== next.nextAction || row.name !== next.name
        ? false : next.laboratoryEvidenceConfirmed,
    } : row)));
    const action = diagnosisNextAction(next);
    const purposeKey = entryPurposeKey(next.id);
    setFollowUpSchedules((current) => {
      const rest = current.filter((item) => item.purposeKey !== purposeKey);
      if (action !== "rhu_follow_up") return rest;
      const existing = current.find((item) => item.purposeKey === purposeKey);
      return [...rest, existing || {
        purposeKey,
        purpose: next.name || "RHU follow-up",
        date: "",
        time: "",
        predecessorTaskId: null,
        sourceEntryId: next.id,
      }];
    });
  }

  function handleDiagnosisFollowUp(entryId, next) {
    const purposeKey = entryPurposeKey(entryId);
    setFollowUpSchedules((current) => {
      const rest = current.filter((item) => item.purposeKey !== purposeKey);
      if (!next) return rest;
      return [...rest, {
        purposeKey,
        purpose: next.purpose || "",
        date: next.date || "",
        time: next.time || "",
        predecessorTaskId: null,
        sourceEntryId: entryId,
      }];
    });
  }

  function handleRemoveDiagnosis(id) {
    setDiagnoses((current) => current.filter((row) => row.id !== id));
    const purposeKey = entryPurposeKey(id);
    setFollowUpSchedules((current) => current.filter((item) => item.purposeKey !== purposeKey));
  }

  function handleServiceNextAction(program, action) {
    setFollowUpSchedules((current) => pruneServiceSchedules(applyServiceNextAction(program, action, current), selectedPrograms));
    setServiceHandoffs((current) => pruneServiceHandoffs(applyServiceHandoff(program, action, current), selectedPrograms));
  }

  function handleServiceFollowUp(program, next) {
    handleServiceNextAction(program, "schedule");
    const purposeKey = `service:${String(program || "").trim().toLowerCase().replace(/\s+/g, "-")}`;
    setFollowUpSchedules((current) => current.map((item) => (
      item.purposeKey === purposeKey
        ? { ...item, purpose: next.purpose || item.purpose, date: next.date || "", time: next.time || "" }
        : item
    )));
  }

  function handleServiceHandoffChange(program, patch) {
    setServiceHandoffs((current) => pruneServiceHandoffs(
      updateServiceHandoff(program, patch, applyServiceHandoff(program, "manage_to_bhc", current)),
      selectedPrograms,
    ));
  }

  function handleServiceSupportingLabsChange(program, selected) {
    setServiceSupportingLabs((current) => pruneServiceSupportingLabs(
      applyServiceSupportingLabs(program, selected, current),
      selectedPrograms,
    ));
  }

  function handleProgramSelect(key) {
    const program = wizardPrograms.find((item) => item.key === key);
    if (assessmentLocked || !program || program.disabled || program.hideAction || (program.restriction && !selectedPrograms.includes(key))) return;
    const next = toggleConsultationProgram(selectedPrograms, primaryProgram, key);
    setSelectedPrograms(next.selectedPrograms);
    setPrimaryProgram(next.primaryProgram);
    clearErrorsStartingWith(["healthRecordType"]);
    setFollowUpSchedules((current) => pruneServiceSchedules(current, next.selectedPrograms));
    setServiceHandoffs((current) => pruneServiceHandoffs(current, next.selectedPrograms));
    setServiceSupportingLabs((current) => pruneServiceSupportingLabs(current, next.selectedPrograms));
    setServiceUsages((current) =>
      normalizeServiceUsages(current).filter((row) => next.selectedPrograms.includes(row.serviceProgram)),
    );
    if (key === "Maternal" && next.selectedPrograms.includes("Maternal")) {
      applyPrenatalPrefill();
    }
  }

  function buildRhuMaternalPayload() {
    const thisVisitImmunization = {
      ...EMPTY_MATERNAL_DATA.immunizationThisVisit,
      ...(maternalData.immunizationThisVisit || {}),
    };
    const riskFlags = getMaternalRiskFlags({
      birthdate: patient?.birthdate || patient?.birthDate || patient?.dateOfBirth,
      visitHeight: height,
      recordedHeight: getLatestRecordedHeight(patientRecords),
      referenceDate: new Date(),
    });
    return {
      ...mergeMaternalData(maternalData),
      ...withLaboratoryEntries(maternalData.laboratoryEntries),
      expectedDeliveryDate,
      aog,
      previousFpMethodUsed: historicalFpMethod.method || maternalData.previousFpMethodUsed || "",
      previous_fp_method_used: historicalFpMethod.method || maternalData.previousFpMethodUsed || "",
      previousFpMethodOther: historicalFpMethod.other || maternalData.previousFpMethodOther || "",
      previous_fp_method_other: historicalFpMethod.other || maternalData.previousFpMethodOther || "",
      riskAssessment: applyRiskFlags(
        {
          ...EMPTY_MATERNAL_DATA.riskAssessment,
          ...sanitizeRiskAssessment(maternalData.riskAssessment),
        },
        riskFlags,
      ),
      immunizationThisVisit: thisVisitImmunization,
      tetanusToxoidStatus: {
        ...EMPTY_MATERNAL_DATA.tetanusToxoidStatus,
        ...(maternalData.tetanusToxoidStatus || {}),
        ...thisVisitDoseEntry(thisVisitImmunization, "tetanusToxoidStatus"),
      },
      tetanusDiphtheriaStatus: {
        ...EMPTY_MATERNAL_DATA.tetanusDiphtheriaStatus,
        ...(maternalData.tetanusDiphtheriaStatus || {}),
        ...thisVisitDoseEntry(thisVisitImmunization, "tetanusDiphtheriaStatus"),
      },
      tpal: [maternalData.term || 0, maternalData.preterm || 0, maternalData.abortion || 0, maternalData.living || 0].join("-"),
    };
  }

  async function saveRecord() {
    const restrictedService = selectedPrograms
      .map((key) => consultationProgramRestriction(key, patient, rhuVisitDate))
      .find(Boolean);
    if (restrictedService) {
      goToStepKey(INTERVIEW_STEP);
      setValidationErrorsAndFocus({ healthRecordType: restrictedService });
      return;
    }
    const errors = {
      ...laboratoryErrors(laboratoryTests),
      ...rhuTbAssessmentErrors(diagnoses, { registry, canConfirmTb }),
      ...validateCurrent(),
      ...(String(chiefComplaint).trim() ? {} : { chiefComplaint: "Chief complaint is required." }),
      ...(canViewBackground
        ? stagedHistoryErrors(historyUpdateForSave(), { sections: ["family", "medical", "social"] })
        : {}),
      ...(selectedPrograms.includes("Maternal") && canViewBackground
        ? stagedHistoryErrors(historyUpdateForSave(), { sections: ["obstetric"] })
        : {}),
      ...vitalSignsErrors({ systolicBp, diastolicBp, pulse, spo2, temp, weight, height, fbs }),
      ...(selectedPrograms.includes("Maternal") && prenatalIntent === "enroll" && !String(maternalData.lmp || "").trim()
        ? { "maternalData.lmp": "Record the last menstrual period to enroll in Maternal Care." }
        : {}),
      ...rhuCarePlanErrors(diagnoses, {
        schedules: followUpSchedules,
        catchmentBhcIds: catchmentBhcs.map((bhc) => bhc.id),
        isReferralVisit: isReferredRhuVisit(visit),
        conditions: openConditions,
      }),
      ...serviceHandoffErrors(serviceHandoffs, {
        selectedPrograms,
        catchmentBhcIds: catchmentBhcs.map((bhc) => bhc.id),
      }),
      ...followUpScheduleErrors({ extraSchedules: followUpSchedules }),
      ...structuredPrescriptionErrors(),
      ...serviceUsageAndLegacyErrors(),
    };
    if (Object.keys(errors).length) {
      const first = findFirstErrorStepKey(errors, stepOrder, stepOptions);
      if (first) goToStepKey(first);
      setValidationErrorsAndFocus(errors);
      return;
    }
    const isWalkIn = visit?.source === "walk_in";
    setSaving(true);
    try {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        await autosave.persistLocalNow();
        throw new Error("Reconnect before completing this consultation. Your progress remains available here.");
      }
      if (RHU_DRAFTS_ENABLED && !(await autosave.flushBeforeLeave())) {
        await autosave.persistLocalNow();
        throw new Error("The latest changes have not synced. Keep this consultation open and retry synchronization before completing it.");
      }
      let resolvedParentHealthRecordId = parentHealthRecordId;
      let continuedTasks = [];
      if (linkedFollowUpTaskIds.length) {
        const activeTasks = await getFollowUpTasks({ patient_id: patientId, active: true });
        continuedTasks = linkedFollowUpTaskIds
          .map((id) => {
            const task = activeTasks.find((row) => Number(row.id) === Number(id));
            if (!task) return null;
            return {
              ...task,
              purposeKey: task.purposeKey || task.purpose_key || "",
            };
          })
          .filter(Boolean);
        if (!resolvedParentHealthRecordId) {
          const primary = continuedTasks[0] || (linkedFollowUpTaskId ? await getFollowUpTask(linkedFollowUpTaskId) : null);
          resolvedParentHealthRecordId = Number(primary?.healthRecordId || primary?.originalHealthRecordId) || null;
          if (resolvedParentHealthRecordId) setParentHealthRecordId(resolvedParentHealthRecordId);
        }
      }
      if (linkedFollowUpTaskIds.length && !resolvedParentHealthRecordId) {
        throw new Error("This follow-up visit is missing its parent consultation link. Reopen the pending follow-up from Today's Queue and try again.");
      }
      const savedDiagnoses = diagnosesForRhuSave(excludePriorReportSelections(
        diagnoses, reportedFollowUpDiagnosisIds(continuedTasks, patientRecords),
      ));
      const completedPreviousMethod = familyPlanningData.previousMethod ||
        (linkedFollowUpTaskIds.length ? getInitialVisitFpMethod(patientRecords, resolvedParentHealthRecordId) : "");
      const scheduledReturns = attachPredecessors(
        pruneServiceSchedules(followUpSchedules, selectedPrograms)
          .filter((item) => String(item?.date || "").trim() && String(item?.purpose || "").trim()),
        continuedTasks,
      );
      const hasRhuFollowUp = isWalkIn && (
        savedDiagnoses.some((entry) => entry.nextAction === "rhu_follow_up")
        || scheduledReturns.some((item) => item.purposeKey === "visit" || String(item.purposeKey || "").startsWith("entry:") || String(item.purposeKey || "").startsWith("service:"))
      );
      const firstSchedule = scheduledReturns.find((item) => item.date) || scheduledReturns[0];
      const recordInput = {
          patientId: Number(patientId),
          consultationWorkflow: "rhu_itr_v1",
          category: classificationForPrimaryProgram(primaryProgram),
          rhuVisitId: visit.id,
          chiefComplaint,
          summaryOfPresentIllness,
          monitoringData: {
            additionalConcern: additionalConcernPayload({ show: isReferred && showAdditionalConcern, chiefComplaint: additionalChiefComplaint, historyOfPresentIllness: additionalHistoryOfPresentIllness }),
            ...(nutritionIntent ? { nutritionIntent } : {}),
            prescriptions: prescriptionsForSave(prescriptions),
            ...(serviceUsagesForSave(serviceUsages).length
              ? { serviceUsages: serviceUsagesForSave(serviceUsages) }
              : {}),
          },
          physicalExam,
          laboratoryTests,
          bodyFindings,
          bodyFindingReassessments,
          systolicBp,
          diastolicBp,
          temperature: temp,
          pulse,
          spo2,
          weight,
          height,
          fbs,
          treatmentNotes,
          medication: treatmentNotes,
          assessmentNotes: restoredAssessmentNotes,
          diagnoses: savedDiagnoses,
          prescriptionText,
          tbData: includeTb ? tbData : null,
          maternalData: selectedPrograms.includes("Maternal") ? buildRhuMaternalPayload() : null,
          // Top-level mirrors keep toPayload from dropping nested pregnancy fields.
          lmp: selectedPrograms.includes("Maternal") ? (maternalData.lmp || null) : undefined,
          expectedDeliveryDate: selectedPrograms.includes("Maternal") ? expectedDeliveryDate : undefined,
          aog: selectedPrograms.includes("Maternal") ? aog : undefined,
          prenatalIntent: selectedPrograms.includes("Maternal") ? prenatalIntent : undefined,
          familyPlanningData: selectedPrograms.includes("Family Planning")
            ? {
                ...familyPlanningData,
                previousMethod: completedPreviousMethod,
                previous_method: completedPreviousMethod,
              }
            : null,
          immunizationData: selectedPrograms.includes("EPI")
            ? {
                vaccineEntries: immunizationEntries,
                breastfeedingMonitoring: immunizationBreastfeeding,
                cpabAssessment,
                maternalTtTdEvidence,
              }
            : null,
          consultationNotes: selectedPrograms.includes("EPI") ? immunizationRemarks : undefined,
          selectedPrograms,
          primaryProgram,
          followUpSchedules: scheduledReturns,
          followUpStatus: hasRhuFollowUp ? "Follow-up Required" : "",
          followUpDate: hasRhuFollowUp ? (firstSchedule?.date || "") : "",
          followUpTime: hasRhuFollowUp ? (firstSchedule?.time || "") : "",
          followUpReason: hasRhuFollowUp ? (firstSchedule?.purpose || "") : "",
          followUpTaskId: linkedFollowUpTaskId || undefined,
          visitType: linkedFollowUpTaskIds.length ? "follow_up_visit" : "initial_consultation",
          parentHealthRecordId: linkedFollowUpTaskIds.length ? resolvedParentHealthRecordId : undefined,
          carePlan: {
            rhu_follow_up: Boolean(hasRhuFollowUp),
            manage_to_bhc: savedDiagnoses.some((entry) => entry.nextAction === "manage_to_bhc"),
            continued_follow_up_task_ids: linkedFollowUpTaskIds,
            service_handoffs: serviceHandoffsForSave(serviceHandoffs, selectedPrograms),
            service_supporting_labs: serviceSupportingLabsForSave(serviceSupportingLabs, selectedPrograms),
          },
          backgroundUpdate: canViewBackground
            ? toRecordBackgroundUpdate(omitHiddenSocialFromUpdate(backgroundUpdate, patient, new Date(), { includeBhcProfileFields: false }))
            : undefined,
          ...(paperIntake?.visit_date ? { dateRecorded: paperIntake.visit_date, date_recorded: paperIntake.visit_date } : {}),
          ...visitAnswerRecordFields({ informant, similarIllness, allowed: canViewBackground }),
        };
      const fingerprint = JSON.stringify(recordInput);
      if (officialSubmission.current?.fingerprint !== fingerprint) officialSubmission.current = { fingerprint, idempotencyKey: createIdempotencyKey() };
      const finalDraft = autosave.getDraftIdentity();
      const record = await createRhuHealthRecord(recordInput,
        {
          idempotencyKey: officialSubmission.current.idempotencyKey,
          draftId: finalDraft?.id || activeDraft?.id,
          draftVersion: finalDraft?.version || activeDraft?.version,
          consultationUuid,
          draftOwnerContext: recoveryOwner,
        },
      );
      try { await autosave.completeConsultation(); }
      catch { /* Finalized record is saved; draft cleanup can retry later. */ }
      setSaveSuccess({ recordId: record.id, hasPrescription: savedPrescriptionRows(record).length > 0 });
      queryClient.invalidateQueries({ queryKey: ["rhu-consultation-records", patientId] });
      queryClient.invalidateQueries({ queryKey: ["body-finding-history", String(patientId)] });
      queryClient.invalidateQueries({ queryKey: ["patient-records-height"] });
      queryClient.invalidateQueries({ queryKey: ["health-records"] });
      if (paperIntake) {
        queryClient.invalidateQueries({ queryKey: queryKeys.paperIntakes("rhu") });
        queryClient.invalidateQueries({ queryKey: ["paper-intake-summary", "rhu"] });
        queryClient.invalidateQueries({ queryKey: queryKeys.rhuVisits() });
      }
      if (patientId) {
        queryClient.invalidateQueries({ queryKey: queryKeys.careOverview(patientId) });
        if (canViewBackground && backgroundUpdate?.sections?.social) {
          queryClient.invalidateQueries({ queryKey: queryKeys.patientDetails("rhu", patientId) });
          queryClient.invalidateQueries({ queryKey: consultationPatientQueryKey(patientId) });
          queryClient.invalidateQueries({ queryKey: queryKeys.patientBackgroundHistory(patientId) });
        }
      }
    } catch (error) {
      const fieldErrors = remapServerErrorKeys(error?.errors || {}, diagnoses, { workflow: "rhu_itr_v1", schedules: followUpSchedules });
      if (fieldErrors.laboratoryEvidence || fieldErrors.laboratoryEvidenceConfirmed) {
        goToStepKey(NEXT_STEP);
      }
      const first = findFirstErrorStepKey(fieldErrors, stepOrder, stepOptions);
      if (first) goToStepKey(first);
      setValidationErrorsAndFocus(fieldErrors);
      toast.error(error?.message || "Unable to save this consultation.");
    } finally {
      setSaving(false);
    }
  }

  const wizardPrograms = lockProgramsWhilePatientLoads(
    Object.keys(PROGRAM_CLASSIFICATIONS).map((key) => {
      const continuedService = continuedPrograms.includes(key);
      const maternalCopy = key === "Maternal"
        ? prenatalProgramCopy({
            enrolled: prenatalEnrollment.enrolled,
            included: selectedPrograms.includes("Maternal"),
          })
        : null;
      const nutritionCopy = key === "Nutrition"
        ? nutritionProgramCopy({
            enrolled: nutritionPanelEnrolled,
            included: nutritionSelected,
            status: nutritionPanelStatus,
          })
        : null;
      return {
        key,
        title: key === "EPI" ? "Child Health / EPI" : key === "Maternal" ? maternalCopy.title : nutritionCopy?.title || key,
        description: key === "Maternal" ? maternalCopy.description : nutritionCopy?.description || "",
        enrollLabel: maternalCopy?.enrollLabel || nutritionCopy?.enrollLabel || programEnrollLabel(key),
        statusLabel: continuedService ? "Active" : maternalCopy?.statusLabel || nutritionCopy?.statusLabel,
        hideAction: continuedService,
        statusTone: continuedService ? "active" : maternalCopy?.statusTone || nutritionCopy?.statusTone,
        restriction: consultationProgramRestriction(key, patient, rhuVisitDate),
      };
    }),
    !patient,
    followUpsLoading,
  );
  const interviewHistorySections = ["family", "medical", "social"];
  const informantErrors = visitAnswerErrorMessages(
    Object.fromEntries(Object.entries(validationErrors).filter(([key]) => key.startsWith("informant"))),
  );
  const similarIllnessErrors = historyErrorMessages(
    Object.fromEntries(Object.entries(validationErrors).filter(([key]) => key.startsWith("similar_illness"))),
    { withSection: true },
  );
  const backgroundUpdateErrors = Object.fromEntries(
    Object.entries(validationErrors).filter(([key]) => key.startsWith("background_update")),
  );
  const historyPanelErrors = canViewBackground
    ? [
        ...historyErrorMessages(backgroundUpdateErrors, { withSection: true }).filter((error) => error.section !== "obstetric"),
        ...similarIllnessErrors,
      ]
    : [];
  const obstetricHistoryErrors = canViewBackground
    ? historyErrorMessages(backgroundUpdateErrors, { withSection: true }).filter((error) => error.section === "obstetric")
    : [];
  const stepHeading = resolveStepHeading({
    currentGlobalStepKey,
    activeProgramStep: programFormSteps.find((step) => step.key === activeFormStep),
    steps: consultationSteps,
    subtitles: {
      [INTERVIEW_STEP]: canViewBackground
        ? "Record the patient's reason for visit, present illness, and who gave the history."
        : "Record the patient's reason for visit and present illness.",
      [ASSESSMENT_STEP]: "Record the vital signs and examination findings for this visit.",
      [TB_INTAKE_STEP]: "Nurse TB intake fields for this visit.",
      [NEXT_STEP]: isReferredRhuVisit(visit)
        ? "Named diagnoses, treatment, and prescription. Manage to BHC sends a monitoring request; No further follow-up closes the referral with notes for the BHC."
        : "Named diagnoses, treatment, and prescription. Staff confirm given medicines on Health Commodities.",
      [REVIEW_STEP]: "Confirm the consultation before saving the record.",
    },
  });
  const stepValidationMessages = Object.values(
    pickErrorsForStep(validationErrors, currentStepKey, stepOptions),
  ).filter(Boolean);

  const reviewSections = compactReviewSections([
    {
      key: INTERVIEW_STEP,
      title: "Patient Interview",
      stepKey: INTERVIEW_STEP,
      rows: [
        patientReviewRow({ name: formatPatientName(patient) || "Patient", id: patientId }),
        { label: "Selected health services", value: selectedPrograms.map((program) => program === "Maternal" ? "Maternal Care" : program === "EPI" ? "Immunization (EPI)" : program).join(", ") },
        { label: "Primary service", value: classificationForPrimaryProgram(primaryProgram) },
        { label: "Prenatal enrollment", value: selectedPrograms.includes("Maternal") ? (prenatalIntent === "enroll" ? "Enroll" : "Continue") : "" },
        { label: "Nutrition enrollment", value: selectedPrograms.includes("Nutrition") ? (nutritionIntent === "enroll" ? "Enroll" : "Continue") : "" },
        { label: "Chief Complaint", value: chiefComplaint },
        { label: "History of Present Illness", value: summaryOfPresentIllness },
        ...(isReferred && showAdditionalConcern ? [
          { label: "Additional Chief Complaint", value: additionalChiefComplaint },
          { label: "Additional History of Present Illness", value: additionalHistoryOfPresentIllness },
        ] : []),
        ...(canViewBackground ? visitAnswerRows({ informant, similarIllness }) : []),
        ...(canViewBackground ? rhuBackgroundReviewRows(historyUpdateForSave()) : []),
      ],
    },
    {
      key: ASSESSMENT_STEP,
      title: "Physical Examination",
      stepKey: ASSESSMENT_STEP,
      rows: [
        ...rhuVitalReviewRows({ systolicBp, diastolicBp, temp, pulse, spo2, weight, height, fbs, showBmi: shouldShowBmiDisplay(patient, rhuVisitDate) }),
        { label: "Physical Findings", value: physicalExam },
        ...laboratoryTests.map((entry, index) => ({ label: `Laboratory test ${index + 1}`, value: laboratorySummary(entry) })),
        { label: "Body Findings", value: formatBodyFindings(bodyFindings) },
        ...bodyFindingReassessments.map((item) => {
          const finding = previousBodyFindings.find((previous) => String(previous.sourceRecordId) === String(item.sourceRecordId) && previous.sourceFindingIndex === item.sourceFindingIndex);
          return {
            label: "Body finding reassessment",
            value: [finding ? formatBodyFindings([finding]) : `Record #${item.sourceRecordId}, finding ${item.sourceFindingIndex + 1}`, BODY_FINDING_STATUS_LABELS[item.status]].filter(Boolean).join(" — "),
          };
        }),
      ],
    },
    ...programFormSteps.map((step) => ({
      key: step.key,
      title: step.label,
      stepKey: step.key,
      rows: rhuProgramReviewRows(step.classification, {
        maternalData: step.classification === "Maternal" ? buildRhuMaternalPayload() : undefined,
        familyPlanningData: { ...familyPlanningData, previousMethod },
        immunizationEntries,
        cpabAssessment,
        maternalTtTdEvidence,
        immunizationBreastfeeding,
        immunizationRemarks,
      }),
    })),
    includeTb ? { key: TB_INTAKE_STEP, title: "TB", stepKey: TB_INTAKE_STEP, rows: clinicalReviewRows(tbData) } : null,
    {
      key: NEXT_STEP,
      title: "Diagnosis & Care Plan",
      stepKey: NEXT_STEP,
      rows: [
        ...rhuDiagnosisReviewRows(diagnoses, {
          catchmentBhcs,
          laboratoryOptions: evidenceOptions(laboratoryTests, laboratoryHistory.data || []),
        }),
        ...rhuServiceReviewRows({
          selectedPrograms,
          schedules: followUpSchedules,
          serviceHandoffs,
          serviceSupportingLabs,
          serviceUsages,
          catchmentBhcs,
          laboratoryOptions: evidenceOptions(laboratoryTests, laboratoryHistory.data || []),
        }),
        { label: "Actions taken", value: treatmentNotes },
        { label: "Saved assessment notes", value: restoredAssessmentNotes },
        ...(() => {
          const structuredPrescriptionRows = prescriptionReviewGroups(prescriptions, diagnoses).map((group) => ({
            label: group.label,
            value: group.orders.map((rx) => formatPrescriptionLine(rx)).filter(Boolean).join("; "),
          }));
          if (structuredPrescriptionRows.length) return structuredPrescriptionRows;
          return String(prescriptionText || "").trim()
            ? [{ label: "Prescription", value: prescriptionText }]
            : [];
        })(),
        ...followUpSchedules.filter((item) => item.date).map((item) => ({
          label: item.purpose || "Follow-up",
          value: [item.date, item.time].filter(Boolean).join(" · "),
        })),
      ],
    },
  ].filter(Boolean));

  if (visitError) {
    return (
      <DashboardLayout role="rhu" title="RHU Consultation">
        <ConnectionErrorState
          fullPage
          title={visitError.title}
          message={visitError.message}
          variant={visitError.variant}
          onRetry={visitError.retryable ? () => { void loadVisit({ retry: true }); } : undefined}
          retrying={visitRetrying}
        />
        <div className="flex justify-center pb-8">
          <Button type="button" variant="secondary" onClick={() => navigate("/rhu/patients")}>
            Back to Today's Queue
          </Button>
        </div>
      </DashboardLayout>
    );
  }

  if (!visit) {
    return (
      <DashboardLayout role="rhu" title="RHU Consultation">
        <HealthRecordFormSkeleton message="Loading consultation..." />
      </DashboardLayout>
    );
  }

  if (patientQuery.isError) {
    return (
      <DashboardLayout role="rhu" title="RHU Consultation">
        <ConnectionErrorState
          fullPage
          title="Patient details could not be loaded"
          message={patientQuery.error?.message || "This consultation cannot open until the patient record is available."}
          variant={errorStateVariant(patientQuery.error)}
          onRetry={() => patientQuery.refetch()}
          retrying={patientQuery.isFetching}
        />
        <div className="flex justify-center pb-8">
          <Button type="button" variant="secondary" onClick={() => navigate("/rhu/patients")}>
            Back to Today's Queue
          </Button>
        </div>
      </DashboardLayout>
    );
  }

  if (RHU_DRAFTS_ENABLED && !recoveryReady) {
    return <DashboardLayout role="rhu" title="RHU Consultation">
      {entryHandoff || recovery.checking ? (
        <HealthRecordFormSkeleton message="Loading consultation details..." />
      ) : (
        <RhuConsultationRecoveryDialog recovery={recovery} patientName={formatPatientName(patient)} onClose={() => navigate("/rhu/patients")} />
      )}
    </DashboardLayout>;
  }

  const showSidePanel = currentStepKey === INTERVIEW_STEP || currentStepKey === ASSESSMENT_STEP;
  const stepLayout = currentStepKey === ASSESSMENT_STEP ? "assessment"
    : currentStepKey === NEXT_STEP ? "care-plan"
    : currentStepKey === REVIEW_STEP ? "review" : "interview";

  const consultationHeading = (
    <header className={`ehr-consult__header ehr-consult__header--${stepLayout}`}>
      <div className="ehr-consult__heading-row">
        <div className="ehr-consult__heading-copy">
          <h2 className="ehr-consult__heading-title">{stepHeading.title}</h2>
          {stepHeading.subtitle && <p className="ehr-consult__heading-subtitle">{stepHeading.subtitle}</p>}
        </div>
        {RHU_DRAFTS_ENABLED && (
          <FormDraftStatus
            className="ehr-consult__draft-status"
            status={
              !recoveryReady
                ? (recoveryError ? "error" : "checking")
                : autosave.localStatus === "unavailable" || autosave.localStatus === "failed"
                  ? "unavailable"
                  : autosave.status === "saving"
                    ? "saving"
                    : ["conflict", "error", "offline", "retrying"].includes(autosave.status)
                      ? autosave.status
                      : autosave.hasPendingChanges
                        ? "pending"
                        : autosave.status === "saved"
                          ? "saved"
                          : "idle"
            }
            lastSavedAt={autosave.lastSavedAt}
            error={autosave.error?.message || autosave.conflict?.message || ""}
            retryLabel={autosave.status === "conflict" ? "Review draft" : "Retry"}
            onRetry={
              !recoveryReady && recoveryError
                ? recovery.retry
                : autosave.status === "conflict"
                  ? () => setDraftConflictOpen(true)
                  : autosave.status === "offline" || (autosave.status === "error" && autosave.error?.type !== "validation")
                    ? () => { void autosave.saveNow(); }
                    : undefined
            }
          />
        )}
      </div>
      {stepValidationMessages.length > 0 && (
        <div
          role="alert"
          className="mt-3 border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]"
        >
          <p>Complete the required fields before continuing.</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {stepValidationMessages.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      )}
    </header>
  );

  return (
    <DashboardLayout role="rhu" title="RHU Consultation">
      <div className={`ehr-consult ehr-consult--rhu ehr-consult--pinned${showSidePanel ? " ehr-consult--split" : ""}${paperIntake && paperDockOpen ? " xl:mr-[440px]" : ""}`}>
      <div className="ehr-consult__stage" data-consult-scroll={!showSidePanel || undefined}>
      <ConsultationWorkspaceBody>
        {!showSidePanel && consultationHeading}
        <div className={`ehr-consult__grid ehr-consult__grid--${stepLayout}${showSidePanel ? " ehr-consult__grid--panel lg:grid lg:items-start lg:gap-4" : ""}`}>
        <div className="@container min-w-0 ehr-consult__form" data-consult-scroll={showSidePanel || undefined}>
        {showSidePanel && consultationHeading}
        {paperIntake && (
          <PaperConsultationDock
            intake={paperIntake}
            dockOpen={paperDockOpen}
            onDockOpenChange={setPaperDockOpen}
            onFlagged={() => {
              bypassLeaveGuardRef.current = true;
              queryClient.invalidateQueries({ queryKey: queryKeys.paperIntakes("rhu") });
              queryClient.invalidateQueries({ queryKey: ["paper-intake-summary", "rhu"] });
              navigate("/rhu/for-encoding?tab=needs_recapture");
            }}
          />
        )}
        {wizardPhase === WIZARD_REVIEW ? (
          <div className="min-w-0 space-y-4">
            <ConsultationReviewStep
              hideHeading
              visitDate={rhuVisitDate}
              visitTime={new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
              sections={reviewSections}
              errors={Object.values(validationErrors).filter(Boolean)}
              onEditStep={(key) => goToStepKey(key)}
              notice={
                paperIntake ? (
                  <PaperReviewVerificationCard
                    intake={paperIntake}
                    verified={paperVerified}
                    onVerifiedChange={setPaperVerified}
                    onOpenViewer={() => setPaperDockOpen(true)}
                    disabled={saving}
                  />
                ) : null
              }
            />
          </div>
        ) : (
            <div className="min-w-0 space-y-4">
              {currentStepKey === INTERVIEW_STEP && isReferred && canViewBackground && (
                <RhuBhcReferralReference slip={slip} sendingBhc={sendingBhc} {...referralData} onRetry={referralData.retry} onViewFullSlip={() => setReferralSlipOpen(true)} />
              )}
              {currentStepKey === INTERVIEW_STEP && (
                <fieldset disabled={assessmentLocked} className="space-y-4">
                  <Card className="ehr-consult__sheet ehr-consult__sheet--headed">
                    <div className="border-b border-[#E5E7EB] px-4 py-2.5">
                      <h2 className="text-[14px] font-bold leading-snug text-[#111827]">{isReferred ? "Today's RHU interview" : "Chief Complaint & History of Present Illness"}</h2>
                      <p className="mt-0.5 text-xs leading-relaxed text-[#6B7280]">Why the patient is here today, in their own words and yours.</p>
                    </div>
                    <div className="p-4">
                      <div className="grid gap-4 @xl:grid-cols-2">
                        <label className="block text-xs">
                          <span className="mb-1.5 block font-semibold uppercase tracking-wide text-[#374151]">{isReferred ? "Today's RHU chief complaint *" : "Chief Complaint *"}</span>
                          <textarea name="chiefComplaint" rows={3} aria-invalid={Boolean(validationErrors.chiefComplaint)} aria-describedby={validationErrors.chiefComplaint ? "rhu-chief-complaint-error" : undefined} value={chiefComplaint} onChange={(event) => { clearError("chiefComplaint"); setChiefComplaint(event.target.value); }} className="w-full rounded-none border border-[#D1D5DB] px-3 py-2 text-sm" />
                          {validationErrors.chiefComplaint && <span id="rhu-chief-complaint-error" role="alert" className="mt-1 block text-[11px] font-medium text-[var(--color-danger)]">{validationErrors.chiefComplaint}</span>}
                        </label>
                        <label className="block text-xs">
                          <span className="mb-1.5 block font-semibold uppercase tracking-wide text-[#374151]">{isReferred ? "Today's clinical history / update" : "History of Present Illness"}</span>
                          <textarea rows={3} value={summaryOfPresentIllness} onChange={(event) => setSummaryOfPresentIllness(event.target.value)} className="w-full rounded-none border border-[#D1D5DB] px-3 py-2 text-sm" />
                        </label>
                      </div>
                    </div>
                  </Card>
                  {isReferred && (
                    <Card className="ehr-consult__sheet p-4">
                      <div className="flex flex-col gap-4">
                        <Button type="button" variant="ghost" size="sm" className="self-start" aria-expanded={showAdditionalConcern} aria-controls="rhu-additional-concern" onClick={() => setShowAdditionalConcern((shown) => !shown)}>
                          {showAdditionalConcern ? "Hide Additional Concern" : "+ Add Another Concern"}
                        </Button>
                        {showAdditionalConcern && (
                          <div id="rhu-additional-concern" className="grid gap-4 sm:grid-cols-2">
                            <label className="flex flex-col gap-1.5 text-xs font-medium text-ink-800">
                              Additional Chief Complaint (optional)
                              <textarea rows={3} maxLength={2000} value={additionalChiefComplaint} onChange={(event) => { clearError("additionalChiefComplaint"); setAdditionalChiefComplaint(event.target.value); }} aria-invalid={Boolean(validationErrors.additionalChiefComplaint)} aria-describedby={validationErrors.additionalChiefComplaint ? "rhu-additional-chief-error" : undefined} className="w-full border border-neutral-300 bg-white px-3 py-2 text-sm" />
                              {validationErrors.additionalChiefComplaint && <span id="rhu-additional-chief-error" role="alert" className="text-xs text-[var(--color-danger)]">{validationErrors.additionalChiefComplaint}</span>}
                            </label>
                            <label className="flex flex-col gap-1.5 text-xs font-medium text-ink-800">
                              Additional History of Present Illness (optional)
                              <textarea rows={3} maxLength={5000} value={additionalHistoryOfPresentIllness} onChange={(event) => { clearError("additionalHistoryOfPresentIllness"); setAdditionalHistoryOfPresentIllness(event.target.value); }} aria-invalid={Boolean(validationErrors.additionalHistoryOfPresentIllness)} aria-describedby={validationErrors.additionalHistoryOfPresentIllness ? "rhu-additional-hpi-error" : undefined} className="w-full border border-neutral-300 bg-white px-3 py-2 text-sm" />
                              {validationErrors.additionalHistoryOfPresentIllness && <span id="rhu-additional-hpi-error" role="alert" className="text-xs text-[var(--color-danger)]">{validationErrors.additionalHistoryOfPresentIllness}</span>}
                            </label>
                          </div>
                        )}
                      </div>
                    </Card>
                  )}
                  {canViewBackground && (
                    <Card className="ehr-consult__sheet ehr-consult__sheet--headed">
                      <div className="border-b border-[#E5E7EB] px-4 py-2.5">
                        <h2 className="text-[14px] font-bold leading-snug text-[#111827]" title="Informant">Informant</h2>
                        <p className="mt-0.5 text-xs leading-relaxed text-[#6B7280]">Who gave this history at this visit.</p>
                      </div>
                      <div className="p-4">
                        <InterviewVisitQuestions
                          informant={informant}
                          onInformantChange={(next) => { clearErrorsStartingWith(["informant"]); setInformant(next); }}
                          errors={informantErrors}
                        />
                      </div>
                    </Card>
                  )}
                  {canViewBackground && (
                    <PatientHistoryPanel
                      key={patientId}
                      patient={patient}
                      background={patient?.medicalBackground}
                      update={backgroundUpdate}
                      onUpdateChange={(next) => {
                        clearErrorsStartingWith(["background_update"]);
                        setBackgroundUpdate(next);
                      }}
                      informant={informant}
                      onInformantChange={setInformant}
                      similarIllness={similarIllness}
                      onSimilarIllnessChange={(next) => {
                        clearErrorsStartingWith(["similar_illness"]);
                        setSimilarIllness(next);
                      }}
                      householdEnvironment={patient?.householdEnvironment}
                      today={new Date()}
                      layout="section"
                      loading={patientQuery.isLoading}
                      showGeneral={false}
                      sections={interviewHistorySections}
                      showSimilarIllness
                      showEducationAndOccupation={false}
                      inline
                      initialSection="family"
                      errors={historyPanelErrors}
                      fieldErrors={backgroundUpdateErrors}
                    />
                  )}
                </fieldset>
              )}
              {currentStepKey === ASSESSMENT_STEP && isReferred && canViewBackground && !referralData.unauthorized && !referralData.loading && !referralData.loadError && !referralData.missing && (
                <RhuPreviousVitalsReference vitals={slip.vitals} sendingBhc={sendingBhc} recordedAt={referralData.record?.date_recorded || referralData.record?.dateRecorded || referralData.record?.created_at || referralData.record?.createdAt} />
              )}
              {currentStepKey === ASSESSMENT_STEP && (
                <fieldset disabled={assessmentLocked} className="space-y-4">
                  <Card className="ehr-consult__sheet p-5">
                    <div>
                      <h3 className="mb-3 text-[12px] font-bold uppercase tracking-wide text-[#111827]">Vital Signs</h3>
                      <div className="grid gap-4 @xl:grid-cols-2 @3xl:grid-cols-3">
                        <BpInputGroup
                          name="bloodPressure"
                          systolic={systolicBp}
                          diastolic={diastolicBp}
                          status={vitalSignsStatus.bloodPressure}
                          error={validationErrors.bloodPressure || validationErrors.systolicBp || validationErrors.diastolicBp}
                          onSystolicChange={(value) => { clearError("bloodPressure"); clearError("systolicBp"); setSystolicBp(value); }}
                          onDiastolicChange={(value) => { clearError("bloodPressure"); clearError("diastolicBp"); setDiastolicBp(value); }}
                        />
                        <ExamField label="Pulse Rate" name="pulse" status={vitalSignsStatus.pulse} showStatus error={validationErrors.pulse} value={pulse} onChange={(value) => { clearError("pulse"); setPulse(value); }} placeholder="bpm" />
                        <ExamField label="SpO₂" name="spo2" status={vitalSignsStatus.spo2} showStatus error={validationErrors.spo2} value={spo2} onChange={(value) => { clearError("spo2"); setSpo2(value); }} placeholder="%" />
                        <ExamField label="Weight" name="weight" error={validationErrors.weight} value={weight} onChange={(value) => { clearError("weight"); setWeight(value); }} placeholder="kg" />
                        <ExamField label="Height" name="height" error={validationErrors.height} value={height} onChange={(value) => { clearError("height"); setHeight(value); }} placeholder="cm" />
                        <ExamField label="Temperature" name="temp" status={vitalSignsStatus.temp} showStatus error={validationErrors.temp} value={temp} onChange={(value) => { clearError("temp"); setTemp(value); }} placeholder="°C" />
                        {shouldShowBmiDisplay(patient, visit?.consultationDate || visit?.date || new Date()) && (
                          <BmiOutputField weight={weight} height={height} />
                        )}
                      </div>
                      {areVitalSignsBlank({ systolicBp, diastolicBp, pulse, spo2, temp, weight, height, fbs }) && (
                        <p className="mt-2 text-xs leading-relaxed text-[#6B7280]">{EMPTY_VITALS_REMINDER}</p>
                      )}
                      <div className="mt-4">
                        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[#374151]">Additional Measurements</p>
                        <div className="grid gap-4 @xl:grid-cols-2 @3xl:grid-cols-3">
                          <ExamField
                            label="Fasting Blood Sugar (FBS) (mg/dL)"
                            name="fbs"
                            status={vitalSignsStatus.fbs}
                            showStatus
                            error={validationErrors["vital_signs.fbs"] || validationErrors.fbs}
                            value={fbs}
                            onChange={(value) => { clearError("fbs"); clearError("vital_signs.fbs"); setFbs(value); }}
                            placeholder="mg/dL"
                          />
                        </div>
                      </div>
                    </div>
                    <div className="mt-6 border-t border-[#E5E7EB] pt-4">
                      <h3 className="mb-3 text-[12px] font-bold uppercase tracking-wide text-[#111827]">Examination Findings</h3>
                      <p className="mb-3 text-xs leading-relaxed text-[#6B7280]">
                        Visit-level, non-localized findings (appearance, hydration, respiratory effort, etc.). Record location-specific findings on the body map.
                      </p>
                      <label className="block text-xs">
                        <span className="mb-1.5 block font-semibold uppercase tracking-wide text-[#374151]">General Examination Findings</span>
                        <textarea
                          rows={4}
                          value={physicalExam}
                          onChange={(event) => setPhysicalExam(event.target.value)}
                          placeholder="Appearance, hydration, respiratory effort, and other non-localized findings for this visit..."
                          className="w-full rounded-none border border-[#D1D5DB] px-3 py-2 text-sm"
                        />
                      </label>
                    </div>
                    <LaboratoryTestsEditor
                      tests={laboratoryTests}
                      onChange={(next) => {
                        clearErrorsStartingWith(["laboratoryTests", "laboratory_tests"]);
                        setLaboratoryTests(next);
                        const available = new Set(next.map(test => `current:${test.id}`));
                        setDiagnoses(current => current.map(entry => ({ ...entry, laboratoryEvidenceConfirmed: false,
                          laboratoryEvidence: (entry.laboratoryEvidence || []).filter(item => !item.reference.startsWith("current:") || available.has(item.reference)),
                          supportingLaboratoryTests: (entry.supportingLaboratoryTests || []).filter(item => !item.reference.startsWith("current:") || available.has(item.reference)),
                        })));
                        setServiceHandoffs(current => current.map(entry => ({
                          ...entry,
                          laboratoryEvidenceConfirmed: false,
                          laboratoryEvidence: (entry.laboratoryEvidence || []).filter(item => !item.reference.startsWith("current:") || available.has(item.reference)),
                        })));
                        setServiceSupportingLabs(current => pruneServiceSupportingLabs(
                          current.map(entry => ({
                            ...entry,
                            supportingLaboratoryTests: (entry.supportingLaboratoryTests || []).filter(item => !item.reference?.startsWith("current:") || available.has(item.reference)),
                          })),
                          selectedPrograms,
                        ));
                      }}
                      disabled={assessmentLocked || saving}
                      errors={validationErrors}
                    />
                    <div className="mt-6 border-t border-[#E5E7EB] pt-4">
                      <BodyFindingsList
                        findings={bodyFindings}
                        readOnly={assessmentLocked || saving || Boolean(saveSuccess)}
                        onEdit={(item) => {
                          setBodyPreviewSide(item.side);
                          setBodyDialog({ region: item.region, side: item.side, anchor: null, editingId: item.id });
                        }}
                        onRemove={(id) => setBodyFindings((current) => current.filter((item) => item.id !== id))}
                      />
                    </div>
                    {isReferred && <p className="text-xs text-neutral-600">Previous recorded findings are listed below. Record today's RHU findings on the body map and examination fields.</p>}
                    <PreviousBodyFindings
                      title="Previous Findings Reassessment"
                      findings={previousBodyFindings}
                      decisions={bodyFindingReassessments}
                      onChange={changeBodyReassessments}
                      loading={recordsQuery.isFetching}
                      loadError={recordsQuery.isError}
                      onRefresh={() => recordsQuery.refetch()}
                      errors={validationErrors}
                      readOnly={assessmentLocked || !canViewBackground || saving || Boolean(saveSuccess)}
                    />
                  </Card>
                </fieldset>
              )}
              {programFormSteps.some((step) => step.key === currentStepKey) && currentStepKey === programStepKey("Immunization") && (
                <fieldset disabled={assessmentLocked}>
                  <ImmunizationVisitFields
                    vaccineOptions={CHILD_VACCINE_OPTIONS}
                    birthDate={patient?.birthdate || patient?.birthDate || patient?.dateOfBirth}
                    visitDate={rhuVisitDate}
                    entries={immunizationEntries}
                    temperature={temp}
                    pulse={pulse}
                    spo2={spo2}
                    weight={weight}
                    height={height}
                    breastfeedingMonitoring={immunizationBreastfeeding}
                    consultationNotes={immunizationRemarks}
                    errors={validationErrors}
                    onTemperatureChange={setTemp}
                    onPulseChange={setPulse}
                    onSpo2Change={setSpo2}
                    onWeightChange={setWeight}
                    onHeightChange={setHeight}
                    onBreastfeedingChange={(monthKey, checked) => {
                      setImmunizationBreastfeeding((current) => ({
                        ...current,
                        [monthKey]: checked,
                      }));
                    }}
                    onAddVaccineEntry={(entry) => {
                      setImmunizationEntries((current) => [...current, entry]);
                    }}
                    onRemoveVaccineEntry={(entry, index) => {
                      setImmunizationEntries((current) =>
                        current.filter((row, rowIndex) => (
                          Number.isInteger(index) ? rowIndex !== index : row.vaccineName !== entry?.vaccineName
                        )),
                      );
                    }}
                    onVaccineFieldChange={(name, field, value, index) => {
                      setImmunizationEntries((current) =>
                        current.map((entry, rowIndex) => {
                          if (Number.isInteger(index)) {
                            return rowIndex === index ? { ...entry, [field]: value } : entry;
                          }
                          return entry.vaccineName === name ? { ...entry, [field]: value } : entry;
                        }),
                      );
                    }}
                    cpabAssessment={cpabAssessment}
                    maternalTtTdEvidence={maternalTtTdEvidence}
                    onCpabAssessmentChange={setCpabAssessment}
                    onMaternalEvidenceChange={setMaternalTtTdEvidence}
                    onNotesChange={setImmunizationRemarks}
                    hideBasicMonitoring
                    medicinesSlot={null}
                  />
                </fieldset>
              )}
              {programFormSteps.some((step) => step.key === currentStepKey) && currentStepKey === programStepKey("Maternal") && (
                <fieldset disabled={assessmentLocked}>
                  <PrenatalAssessmentForm
                    laboratoryContext="rhu"
                    laboratoryTests={[...laboratoryTests, ...(laboratoryHistory.data || [])]}
                    maternalData={maternalData}
                    expectedDeliveryDate={expectedDeliveryDate}
                    aog={aog}
                    onMaternalChange={handleMaternalChange}
                    onNestedChange={handleNestedMaternalChange}
                    onRiskChange={handleRiskAssessmentChange}
                    onExpectedDeliveryDateChange={setExpectedDeliveryDate}
                    onAogChange={setAog}
                    locked={assessmentLocked}
                    errors={validationErrors}
                    patient={patient}
                    background={patient?.medicalBackground}
                    backgroundUpdate={backgroundUpdate}
                    onBackgroundUpdateChange={(next) => {
                      clearErrorsStartingWith(["background_update"]);
                      setBackgroundUpdate(next);
                    }}
                    historyErrors={obstetricHistoryErrors}
                    fieldErrors={backgroundUpdateErrors}
                    includeObstetricHistory={canViewBackground}
                    prenatalHistory={prenatalHistory}
                  />
                </fieldset>
              )}
              {programFormSteps.some((step) => step.key === currentStepKey) && currentStepKey === programStepKey("Family Planning") && (
                <fieldset disabled={assessmentLocked} className="ehr-consult__sheet p-5">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs">
                      <span className="mb-1 block font-semibold uppercase tracking-wide text-[#374151]">Client type</span>
                      <input value={familyPlanningData.clientType} onChange={(event) => setFamilyPlanningData((current) => ({ ...current, clientType: event.target.value }))} className="h-9 w-full rounded-none border border-[#D1D5DB] px-3 text-sm" />
                    </label>
                    <PreviousMethodSelect
                      patient={patient}
                      value={previousMethod}
                      hasLinkedDefault={Boolean(initialVisitFpMethod)}
                      onChange={(value) => setFamilyPlanningData((current) => ({ ...current, previousMethod: value }))}
                    />
                    <label className="block text-xs">
                      <span className="mb-1 block font-semibold uppercase tracking-wide text-[#374151]">Method used</span>
                      <input value={familyPlanningData.methodUsed} onChange={(event) => setFamilyPlanningData((current) => ({ ...current, methodUsed: event.target.value }))} className="h-9 w-full rounded-none border border-[#D1D5DB] px-3 text-sm" />
                    </label>
                  </div>
                </fieldset>
              )}
              {currentStepKey === TB_INTAKE_STEP && (
                <fieldset disabled={assessmentLocked}>
                  {existingTbCase?.tbCaseNumber ? (
                    <p className="mb-3 text-sm text-[#545F73]">
                      Referencing registered TB case <span className="font-semibold text-[#0B1C30]">{existingTbCase.tbCaseNumber}</span>. A new case number is not requested.
                    </p>
                  ) : null}
                  <TbTreatmentCardForm
                    laboratoryContext="rhu"
                    laboratoryTests={[...laboratoryTests, ...(laboratoryHistory.data || [])]}
                    value={tbData}
                    onChange={(next) => { clearErrorsStartingWith(["tbData", "tb_data"]); setTbData(next); }}
                    errors={validationErrors}
                    mode="encode"
                    readOnly
                    referenceCaseNumber={existingTbCase?.tbCaseNumber || ""}
                  />
                </fieldset>
              )}
              {currentStepKey === NEXT_STEP && (
                <fieldset disabled={clinicalLocked} className="min-w-0">
                  <RhuDiagnosisCarePlanSection
                    reportedDiagnosisIds={reportedDiagnosisIds}
                    laboratoryOptions={evidenceOptions(laboratoryTests, laboratoryHistory.data || [])}
                    laboratoryLoading={laboratoryHistory.isFetching}
                    laboratoryError={laboratoryHistory.isError}
                    onRefreshLaboratory={() => { laboratoryHistory.refetch(); }}
                    onUpdateCurrentLaboratoryTest={(next) => {
                      clearErrorsStartingWith(["laboratoryTests", "laboratory_tests"]);
                      setLaboratoryTests((current) => current.map((entry) => (entry.id === next.id ? { ...entry, ...next } : entry)));
                    }}
                    canUpdateHistoricalLaboratory={access.can("records.correct")}
                    diagnoses={diagnoses}
                    diagnosisDraft={diagnosisDraft}
                    onDiagnosisDraftChange={setDiagnosisDraft}
                    onAddDiagnosis={(entry) => {
                      setDiagnoses((current) => [...current, entry]);
                      setDiagnosisDraft("");
                    }}
                    onChangeDiagnosis={handleDiagnosisChange}
                    onRemoveDiagnosis={handleRemoveDiagnosis}
                    monitoredNames={monitoredNames}
                    schedules={followUpSchedules}
                    onFollowUpChange={handleDiagnosisFollowUp}
                    conditions={openConditions}
                    catchmentBhcs={catchmentBhcs}
                    isReferralVisit={isReferredRhuVisit(visit)}
                    selectedPrograms={selectedPrograms}
                    serviceHandoffs={serviceHandoffs}
                    serviceSupportingLabs={serviceSupportingLabs}
                    onServiceNextAction={handleServiceNextAction}
                    onServiceFollowUp={handleServiceFollowUp}
                    onServiceHandoffChange={handleServiceHandoffChange}
                    onServiceSupportingLabsChange={handleServiceSupportingLabsChange}
                    treatmentNotes={treatmentNotes}
                    onTreatmentNotesChange={setTreatmentNotes}
                    prescriptions={prescriptions}
                    prescriptionEditor={prescriptionEditor}
                    onPrescriptionEditorChange={setPrescriptionEditor}
                    onPrescriptionsChange={handlePrescriptionsChange}
                    vaccineEntries={immunizationEntries}
                    serviceUsages={serviceUsages}
                    onServiceUsagesChange={handleServiceUsagesChange}
                    legacyServicePrescriptionReviewed={legacyServicePrescriptionReviewed}
                    onLegacyServicePrescriptionReviewedChange={setLegacyServicePrescriptionReviewed}
                    registry={registry}
                    existingTbCase={existingTbCase}
                    canConfirmTb={canConfirmTb}
                    establishedLock={establishedLock}
                    conditionReferences={conditionReferences}
                    errors={validationErrors}
                    disabled={clinicalLocked}
                  />
                </fieldset>
              )}
            </div>
        )}
        </div>
              {currentStepKey === INTERVIEW_STEP && (
                <fieldset disabled={assessmentLocked} className="contents">
                <ConsultationProgramPanel
                  heading="Health Services"
                  programs={wizardPrograms}
                  selected={selectedPrograms}
                  primary={primaryProgram}
                  onSelect={handleProgramSelect}
                  onPrimaryChange={setPrimaryProgram}
                  error={validationErrors.healthRecordType}
                />
                </fieldset>
              )}
              {currentStepKey === ASSESSMENT_STEP && (
                <BodyPreviewPanel
                  findings={bodyFindings}
                  previousFindings={previousBodyFindings}
                  reassessments={bodyFindingReassessments}
                  onReassess={changeBodyReassessments}
                  reassessmentDisabled={!canViewBackground || recordsQuery.isFetching || recordsQuery.isError}
                  readOnly={assessmentLocked || saving || Boolean(saveSuccess)}
                  sex={patient?.sex}
                  birthDate={patient?.birthdate || patient?.birthDate || patient?.dateOfBirth}
                  side={bodyPreviewSide}
                  onSideChange={setBodyPreviewSide}
                  onChange={setBodyFindings}
                  dialog={bodyDialog}
                  onDialogChange={setBodyDialog}
                />
              )}
        </div>
      </ConsultationWorkspaceBody>
      </div>
        <ConsultationActionBar
          onPrevious={handlePrevious}
          previousLabel={currentStepKey === INTERVIEW_STEP ? "Back to Queue" : "Previous"}
          onContinue={handleContinue}
          continueLabel={wizardPhase === WIZARD_REVIEW ? "Finalize Consultation" : "Next"}
          continueBusy={saving}
          continueBusyLabel="Saving..."
          continueDisabled={
            !recoveryReady ||
            (wizardPhase === WIZARD_REVIEW && (!canFinalize || (Boolean(paperIntake) && !paperVerified)))
          }
        />
      {isReferred && canViewBackground && referralSlipOpen && (
        <ModalShell open size="wide" title="BHC Referral Slip" onClose={() => setReferralSlipOpen(false)} bodyClassName="max-h-[min(80vh,720px)] overflow-y-auto">
          {referralData.unauthorized ? <p className="text-sm text-neutral-600">Clinical referral details are restricted to authorized RHU users.</p> : (
            <BhcReferralSlip referral={referralData.referral} record={referralData.record} patient={referralData.patient} />
          )}
        </ModalShell>
      )}
      <SuccessModal
        open={Boolean(saveSuccess) && !prescriptionPreview}
        inlineActions
        title="Health Record Saved"
        description="The visit is closed as completed. The record is on this patient's profile."
        onClose={() => {
          bypassLeaveGuardRef.current = true;
          // replace: drop the finalized consultation URL so Back cannot reopen it.
          navigate("/rhu/patients", { replace: true });
        }}
        actions={[
          {
            label: "View Health Record",
            variant: "primary",
            onClick: () => {
              bypassLeaveGuardRef.current = true;
              navigate(`/rhu/health-records/${saveSuccess.recordId}`, { replace: true });
            },
          },
          {
            label: "Back to Queue",
            onClick: () => {
              bypassLeaveGuardRef.current = true;
              navigate("/rhu/patients", { replace: true });
            },
          },
          ...(saveSuccess?.hasPrescription ? [{
            label: "Print Prescription",
            disabled: loadingPrescription,
            onClick: openPrescriptionPreview,
          }] : []),
        ]}
      />
      {prescriptionPreview && <PrescriptionPreviewModal prescription={prescriptionPreview} onClose={() => setPrescriptionPreview(null)} />}
      <FormDraftRecoveryDialog
        open={draftConflictOpen}
        title="Reload saved consultation?"
        description="Reloading replaces the unsaved changes in this tab with the server draft. Choose Keep editing to keep your current input in this tab."
        cancelLabel="Keep editing"
        resumeLabel="Reload saved draft"
        busy={recovery.busy}
        resuming={recovery.busy}
        error={recovery.error}
        onClose={() => setDraftConflictOpen(false)}
        onResume={async () => { if (await recovery.reload()) setDraftConflictOpen(false); }}
      />
      <NoticeModal
        open={leaveBlocker.state === "blocked"}
        title="Leave Consultation?"
        message={leaveError || "Your progress is saved automatically and can be resumed later."}
        closeDisabled={leavingConsultation || saving}
        onClose={() => {}}
        dismissOnBackdrop={false}
        actions={[
          {
            label: "Continue Consultation",
            variant: "secondary",
            disabled: leavingConsultation || saving,
            onClick: () => { setLeaveError(""); leaveBlocker.reset?.(); },
          },
          {
            label: leavingConsultation ? "Saving..." : "Leave & Resume Later",
            disabled: leavingConsultation || saving,
            onClick: leaveAndResumeLater,
          },
        ]}
      />
      </div>
    </DashboardLayout>
  );
}

function ExamField({ label, name, error, value, onChange, placeholder, status = "", showStatus = false }) {
  return (
    <div>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#374151]">{label}</label>
      <input
        name={name}
        value={value}
        placeholder={placeholder}
        aria-invalid={Boolean(error) || undefined}
        onChange={(event) => onChange(event.target.value)}
        className={`h-9 w-full rounded-none border px-3 text-sm outline-none ${
          error ? "border-[#DC2626] ring-2 ring-red-200" : "border-[#D1D5DB]"
        }`}
      />
      {showStatus && <VitalStatusRow status={status} label={label} />}
      {error ? <p className="mt-1 text-[11px] font-medium text-[#DC2626]">{error}</p> : null}
    </div>
  );
}

function BpInputGroup({
  systolic,
  diastolic,
  onSystolicChange,
  onDiastolicChange,
  error = "",
  status = "",
  name,
}) {
  const inputClass = error
    ? "border-[#DC2626] bg-white ring-2 ring-red-200"
    : "border-[#D1D5DB] bg-white";
  return (
    <div data-field={name}>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#374151]">
        Blood Pressure (mmHg)
      </label>
      <div className="flex items-center gap-0">
        <input
          name="systolicBp"
          type="number"
          placeholder="Systolic"
          value={systolic}
          aria-invalid={Boolean(error) || undefined}
          onChange={(event) => onSystolicChange(event.target.value)}
          className={`h-9 w-full rounded-none border px-3 text-sm outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${inputClass}`}
        />
        <div className="flex h-9 w-10 shrink-0 items-center justify-center border-y border-[#E5E7EB] bg-[#F9FAFB] text-sm font-bold text-[#6B7280]">
          /
        </div>
        <input
          name="diastolicBp"
          type="number"
          placeholder="Diastolic"
          value={diastolic}
          aria-invalid={Boolean(error) || undefined}
          onChange={(event) => onDiastolicChange(event.target.value)}
          className={`h-9 w-full rounded-none border px-3 text-sm outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${inputClass}`}
        />
      </div>
      <VitalStatusRow
        status={status}
        label="Blood Pressure"
        caption="Systolic / Diastolic"
      />
      {error ? (
        <span className="mt-1 block text-[11px] font-medium text-[#DC2626]">{error}</span>
      ) : null}
    </div>
  );
}

function BmiOutputField({ weight, height }) {
  const bmi = calculateBmi(weight, height);
  return (
    <div>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#374151]">BMI</label>
      <div className="flex h-9 w-full items-center rounded-none border border-[#E5E7EB] bg-[#F9FAFB] px-3">
        <span className="text-sm font-bold text-gray-900">{bmi === null ? "—" : formatBmi(bmi)}</span>
      </div>
    </div>
  );
}
