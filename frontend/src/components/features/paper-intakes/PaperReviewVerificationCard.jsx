import { CalendarCheck, CheckSquare } from "lucide-react";

import PaperPageThumb from "./PaperPageThumb";
import { formatDate } from "../../../utils/formatters";

/**
 * Shown on the Review & Finalize step when a consultation originated from a
 * photographed paper form. Displays the source thumbnails, confirms the
 * back-dated visit date, and requires verification before finalizing.
 */
export default function PaperReviewVerificationCard({
  intake,
  verified,
  onVerifiedChange,
  onOpenViewer,
  disabled = false,
}) {
  if (!intake) return null;

  const pages = intake.pages || [];

  return (
    <div className="mb-4 rounded-xl border border-brand-200 bg-brand-50/50 p-4 text-xs text-neutral-800">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="flex items-center gap-1.5 text-[13px] font-bold text-neutral-900">
            <CheckSquare size={15} className="text-brand-700" aria-hidden="true" />
            Paper Source Document Verification
          </p>
          <p className="mt-0.5 text-xs text-neutral-600">
            These {pages.length} page{pages.length === 1 ? "" : "s"} will be permanently archived as the immutable Source Document on this health record.
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-white px-2.5 py-1 text-xs font-semibold text-neutral-900">
          <CalendarCheck size={13} className="text-brand-700" aria-hidden="true" />
          Official Visit Date: {formatDate(intake.visit_date, intake.visit_date)}
        </div>
      </div>

      {pages.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {pages.map((page, idx) => (
            <button
              key={page.id}
              type="button"
              onClick={() => onOpenViewer?.()}
              className="group relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              title={`Open ${page.label || `Page ${idx + 1}`} in paper viewer`}
            >
              <PaperPageThumb
                intakeId={intake.id}
                page={page}
                className="h-16 w-12"
                alt={page.label || `Page ${idx + 1}`}
              />
              <span className="mt-0.5 block max-w-[56px] truncate text-center text-[10px] text-neutral-600">
                {page.label || `P${idx + 1}`}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <label
        className={`mt-3 flex items-start gap-2.5 rounded-lg border px-3 py-2.5 ${
          verified
            ? "border-emerald-300 bg-emerald-50/70"
            : "border-amber-300 bg-white"
        } ${disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}
      >
        <input
          type="checkbox"
          disabled={disabled}
          checked={Boolean(verified)}
          onChange={(e) => onVerifiedChange?.(e.target.checked)}
          className="mt-0.5 h-4 w-4 accent-brand-700"
        />
        <span className="text-xs leading-snug text-neutral-900">
          <strong className="font-semibold">
            I verified that the encoded clinical details match the attached paper form(s)
          </strong>{" "}
          and confirmed the visit date ({formatDate(intake.visit_date, intake.visit_date)}).
        </span>
      </label>
    </div>
  );
}
