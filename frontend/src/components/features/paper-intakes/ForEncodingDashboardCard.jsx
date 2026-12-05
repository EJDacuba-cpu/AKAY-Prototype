import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Camera, FileClock } from "lucide-react";

import useAccess from "../../../hooks/useAccess";
import { getPaperIntakeSummary } from "../../../services/paperIntakeService";
import { queryKeys } from "../../../utils/queryKeys";

/**
 * Compact dashboard summary card showing pending paper forms awaiting encoding
 * and highlighting any forms pending 3+ days (amber overdue threshold).
 */
export default function ForEncodingDashboardCard({ role = "bhc" }) {
  const access = useAccess();
  const canView = access.can("consultations.encode") || access.can("consultations.finalize");

  const { data } = useQuery({
    queryKey: queryKeys.paperIntakeSummary(role),
    queryFn: () => getPaperIntakeSummary(),
    enabled: canView && (role === "bhc" || role === "rhu"),
    staleTime: 30_000,
    retry: false,
  });

  if (!canView || !data) return null;

  const pendingTotal = Number(data.pending_total) || 0;
  const overdueAmber = Number(data.overdue_amber) || 0;
  const forReview = Number(data.for_review) || 0;
  const needsRecapture = Number(data.needs_recapture) || 0;
  const targetPath = role === "rhu" ? "/rhu/for-encoding" : "/bhc/for-encoding";

  if (pendingTotal === 0) return null;

  return (
    <div
      className={`rounded-xl border p-4 shadow-xs transition-colors ${
        overdueAmber > 0
          ? "border-amber-200 bg-amber-50/70"
          : "border-neutral-200 bg-white"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
              overdueAmber > 0
                ? "bg-amber-100 text-amber-800"
                : "bg-brand-50 text-brand-700"
            }`}
          >
            {overdueAmber > 0 ? (
              <AlertTriangle size={18} aria-hidden="true" />
            ) : (
              <Camera size={18} aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-neutral-900">
                Paper Consultations For Encoding
              </h3>
              <span className="inline-flex items-center rounded-full bg-neutral-900 px-2 py-0.5 text-[11px] font-semibold text-white">
                {pendingTotal} pending
              </span>
              {overdueAmber > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                  <FileClock size={11} aria-hidden="true" />
                  {overdueAmber} waiting {data.amber_days || 3}+ days
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-xs text-neutral-600">
              {[
                data.captured > 0 && `${data.captured} untouched`,
                data.encoding > 0 && `${data.encoding} in progress`,
                forReview > 0 &&
                  `${forReview} ${role === "rhu" ? "ready for doctor" : "for review"}`,
                needsRecapture > 0 && `${needsRecapture} need re-capture`,
              ]
                .filter(Boolean)
                .join(" · ")}
              {" — "}unencoded paper forms are excluded from reports until finalized.
            </p>
          </div>
        </div>
        <Link
          to={targetPath}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-ink-700 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-ink-600"
        >
          Open For Encoding
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}
