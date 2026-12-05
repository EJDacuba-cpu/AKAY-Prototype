import { useEffect, useId, useState } from "react";
import { Loader2, Search, UserCheck } from "lucide-react";

import ModalShell, { ModalButton } from "../../common/modals/ModalShell";
import PaperCaptureForm from "./PaperCaptureForm";
import { listPatientsPage } from "../../../services/patientService";
import { searchPatientsForCheckIn } from "../../../services/rhuVisitService";
import { formatDate } from "../../../utils/formatters";
import useAccess from "../../../hooks/useAccess";

/**
 * Standalone modal for "+ Capture Paper Form" on the For Encoding worklist
 * (also supports adding pages to an existing intake when `existingIntake` is set).
 */
export default function PaperCaptureModal({
  open,
  role = "bhc",
  existingIntake = null,
  onClose,
  onSaved,
}) {
  const formId = useId();
  const access = useAccess();
  const canRegisterPatients = access.can("patients.register");
  const [searchText, setSearchText] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState([]);
  const [searchError, setSearchError] = useState("");
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [captureNext, setCaptureNext] = useState(false);
  const [formKey, setFormKey] = useState(1);
  const [busy, setBusy] = useState(false);
  const [canSubmit, setCanSubmit] = useState(false);

  const isAddingPages = Boolean(existingIntake);
  const effectivePatientId = isAddingPages ? existingIntake.patient_id : selectedPatient?.id;
  const effectivePatientName = isAddingPages
    ? existingIntake.patient?.full_name || "Patient"
    : selectedPatient?.name || "";

  useEffect(() => {
    if (!open || isAddingPages || selectedPatient) return undefined;
    const query = searchText.trim();
    if (query.length < 2) {
      setResults([]);
      setSearchError("");
      setSearching(false);
      return undefined;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setSearchError("");
      try {
        let items = [];
        if (role === "rhu" && canRegisterPatients) {
          const rows = await searchPatientsForCheckIn(query);
          items = (rows || []).map((row) => ({
            id: row.id,
            name: row.full_name || row.name || "Patient",
            birthdate: row.birthdate || "",
            sex: row.sex || "",
          }));
        } else {
          const page = await listPatientsPage({ search: query, per_page: 10 });
          items = (page.items || []).map((row) => ({
            id: row.id,
            name: row.name || row.fullName || "Patient",
            birthdate: row.birthDate || row.birthdate || "",
            sex: row.sex || "",
          }));
        }
        if (!cancelled) setResults(items);
      } catch (error) {
        if (!cancelled) {
          setResults([]);
          setSearchError(error?.message || "Unable to search registered patients.");
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, isAddingPages, selectedPatient, searchText, role, canRegisterPatients]);

  if (!open) return null;

  async function handleSaved(intake) {
    await onSaved?.(intake, { captureNext });
    if (captureNext && !isAddingPages) {
      setSelectedPatient(null);
      setSearchText("");
      setResults([]);
      setCaptureNext(false);
      setFormKey((k) => k + 1);
    } else {
      onClose?.();
    }
  }

  return (
    <ModalShell
      open={open}
      title={isAddingPages ? "Add Paper Form Pages" : "Capture Paper Form (Encode Later)"}
      subtitle={
        isAddingPages
          ? `Add clearer or additional pages for ${effectivePatientName}.`
          : "Select an existing registered patient and snap or upload their handwritten consultation form."
      }
      size="lg"
      appearance="plain"
      onClose={onClose}
      closeDisabled={busy}
      dismissOnBackdrop={!busy}
      dismissOnEscape={!busy}
      footer={
        <>
          <ModalButton onClick={onClose} disabled={busy}>
            Cancel
          </ModalButton>
          {!isAddingPages ? (
            <ModalButton
              type="submit"
              form={formId}
              disabled={!canSubmit || busy}
              onClick={() => setCaptureNext(true)}
            >
              Save &amp; Capture Next
            </ModalButton>
          ) : null}
          <ModalButton
            type="submit"
            form={formId}
            variant="primary"
            primary
            disabled={!canSubmit || busy}
            aria-busy={busy}
            onClick={() => setCaptureNext(false)}
          >
            {busy ? (
              <>
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                Saving…
              </>
            ) : isAddingPages ? (
              "Upload Pages"
            ) : (
              "Save for Encoding"
            )}
          </ModalButton>
        </>
      }
    >
      <div className="space-y-4">
        {!isAddingPages ? (
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-neutral-800">
              Registered Patient <span className="text-alert-600">*</span>
            </label>
            {selectedPatient ? (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-brand-200 bg-brand-50/60 px-3 py-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <UserCheck size={15} className="shrink-0 text-brand-700" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-neutral-900">{selectedPatient.name}</p>
                    <p className="text-[11px] text-neutral-600">
                      {[selectedPatient.sex, selectedPatient.birthdate && `DOB ${formatDate(selectedPatient.birthdate, selectedPatient.birthdate)}`]
                        .filter(Boolean)
                        .join(" · ") || "Registered patient"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setSelectedPatient(null);
                    setFormKey((k) => k + 1);
                  }}
                  className="text-xs font-semibold text-ink-700 hover:underline disabled:opacity-50"
                >
                  Change
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="relative">
                  <Search
                    size={15}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Search registered patient by name…"
                    className="h-9 w-full rounded-lg border border-neutral-300 bg-white pl-9 pr-3 text-[13px] text-neutral-900 focus:border-ink-600 focus:outline-none focus:ring-2 focus:ring-ink-400/30"
                  />
                </div>
                {searching ? (
                  <p className="flex items-center gap-1.5 text-xs text-neutral-500">
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                    Searching patients…
                  </p>
                ) : null}
                {searchError ? (
                  <p className="text-xs text-alert-700">{searchError}</p>
                ) : null}
                {results.length > 0 ? (
                  <ul className="max-h-44 divide-y divide-neutral-100 overflow-y-auto rounded-lg border border-neutral-200 bg-white">
                    {results.map((patient) => (
                      <li key={patient.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedPatient(patient)}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-neutral-50"
                        >
                          <span className="font-semibold text-neutral-900">{patient.name}</span>
                          <span className="text-[11px] text-neutral-500">
                            {[patient.sex, patient.birthdate && formatDate(patient.birthdate, patient.birthdate)]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : searchText.trim().length >= 2 && !searching ? (
                  <p className="text-xs text-neutral-500">
                    No matching registered patient found. Register the patient first before capturing their paper form.
                  </p>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        {effectivePatientId ? (
          <PaperCaptureForm
            key={formKey}
            formId={formId}
            patientId={effectivePatientId}
            patientName={isAddingPages ? effectivePatientName : ""}
            variant={role}
            existingIntake={existingIntake}
            existingPageCount={existingIntake?.page_count || 0}
            onBusyChange={setBusy}
            onCanSubmitChange={setCanSubmit}
            onSaved={handleSaved}
          />
        ) : null}
      </div>
    </ModalShell>
  );
}
