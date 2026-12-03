import {
  VITAL_STATUS_HIGH,
  VITAL_STATUS_LOW,
  VITAL_STATUS_NORMAL,
  VITAL_STATUS_PLACEHOLDER,
  VITAL_STATUS_VALUES,
} from "../../../utils/vitalSigns";

const STATUS_STYLES = {
  [VITAL_STATUS_NORMAL]: {
    badge: "border-success-100 bg-success-50 text-success-700",
    dot: "bg-success-500",
  },
  [VITAL_STATUS_LOW]: {
    badge: "border-warning-100 bg-warning-50 text-warning-700",
    dot: "bg-warning-500",
  },
  [VITAL_STATUS_HIGH]: {
    badge: "border-alert-200 bg-alert-50 text-alert-700",
    dot: "bg-alert-500",
  },
};

const EMPTY_STYLE = "border-neutral-200 bg-neutral-50 text-neutral-500";

/**
 * Non-diagnostic triage/screening status badge for vital sign inputs.
 * Outputs strictly "Low", "Normal", "High", or "--" when empty/incomplete.
 */
export function VitalStatusBadge({ status = "", label = "" }) {
  const normalized = VITAL_STATUS_VALUES.includes(status) ? status : "";
  const style = normalized ? STATUS_STYLES[normalized] : null;
  const text = normalized || VITAL_STATUS_PLACEHOLDER;

  return (
    <span
      role="status"
      aria-live="polite"
      aria-label={label ? `${label} status: ${text}` : undefined}
      data-vital-status={normalized || "empty"}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold leading-4 tabular-nums transition-colors duration-150 ${
        style ? style.badge : EMPTY_STYLE
      }`}
    >
      {style && (
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full ${style.dot}`}
        />
      )}
      {text}
    </span>
  );
}

/**
 * Compact footer row beneath a vital sign input, keeping horizontal input
 * alignment across multi-column rows while pairing helper/status text with
 * the live screening indicator badge.
 */
export function VitalStatusRow({ status = "", label = "", caption = "Status" }) {
  return (
    <div className="mt-1.5 flex min-h-5 items-center justify-between gap-2">
      <span className="text-[11px] text-[#6B7280]">{caption}</span>
      <VitalStatusBadge status={status} label={label} />
    </div>
  );
}

export default VitalStatusBadge;
