import { useState } from "react";
import { createPortal } from "react-dom";
import { Camera, FileCheck2, Lock, X } from "lucide-react";

import PaperPageThumb from "./PaperPageThumb";
import PaperFormViewer from "./PaperFormViewer";
import { formatDate } from "../../../utils/formatters";

/**
 * Displays the immutable archived handwritten paper form(s) on a finalized
 * health record (BHC HealthRecordDetails & RHU RHURecordDetails).
 * Hidden on print via parent `print:hidden` wrapper.
 */
export default function SourceDocumentGallery({ intake }) {
  const [viewerIndex, setViewerIndex] = useState(null);

  if (!intake || !(intake.pages?.length > 0)) return null;

  const pages = intake.pages;

  return (
    <section
      aria-label="Source Document (Paper Form)"
      className="mx-auto mt-5 max-w-6xl rounded-xl border border-neutral-200 bg-white p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-100 pb-3.5">
        <div className="flex items-start gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
            <Camera size={18} aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-neutral-900">
                Source Document (Paper Consultation Form)
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                <Lock size={10} aria-hidden="true" />
                Archived · {pages.length} page{pages.length === 1 ? "" : "s"}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-neutral-600">
              Original handwritten form captured on{" "}
              <strong className="font-medium text-neutral-800">
                {formatDate(intake.captured_at, intake.visit_date)}
              </strong>
              {intake.captured_by?.name ? ` by ${intake.captured_by.name}` : ""}
              {intake.encoded_by?.name ? ` · Encoded by ${intake.encoded_by.name}` : ""}
              {intake.attending_provider_name
                ? ` · Examined on paper by ${intake.attending_provider_name}`
                : ""}
              .
            </p>
            {intake.capture_note ? (
              <p className="mt-1 text-xs italic text-neutral-500">
                Capture note: {intake.capture_note}
              </p>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setViewerIndex(0)}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
        >
          <FileCheck2 size={14} aria-hidden="true" />
          Inspect Full Size
        </button>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6">
        {pages.map((page, index) => (
          <button
            key={page.id}
            type="button"
            onClick={() => setViewerIndex(index)}
            className="group flex flex-col items-center rounded-lg border border-neutral-200 bg-neutral-50/60 p-2 text-left transition-colors hover:border-brand-300 hover:bg-brand-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <PaperPageThumb
              intakeId={intake.id}
              page={page}
              className="h-28 w-full"
              alt={page.label || `Source page ${index + 1}`}
            />
            <span className="mt-1.5 w-full truncate text-center text-[11px] font-semibold text-neutral-800 group-hover:text-brand-800">
              {page.label ? `${index + 1}. ${page.label}` : `Page ${index + 1}`}
            </span>
          </button>
        ))}
      </div>

      {viewerIndex !== null
        ? createPortal(
            <div
              className="fixed inset-0 z-[10040] flex items-center justify-center bg-black/80 p-3 sm:p-6"
              role="dialog"
              aria-modal="true"
              aria-label="Source Document Viewer"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => setViewerIndex(null)}
            >
              <div
                className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-neutral-950 shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between border-b border-neutral-800 bg-neutral-900 px-4 py-2.5 text-xs text-white">
                  <span className="font-semibold">
                    Source Document · Visit {formatDate(intake.visit_date, intake.visit_date)} ({pages.length} page{pages.length === 1 ? "" : "s"})
                  </span>
                  <button
                    type="button"
                    onClick={() => setViewerIndex(null)}
                    className="rounded-md p-1 text-neutral-300 hover:bg-neutral-800 hover:text-white"
                    aria-label="Close source document viewer"
                  >
                    <X size={16} />
                  </button>
                </div>
                <PaperFormViewer
                  intake={intake}
                  initialPageIndex={viewerIndex}
                  className="flex-1"
                />
              </div>
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}
