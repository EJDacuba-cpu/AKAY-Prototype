import { useState } from "react";
import { createPortal } from "react-dom";
import {
  Camera,
  Eye,
  EyeOff,
  FileImage,
  Flag,
  Pill,
  X,
} from "lucide-react";
import toast from "react-hot-toast";

import ModalShell, { ModalButton } from "../../common/modals/ModalShell";
import PaperFormViewer from "./PaperFormViewer";
import { flagPaperIntakeRecapture } from "../../../services/paperIntakeService";
import { formatDate } from "../../../utils/formatters";

/**
 * Persistent side-by-side Paper Consultation viewer across ALL wizard steps:
 * - Compact context banner at the top of the consultation form
 * - Docked right rail on wide desktop (xl:w-[440px])
 * - Floating button + slide-over drawer on narrow laptops/tablets/phones
 */
export default function PaperConsultationDock({
  intake,
  dockOpen,
  onDockOpenChange,
  onFlagged = null,
}) {
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [flagOpen, setFlagOpen] = useState(false);
  const [flagReason, setFlagReason] = useState("");
  const [flagBusy, setFlagBusy] = useState(false);
  const [flagError, setFlagError] = useState("");

  if (!intake) return null;

  const pageCount = intake.pages?.length || intake.page_count || 0;

  async function submitFlag() {
    if (flagReason.trim().length < 3) {
      setFlagError("Describe which page or field is unreadable.");
      return;
    }
    setFlagBusy(true);
    setFlagError("");
    try {
      await flagPaperIntakeRecapture(intake.id, flagReason.trim());
      toast.success("Flagged for re-capture. The staff who captured it has been notified.");
      setFlagOpen(false);
      setFlagReason("");
      onFlagged?.();
    } catch (err) {
      setFlagError(err?.message || "Unable to flag this paper form.");
    } finally {
      setFlagBusy(false);
    }
  }

  return (
    <>
      {/* Context banner inside the form column */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand-200 bg-brand-50/70 px-3.5 py-2.5 text-xs text-neutral-800">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-brand-700 px-2 py-0.5 text-[11px] font-semibold text-white">
            <Camera size={11} aria-hidden="true" />
            Paper Form
          </span>
          <span>
            Visit Date:{" "}
            <strong className="font-semibold text-neutral-900">
              {formatDate(intake.visit_date, intake.visit_date)}
            </strong>
          </span>
          <span className="text-neutral-500">·</span>
          <span>
            {pageCount} page{pageCount === 1 ? "" : "s"}
          </span>
          {intake.captured_by?.name ? (
            <>
              <span className="text-neutral-500">·</span>
              <span className="text-neutral-600">Captured by {intake.captured_by.name}</span>
            </>
          ) : null}
          {intake.has_paper_dispensing ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-purple-200 bg-purple-100 px-2 py-0.5 text-[11px] font-semibold text-purple-900">
              <Pill size={11} aria-hidden="true" />
              Medicine dispensed on paper
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onDockOpenChange?.(!dockOpen)}
            className="hidden xl:inline-flex items-center gap-1.5 rounded-lg border border-brand-300 bg-white px-2.5 py-1 text-xs font-semibold text-brand-800 hover:bg-brand-50"
          >
            {dockOpen ? <EyeOff size={13} /> : <Eye size={13} />}
            {dockOpen ? "Hide Paper" : "Show Side-by-Side"}
          </button>
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            className="inline-flex xl:hidden items-center gap-1.5 rounded-lg bg-ink-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-ink-600"
          >
            <FileImage size={13} />
            View Paper ({pageCount})
          </button>
        </div>
      </div>

      {/* Desktop docked right rail (xl+) */}
      {dockOpen
        ? createPortal(
            <aside
              aria-label="Docked paper consultation viewer"
              className="fixed bottom-0 right-0 top-14 z-30 hidden w-[440px] flex-col border-l border-neutral-200 bg-neutral-950 shadow-xl xl:flex"
            >
              <div className="flex items-center justify-between border-b border-neutral-800 bg-neutral-900 px-3.5 py-2.5 text-xs text-white">
                <div className="min-w-0">
                  <p className="truncate font-semibold">
                    Paper Form · {intake.patient?.full_name || "Patient"}
                  </p>
                  <p className="text-[11px] text-neutral-400">
                    Visit {formatDate(intake.visit_date, intake.visit_date)} · Scroll to zoom, drag to pan
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onDockOpenChange?.(false)}
                  title="Hide docked viewer"
                  className="rounded-md p-1.5 text-neutral-300 hover:bg-neutral-800 hover:text-white"
                >
                  <X size={15} />
                </button>
              </div>
              <PaperFormViewer
                intake={intake}
                compact
                className="flex-1"
                onFlagRecapture={intake.can_mutate_pages ? () => setFlagOpen(true) : null}
              />
            </aside>,
            document.body,
          )
        : null}

      {/* Floating button for mobile / tablet / < xl */}
      {createPortal(
        <button
          type="button"
          onClick={() => setMobileDrawerOpen(true)}
          className="fixed bottom-20 right-4 z-40 inline-flex items-center gap-2 rounded-full bg-ink-700 px-4 py-2.5 text-xs font-semibold text-white shadow-lg ring-2 ring-white transition-transform hover:bg-ink-600 active:scale-95 xl:hidden"
        >
          <FileImage size={15} aria-hidden="true" />
          Paper Form ({pageCount})
        </button>,
        document.body,
      )}

      {/* Slide-over drawer for < xl */}
      {mobileDrawerOpen
        ? createPortal(
            <div
              className="fixed inset-0 z-[75] flex justify-end bg-black/50 xl:hidden"
              onClick={() => setMobileDrawerOpen(false)}
            >
              <div
                className="flex h-full w-full max-w-lg flex-col bg-neutral-950 shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between border-b border-neutral-800 bg-neutral-900 px-4 py-3 text-xs text-white">
                  <span className="font-semibold">
                    Paper Form ({pageCount} page{pageCount === 1 ? "" : "s"})
                  </span>
                  <button
                    type="button"
                    onClick={() => setMobileDrawerOpen(false)}
                    className="rounded-md p-1 text-neutral-300 hover:bg-neutral-800 hover:text-white"
                  >
                    <X size={16} />
                  </button>
                </div>
                <PaperFormViewer
                  intake={intake}
                  className="flex-1"
                  onFlagRecapture={
                    intake.can_mutate_pages
                      ? () => {
                          setMobileDrawerOpen(false);
                          setFlagOpen(true);
                        }
                      : null
                  }
                />
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* Flag unreadable modal */}
      {flagOpen
        ? createPortal(
            <ModalShell
              open
              title="Flag Paper Form as Unreadable"
              subtitle="Don't guess unclear handwriting. Describe which page or measurement needs a clearer photo."
              size="md"
              appearance="plain"
              onClose={() => setFlagOpen(false)}
              closeDisabled={flagBusy}
              footer={
                <>
                  <ModalButton onClick={() => setFlagOpen(false)} disabled={flagBusy}>
                    Cancel
                  </ModalButton>
                  <ModalButton
                    variant="primary"
                    primary
                    disabled={flagBusy || flagReason.trim().length < 3}
                    onClick={submitFlag}
                  >
                    <Flag size={13} aria-hidden="true" />
                    {flagBusy ? "Flagging…" : "Flag for Re-capture"}
                  </ModalButton>
                </>
              }
            >
              <div className="space-y-2">
                <textarea
                  rows={3}
                  maxLength={300}
                  value={flagReason}
                  onChange={(e) => setFlagReason(e.target.value)}
                  placeholder="e.g., Page 1 blood pressure & temperature numbers are blurry."
                  className="w-full rounded-lg border border-neutral-300 bg-white p-2.5 text-[13px] text-neutral-900 focus:border-ink-600 focus:outline-none"
                />
                {flagError ? <p className="text-xs text-alert-700">{flagError}</p> : null}
              </div>
            </ModalShell>,
            document.body,
          )
        : null}
    </>
  );
}
