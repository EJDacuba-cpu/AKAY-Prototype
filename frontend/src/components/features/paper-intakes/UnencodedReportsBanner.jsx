import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight } from "lucide-react";

import useAccess from "../../../hooks/useAccess";
import { getPaperIntakeSummary } from "../../../services/paperIntakeService";
import { queryKeys } from "../../../utils/queryKeys";

/**
 * Alerts report viewers when photographed-but-unencoded paper consultations
 * fall within the selected reporting period (since reports aggregate only
 * finalized structured records).
 */
export default function UnencodedReportsBanner({ role = "bhc", period }) {
  const access = useAccess();
  const from = period?.start || "";
  const to = period?.end || "";
  const canOpenQueue =
    access.can("consultations.encode") || access.can("consultations.finalize");

  const { data } = useQuery({
    queryKey: queryKeys.paperIntakeSummary(role, from, to),
    queryFn: () => getPaperIntakeSummary({ from, to }),
    enabled: (role === "bhc" || role === "rhu") && Boolean(from || to),
    staleTime: 30_000,
    retry: false,
  });

  const count = Number(data?.unencoded_in_period) || 0;
  if (count <= 0) return null;

  const months = (data?.unencoded_months || [])
    .map((entry) => `${entry.label} (${entry.count})`)
    .join(", ");

  return (
    <div
      role="status"
      className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
        <div>
          <p className="font-semibold">
            {count} paper consultation{count === 1 ? "" : "s"} in this period{" "}
            {count === 1 ? "is" : "are"} still awaiting encoding
          </p>
          <p className="mt-0.5 text-amber-900/90">
            Unencoded paper forms are not yet included in report totals
            {months ? ` (${months})` : ""}. Encode and finalize them so figures are complete.
          </p>
        </div>
      </div>
      {canOpenQueue ? (
        <Link
          to={role === "rhu" ? "/rhu/for-encoding" : "/bhc/for-encoding"}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-amber-900 px-3 text-xs font-semibold text-white hover:bg-amber-800"
        >
          Open For Encoding
          <ArrowRight size={13} aria-hidden="true" />
        </Link>
      ) : null}
    </div>
  );
}
