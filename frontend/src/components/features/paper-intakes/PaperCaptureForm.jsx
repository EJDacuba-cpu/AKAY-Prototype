import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  Loader2,
  RotateCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import {
  createPaperIntake,
  uploadPaperIntakePage,
} from "../../../services/paperIntakeService";
import LiveCameraModal from "./LiveCameraModal";
import {
  formatFileSize,
  MAX_PAPER_PAGES,
  PAGE_LABEL_OPTIONS,
  preparePaperPhoto,
  rotateClockwise,
  todayLocalDateString,
} from "../../../utils/paperImagePrep";

let nextLocalPageId = 1;

function defaultLabelForIndex(index) {
  if (index === 0) return "ITR Front";
  if (index === 1) return "ITR Back";
  return "";
}

/**
 * Multi-page paper consultation photo capture & resilient sequential uploader.
 * Used both inside StartConsultationModal ("Snap Paper Form") and inside the
 * standalone "+ Capture Paper Form" modal on the For Encoding worklist.
 */
export default function PaperCaptureForm({
  formId,
  patientId,
  patientName = "",
  rhuVisitId = null,
  referralId = null,
  variant = "bhc",
  existingIntake = null,
  existingPageCount = 0,
  onSaved,
  onBusyChange,
  onCanSubmitChange,
}) {
  const visitDateId = useId();
  const providerId = useId();
  const noteId = useId();
  const cameraInputRef = useRef(null);
  const galleryInputRef = useRef(null);
  const createdIntakeRef = useRef(existingIntake || null);
  const pagesRef = useRef([]);

  const maxNewPages = Math.max(0, MAX_PAPER_PAGES - (Number(existingPageCount) || 0));
  const today = todayLocalDateString();

  const [visitDate, setVisitDate] = useState(existingIntake?.visit_date || today);
  const [attendingProviderName, setAttendingProviderName] = useState("");
  const [hasPaperDispensing, setHasPaperDispensing] = useState(false);
  const [captureNote, setCaptureNote] = useState("");
  const [showOptional, setShowOptional] = useState(false);

  const [pages, setPages] = useState([]);
  const [intakeCreated, setIntakeCreated] = useState(Boolean(existingIntake));
  const [preparing, setPreparing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [previewPage, setPreviewPage] = useState(null);
  const [cameraOpen, setCameraOpen] = useState(false);

  useEffect(() => {
    pagesRef.current = pages;
  }, [pages]);

  useEffect(() => {
    return () => {
      for (const item of pagesRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        if (item.fullPreviewUrl) URL.revokeObjectURL(item.fullPreviewUrl);
      }
    };
  }, []);

  const busy = preparing || uploading;
  const canSubmit = Boolean(patientId) && pages.length > 0 && !busy && Boolean(visitDate);

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  useEffect(() => {
    onCanSubmitChange?.(canSubmit);
  }, [canSubmit, onCanSubmitChange]);

  async function handleFilesSelected(fileList) {
    const selected = Array.from(fileList || []);
    if (selected.length === 0) return;

    setError("");
    const remainingSlots = maxNewPages - pages.length;
    if (remainingSlots <= 0) {
      setError(`You can attach up to ${MAX_PAPER_PAGES} pages per paper consultation.`);
      return;
    }

    const toProcess = selected.slice(0, remainingSlots);
    if (selected.length > remainingSlots) {
      setError(`Only the first ${remainingSlots} photo(s) were added (maximum ${MAX_PAPER_PAGES} pages).`);
    }

    setPreparing(true);
    const added = [];
    const failures = [];
    const baseIndex = (Number(existingPageCount) || 0) + pages.length;

    for (let i = 0; i < toProcess.length; i += 1) {
      try {
        const prepared = await preparePaperPhoto(toProcess[i]);
        added.push({
          localId: `local-${nextLocalPageId++}`,
          ...prepared,
          label: defaultLabelForIndex(baseIndex + added.length),
          rotation: 0,
          status: "ready", // ready | uploading | uploaded | failed
          progress: 0,
          errorMessage: "",
        });
      } catch (err) {
        failures.push(err?.message || `Could not read ${toProcess[i]?.name || "photo"}.`);
      }
    }

    if (added.length > 0) {
      setPages((current) => [...current, ...added]);
    }
    if (failures.length > 0) {
      setError(failures[0]);
    }
    setPreparing(false);
  }

  function removeStagedPage(localId) {
    setPages((current) => {
      const target = current.find((item) => item.localId === localId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      if (target?.fullPreviewUrl) URL.revokeObjectURL(target.fullPreviewUrl);
      return current.filter((item) => item.localId !== localId);
    });
  }

  function movePage(index, direction) {
    setPages((current) => {
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= current.length) return current;
      const copy = [...current];
      const [item] = copy.splice(index, 1);
      copy.splice(targetIndex, 0, item);
      return copy;
    });
  }

  function updatePage(localId, patch) {
    setPages((current) =>
      current.map((item) => (item.localId === localId ? { ...item, ...patch } : item)),
    );
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!canSubmit) return;

    setError("");
    setUploading(true);

    try {
      let intake = createdIntakeRef.current;

      if (!intake) {
        intake = await createPaperIntake({
          patient_id: Number(patientId),
          visit_date: visitDate,
          ...(rhuVisitId ? { rhu_visit_id: Number(rhuVisitId) } : {}),
          ...(referralId ? { referral_id: Number(referralId) } : {}),
          ...(attendingProviderName.trim()
            ? { attending_provider_name: attendingProviderName.trim() }
            : {}),
          has_paper_dispensing: hasPaperDispensing,
          ...(captureNote.trim() ? { capture_note: captureNote.trim() } : {}),
        });
        createdIntakeRef.current = intake;
        setIntakeCreated(true);
      }

      let failedCount = 0;
      const currentPages = pagesRef.current;

      for (const page of currentPages) {
        if (page.status === "uploaded") continue;

        updatePage(page.localId, { status: "uploading", progress: 5, errorMessage: "" });
        try {
          await uploadPaperIntakePage(
            intake.id,
            {
              photo: page.photoFile,
              thumb: page.thumbFile,
              label: page.label || undefined,
              rotation: page.rotation,
              width: page.width,
              height: page.height,
            },
            {
              onProgress: (percent) => {
                updatePage(page.localId, { progress: percent });
              },
            },
          );
          updatePage(page.localId, { status: "uploaded", progress: 100 });
        } catch (uploadError) {
          failedCount += 1;
          updatePage(page.localId, {
            status: "failed",
            progress: 0,
            errorMessage: uploadError?.message || "Upload failed.",
          });
        }
      }

      if (failedCount > 0) {
        setError(
          `${failedCount} page${failedCount === 1 ? "" : "s"} failed to upload. Already uploaded pages are safely saved — click Save again to retry only the failed page${failedCount === 1 ? "" : "s"}.`,
        );
        setUploading(false);
        return;
      }

      setUploading(false);
      await onSaved?.(intake);
    } catch (submitError) {
      setError(submitError?.message || "Unable to save this paper consultation right now.");
      setUploading(false);
    }
  }

  return (
    <form id={formId} onSubmit={handleSubmit} className="space-y-4 text-[13px] text-neutral-700">
      {patientName ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs">
          <span>
            Patient: <strong className="font-semibold text-neutral-900">{patientName}</strong>
          </span>
          <span className="text-neutral-500">
            {variant === "rhu" ? "RHU Paper ITR" : "BHC Paper Consultation"}
          </span>
        </div>
      ) : null}

      {!existingIntake ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={visitDateId} className="block text-xs font-semibold text-neutral-800">
              Actual Visit Date <span className="text-alert-600">*</span>
            </label>
            <input
              id={visitDateId}
              type="date"
              required
              max={today}
              disabled={busy || intakeCreated}
              value={visitDate}
              onChange={(e) => setVisitDate(e.target.value)}
              className="mt-1 h-9 w-full rounded-lg border border-neutral-300 bg-white px-2.5 text-[13px] text-neutral-900 focus:border-ink-600 focus:outline-none focus:ring-2 focus:ring-ink-400/30 disabled:bg-neutral-100"
            />
            <p className="mt-0.5 text-[11px] text-neutral-500">
              Used as the official record date in reports when encoded later.
            </p>
          </div>
          <div className="flex flex-col justify-end">
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs hover:bg-neutral-50">
              <input
                type="checkbox"
                disabled={busy || intakeCreated}
                checked={hasPaperDispensing}
                onChange={(e) => setHasPaperDispensing(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-ink-700"
              />
              <span>
                <span className="block font-semibold text-neutral-900">Medicine dispensed on paper</span>
                <span className="block text-[11px] text-neutral-500">
                  Flags the worklist so stock is updated during encoding.
                </span>
              </span>
            </label>
          </div>
        </div>
      ) : null}

      {/* Capture / Upload controls */}
      <div className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50/70 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-neutral-900">
              Paper Form Photos ({(Number(existingPageCount) || 0) + pages.length}/{MAX_PAPER_PAGES})
            </p>
            <p className="text-[11px] text-neutral-500">
              Snap front &amp; back of the ITR or extra sheets.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              disabled={busy || pages.length >= maxNewPages}
              onChange={(e) => {
                void handleFilesSelected(e.target.files);
                e.target.value = "";
              }}
            />
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              disabled={busy || pages.length >= maxNewPages}
              onChange={(e) => {
                void handleFilesSelected(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              disabled={busy || pages.length >= maxNewPages}
              onClick={() => {
                if (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia) {
                  setCameraOpen(true);
                } else {
                  cameraInputRef.current?.click();
                }
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-700 px-3 text-xs font-semibold text-white transition-colors hover:bg-ink-600 disabled:bg-neutral-200 disabled:text-neutral-500"
            >
              <Camera size={14} aria-hidden="true" />
              Take Photo
            </button>
            <button
              type="button"
              disabled={busy || pages.length >= maxNewPages}
              onClick={() => galleryInputRef.current?.click()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 text-xs font-semibold text-neutral-800 transition-colors hover:bg-neutral-100 disabled:opacity-50"
            >
              <Upload size={14} aria-hidden="true" />
              Upload Photos
            </button>
          </div>
        </div>

        {preparing ? (
          <div className="mt-3 flex items-center gap-2 text-xs text-neutral-600">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            Optimizing photos for handwriting clarity…
          </div>
        ) : null}

        {pages.length > 0 ? (
          <ul className="mt-3 space-y-2">
            {pages.map((page, index) => {
              const pageNumber = (Number(existingPageCount) || 0) + index + 1;
              const locked = page.status === "uploaded" || uploading;
              return (
                <li
                  key={page.localId}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-200 bg-white p-2.5"
                >
                  <button
                    type="button"
                    onClick={() => setPreviewPage(page)}
                    className="group relative h-14 w-12 shrink-0 overflow-hidden rounded-md border border-neutral-200 bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-500"
                    title="Tap to check handwriting readability"
                  >
                    <img
                      src={page.previewUrl}
                      alt={`Page ${pageNumber}`}
                      style={{ transform: `rotate(${page.rotation}deg)` }}
                      className="h-full w-full object-cover transition-transform"
                    />
                    <span className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100">
                      <Eye size={14} className="text-white" />
                    </span>
                  </button>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center rounded bg-neutral-100 px-1.5 py-0.5 text-[11px] font-semibold text-neutral-700">
                        Page {pageNumber}
                      </span>
                      <select
                        aria-label={`Page ${pageNumber} tag`}
                        disabled={locked}
                        value={page.label}
                        onChange={(e) => updatePage(page.localId, { label: e.target.value })}
                        className="h-7 rounded-md border border-neutral-200 bg-white px-2 text-xs text-neutral-800 focus:border-ink-500 focus:outline-none disabled:bg-neutral-50"
                      >
                        <option value="">Unlabeled</option>
                        {PAGE_LABEL_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                      <span className="text-[11px] text-neutral-500">
                        {formatFileSize(page.size)} · {page.width}×{page.height}
                      </span>
                    </div>

                    {page.status === "uploading" ? (
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-200">
                          <div
                            className="h-full bg-brand-600 transition-all"
                            style={{ width: `${page.progress}%` }}
                          />
                        </div>
                        <span className="text-[11px] font-medium text-brand-700">{page.progress}%</span>
                      </div>
                    ) : null}

                    {page.status === "uploaded" ? (
                      <p className="flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                        <CheckCircle2 size={12} aria-hidden="true" />
                        Uploaded
                      </p>
                    ) : null}

                    {page.status === "failed" ? (
                      <p className="flex items-center gap-1 text-[11px] font-medium text-alert-700">
                        <AlertCircle size={12} aria-hidden="true" />
                        {page.errorMessage || "Upload failed"}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={locked}
                      onClick={() =>
                        updatePage(page.localId, { rotation: rotateClockwise(page.rotation) })
                      }
                      title="Rotate 90°"
                      aria-label={`Rotate page ${pageNumber}`}
                      className="rounded-md p-1.5 text-neutral-600 hover:bg-neutral-100 disabled:opacity-40"
                    >
                      <RotateCw size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={locked || index === 0}
                      onClick={() => movePage(index, -1)}
                      title="Move up"
                      aria-label={`Move page ${pageNumber} up`}
                      className="rounded-md p-1.5 text-neutral-600 hover:bg-neutral-100 disabled:opacity-40"
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={locked || index === pages.length - 1}
                      onClick={() => movePage(index, 1)}
                      title="Move down"
                      aria-label={`Move page ${pageNumber} down`}
                      className="rounded-md p-1.5 text-neutral-600 hover:bg-neutral-100 disabled:opacity-40"
                    >
                      <ArrowDown size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={locked}
                      onClick={() => removeStagedPage(page.localId)}
                      title="Remove page"
                      aria-label={`Remove page ${pageNumber}`}
                      className="rounded-md p-1.5 text-neutral-500 hover:bg-alert-50 hover:text-alert-700 disabled:opacity-40"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-3 text-center text-xs text-neutral-500">
            No pages captured yet. Take or upload at least 1 photo to save for encoding.
          </p>
        )}
      </div>

      {/* Optional details */}
      {!existingIntake ? (
        <div className="rounded-lg border border-neutral-200 bg-white">
          <button
            type="button"
            onClick={() => setShowOptional((v) => !v)}
            className="flex w-full items-center justify-between px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
          >
            <span>Optional capture notes (attending clinician, remarks)</span>
            {showOptional ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {showOptional ? (
            <div className="grid grid-cols-1 gap-3 border-t border-neutral-200 p-3 sm:grid-cols-2">
              <div>
                <label htmlFor={providerId} className="block text-xs font-medium text-neutral-700">
                  Examined on paper by
                </label>
                <input
                  id={providerId}
                  type="text"
                  maxLength={150}
                  disabled={busy || intakeCreated}
                  value={attendingProviderName}
                  onChange={(e) => setAttendingProviderName(e.target.value)}
                  placeholder="e.g., Dr. Santos / Midwife Cruz"
                  className="mt-1 h-9 w-full rounded-lg border border-neutral-300 bg-white px-2.5 text-xs text-neutral-900 focus:border-ink-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor={noteId} className="block text-xs font-medium text-neutral-700">
                  Note for encoder
                </label>
                <input
                  id={noteId}
                  type="text"
                  maxLength={200}
                  disabled={busy || intakeCreated}
                  value={captureNote}
                  onChange={(e) => setCaptureNote(e.target.value)}
                  placeholder="e.g., Back page has BP readings"
                  className="mt-1 h-9 w-full rounded-lg border border-neutral-300 bg-white px-2.5 text-xs text-neutral-900 focus:border-ink-600 focus:outline-none"
                />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="rounded-lg border border-alert-200 bg-alert-50 px-3 py-2 text-xs text-alert-700">
          {error}
        </p>
      ) : null}

      {/* Live webcam / device camera capture modal */}
      <LiveCameraModal
        open={cameraOpen}
        remainingSlots={Math.max(0, maxNewPages - pages.length)}
        currentCount={(Number(existingPageCount) || 0) + pages.length}
        maxPages={MAX_PAPER_PAGES}
        onCaptureFile={(file) => handleFilesSelected([file])}
        onFallbackNative={() => cameraInputRef.current?.click()}
        onClose={() => setCameraOpen(false)}
      />

      {/* Quick legibility check lightbox */}
      {previewPage
        ? createPortal(
            <div
              className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/80 p-4"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => setPreviewPage(null)}
            >
              <div
                className="relative flex max-h-[90vh] max-w-3xl flex-col overflow-hidden rounded-xl bg-neutral-900 shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-2.5 text-xs text-neutral-200">
                  <span>Readability Check · {previewPage.label || previewPage.originalName}</span>
                  <button
                    type="button"
                    onClick={() => setPreviewPage(null)}
                    className="rounded-md p-1 text-neutral-300 hover:bg-neutral-800 hover:text-white"
                  >
                    <X size={16} />
                  </button>
                </div>
                <div className="flex-1 overflow-auto p-4">
                  <img
                    src={previewPage.fullPreviewUrl || previewPage.previewUrl}
                    alt="Paper preview"
                    style={{ transform: `rotate(${previewPage.rotation}deg)` }}
                    className="mx-auto max-h-[75vh] w-auto rounded object-contain"
                  />
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </form>
  );
}
