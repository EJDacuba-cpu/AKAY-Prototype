import usePrintDocument from "../../hooks/usePrintDocument";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { FileText, Printer } from "lucide-react";

import DashboardLayout from "../../components/layout/DashboardLayout";
import {
  PageStateWrapper,
  RefreshingIndicator,
} from "../../components/common";
import BhcReportCharts from "../../components/features/reports/BhcReportCharts";
import BhcReportPeriodFilter from "../../components/features/reports/BhcReportPeriodFilter";
import UnencodedReportsBanner from "../../components/features/paper-intakes/UnencodedReportsBanner";
import ChildCareTclSection from "../../components/features/reports/ChildCareTclSection";
import FamilyPlanningTclSection from "../../components/features/reports/FamilyPlanningTclSection";
import MaternalCareTclSection from "../../components/features/reports/MaternalCareTclSection";
import NutritionTclSection from "../../components/features/reports/NutritionTclSection";
import { prepareBhcReportPeriod } from "../../utils/bhcReportPeriodFilter";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { getCurrentUser } from "../../utils/auth";
import { buildBhcReport } from "../../utils/bhcReporting";
import {
  morbidityFilterLabel,
  MORBIDITY_FILTER_OPTIONS,
  reportNavLabel,
  resolveReportEngineCategory,
  seedReportFiltersFromType,
  TCL_PROGRAM_OPTIONS,
  tclProgramLabel,
} from "../../utils/reportNavigation";
import { queryKeys } from "../../utils/queryKeys";
import { getAllHealthRecords } from "../../services/healthRecordService";
import { getAllPatients } from "../../services/patientService";
import { getAllReferrals } from "../../services/referrals";
import "./bhc-morbidity-print.css";

export default function BHCReports() {
  const user = getCurrentUser();
  const facilityName = user?.facility || user?.assignedBarangayHealthCenter || "Barangay Health Center";
  const [searchParams] = useSearchParams();
  const typeParam = searchParams.get("type");
  const seeded = useMemo(() => seedReportFiltersFromType(typeParam), [typeParam]);
  const [tclProgram, setTclProgram] = useState(seeded.tclProgram);
  const [morbidityFilter, setMorbidityFilter] = useState(seeded.morbidityFilter);

  useEffect(() => {
    setTclProgram(seeded.tclProgram);
    setMorbidityFilter(seeded.morbidityFilter);
  }, [seeded.tclProgram, seeded.morbidityFilter]);

  const nav = seeded.nav;
  const category = resolveReportEngineCategory(
    typeParam,
    { nav, tclProgram, morbidityFilter },
    "bhc",
  );
  const [appliedPeriod, setAppliedPeriod] = useState(() => {
    const initial = prepareBhcReportPeriod({ preset: "monthly" });
    return {
      selection: { ...initial.selection, ageGroup: "all" },
      period: initial.period,
    };
  });
  const period = appliedPeriod.period;
  const ageGroup = appliedPeriod.selection?.ageGroup || "all";
  const isNutrition = category === "nutrition";
  const isOverview = nav === "overview";
  const pageTitle = isOverview
    ? "Reports & Analytics"
    : nav === "tcl"
      ? tclProgramLabel(tclProgram)
      : nav === "morbidity"
        ? morbidityFilterLabel(morbidityFilter)
        : reportNavLabel(nav);

  const {
    data: patients = [],
    isPending: patientsLoading,
    isFetching: patientsFetching,
    dataUpdatedAt: patientsUpdatedAt,
    error: patientsError,
    refetch: refetchPatients,
  } = useQuery({
    queryKey: [...queryKeys.patients("bhc"), "report-source"],
    queryFn: () => getAllPatients("bhc"),
    retry: false,
  });
  const {
    data: records = [],
    isPending: recordsLoading,
    isFetching: recordsFetching,
    dataUpdatedAt: recordsUpdatedAt,
    error: recordsError,
    refetch: refetchRecords,
  } = useQuery({
    queryKey: [...queryKeys.healthRecords("bhc"), "report-source"],
    queryFn: () => getAllHealthRecords("bhc"),
    retry: false,
  });
  const {
    data: referrals = [],
    isPending: referralsLoading,
    isFetching: referralsFetching,
    dataUpdatedAt: referralsUpdatedAt,
    error: referralsError,
    refetch: refetchReferrals,
  } = useQuery({
    queryKey: [...queryKeys.referrals("bhc"), "report-source"],
    queryFn: () => getAllReferrals(),
    retry: false,
  });

  const loading = patientsLoading || recordsLoading || referralsLoading;
  const reportErrors = [patientsError, recordsError, referralsError];
  const loadError = reportErrors.find(error => [401, 403].includes(error?.status)) || reportErrors.find(Boolean) || null;
  const refreshing = !loading && (patientsFetching || recordsFetching || referralsFetching);
  const report = useMemo(
    () =>
      buildBhcReport({
        patients: Array.isArray(patients) ? patients : [],
        records: Array.isArray(records) ? records : [],
        referrals: Array.isArray(referrals) ? referrals : [],
        category,
        period,
        ageGroup,
      }),
    [patients, records, referrals, category, period, ageGroup],
  );

  const handlePrint = usePrintDocument("#bhc-report-print", {
    title: category === "morbidity"
      ? `Morbidity Report - ${period.label}`
      : `AKAY BHC Reports - ${report.categoryLabel} - ${period.label}`,
    loading: loading || refreshing,
    error: loadError,
    onRetry: retryReports,
  });

  function retryReports() {
    return Promise.all([refetchPatients(), refetchRecords(), refetchReferrals()]);
  }

  return (
    <DashboardLayout role="bhc" title="Reports">

      <PageStateWrapper
        skeleton="reports"
        skeletonOptions={{ role: "bhc", category, cardCount: report.cards.length, chartCount: report.charts.length }}
        isLoading={loading}
        isError={Boolean(loadError)}
        isFetching={refreshing}
        hasData={patientsUpdatedAt > 0 && recordsUpdatedAt > 0 && referralsUpdatedAt > 0}
        error={loadError}
        onRetry={retryReports}
        loadingMessage="Loading reports..."
      >
        <div className="flex flex-col gap-5">
          {loadError && patientsUpdatedAt > 0 && recordsUpdatedAt > 0 && referralsUpdatedAt > 0 ? (
            <p role="status" className="text-sm text-neutral-600">
              Unable to refresh reports. Showing the last data that loaded.{" "}
              <button type="button" className="font-semibold text-brand-700 hover:underline disabled:opacity-60" onClick={retryReports} disabled={refreshing}>Retry</button>
            </p>
          ) : null}
          <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <h1 className="text-[17px] font-bold tracking-tight text-ink-800">
                {isNutrition ? "Nutrition Report" : pageTitle}
              </h1>
              <p className="mt-1 text-[13px] text-neutral-600">
                {facilityName} · {period.label}
                {isNutrition && ageGroup !== "all" ? ` · Age ${ageGroup}` : ""}
              </p>
              {isNutrition ? (
                <p className="mt-1 max-w-2xl text-[12px] text-neutral-500">
                  Adult BMI categories apply only to assessments at age 18 or older. Younger patients are Not Applicable for status cards.
                </p>
              ) : null}
            </div>
            <div className="no-print flex flex-wrap items-center justify-end gap-2">
              <BhcReportPeriodFilter
                applied={appliedPeriod}
                includeAgeGroup={isNutrition}
                categoryFilter={
                  nav === "tcl"
                    ? {
                        key: "tclProgram",
                        label: "TCL program",
                        options: TCL_PROGRAM_OPTIONS,
                        value: tclProgram,
                        defaultValue: "epi",
                      }
                    : nav === "morbidity"
                      ? {
                          key: "morbidityFilter",
                          label: "Morbidity reports",
                          options: MORBIDITY_FILTER_OPTIONS,
                          value: morbidityFilter,
                          defaultValue: "morbidity",
                        }
                      : null
                }
                onApply={(next) => {
                  setAppliedPeriod({
                    selection: next.selection,
                    period: next.period,
                  });
                  if (nav === "tcl" && next.category != null) setTclProgram(next.category);
                  if (nav === "morbidity" && next.category != null) setMorbidityFilter(next.category);
                }}
              />
              <Button type="button" variant="secondary" size="compact" onClick={handlePrint}>
                <FileText size={14} />
                Export PDF
              </Button>
              <Button type="button" variant="brand" size="compact" onClick={handlePrint}>
                <Printer size={14} />
                Print
              </Button>
            </div>
          </header>

          {refreshing ? (
            <div className="no-print flex justify-end">
              <RefreshingIndicator label="Updating reports..." />
            </div>
          ) : null}

          <UnencodedReportsBanner role="bhc" period={period} />

          <div className="anim-stagger no-print grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {report.cards.map((item) => (
              <article key={item.key} className="rounded-card border border-neutral-200 bg-white p-4 shadow-card">
                <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">{item.label}</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-neutral-900">{item.value}</p>
                <p className="mt-1 text-xs text-neutral-500">{item.hint}</p>
              </article>
            ))}
          </div>

          <BhcReportCharts charts={report.charts} className="no-print" />

          <Card className="no-print rounded-card shadow-card">
            <CardHeader>
              <CardTitle>Reporting summary</CardTitle>
              <CardDescription>
                Aggregate counts for {report.categoryLabel.toLowerCase()} · {period.label}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {report.summary.length === 0 || report.empty ? (
                <p className="py-6 text-center text-sm text-neutral-500">
                  No matching records in this reporting period.
                </p>
              ) : (
                <div className="overflow-hidden rounded-xl border border-neutral-200">
                  <div className="overflow-x-auto">
                    <table aria-label="Reporting summary" className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-neutral-200 bg-neutral-100 text-xs font-semibold text-neutral-600">
                          <th scope="col" className="px-4 py-3">Indicator</th>
                          <th scope="col" className="w-24 px-4 py-3 text-right">Count</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-100">
                        {report.summary.map((row, index) => (
                          <tr key={`${row.label}-${index}`} className="hover:bg-neutral-50">
                            <th scope="row" className="px-4 py-3 text-left font-medium text-ink-800">{row.label}</th>
                            <td className="px-4 py-3 text-right font-semibold tabular-nums text-ink-800">{row.value}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {category === "maternal" ? (
            <MaternalCareTclSection
              role="bhc"
              records={Array.isArray(records) ? records : []}
              patients={Array.isArray(patients) ? patients : []}
              period={period}
            />
          ) : null}

          {category === "family_planning" ? (
            <FamilyPlanningTclSection
              role="bhc"
              records={Array.isArray(records) ? records : []}
              patients={Array.isArray(patients) ? patients : []}
              period={period}
            />
          ) : null}

          {category === "epi" ? (
            <ChildCareTclSection
              role="bhc"
              records={Array.isArray(records) ? records : []}
              patients={Array.isArray(patients) ? patients : []}
              period={period}
            />
          ) : null}

          {category === "nutrition" ? (
            <NutritionTclSection
              role="bhc"
              records={Array.isArray(records) ? records : []}
              patients={Array.isArray(patients) ? patients : []}
              period={period}
              ageGroup={ageGroup}
            />
          ) : null}

          <PrintReport
            isMorbidity={category === "morbidity"}
            printState={loading || refreshing ? "loading" : loadError ? "error" : "ready"}
            printKey={JSON.stringify([category, period, ageGroup, patientsUpdatedAt, recordsUpdatedAt, referralsUpdatedAt])}
            facilityName={facilityName}
            periodLabel={period.label}
            categoryLabel={isNutrition ? "Nutrition Report" : report.categoryLabel}
            cards={report.cards}
            summary={report.summary}
            notes={report.notes}
            ageGroup={isNutrition ? ageGroup : ""}
          />
        </div>
      </PageStateWrapper>
    </DashboardLayout>
  );
}

export function PrintReport({
  isMorbidity = false,
  printState = "ready",
  printKey = "",
  facilityName,
  periodLabel,
  categoryLabel,
  cards,
  summary,
  notes = [],
  ageGroup = "",
}) {
  if (isMorbidity) {
    // The morbidity summary starts with the report total, followed by one row per disease.
    const [total, ...diseases] = summary;
    const totalReported = total?.value ?? 0;
    return (
      <section id="bhc-report-print" className="print-only bhc-morbidity-print" data-print-state={printState} data-print-key={printKey}>
        <header>
          <h1>MORBIDITY REPORT</h1>
          <p>{facilityName}</p>
          <p>{periodLabel}</p>
        </header>
        <p className="morbidity-total-reported">Total Reported <strong>{totalReported}</strong></p>
        <table aria-label="Reported diseases">
          <colgroup><col className="morbidity-number" /><col /><col className="morbidity-count" /></colgroup>
          <thead>
            <tr><th scope="col">No.</th><th scope="col">Disease</th><th scope="col" className="num">Count</th></tr>
          </thead>
          <tbody>
            {diseases.map((row, index) => (
              <tr key={row.label}>
                <td>{index + 1}</td>
                <th scope="row">{row.label}</th>
                <td className="num">{row.value}</td>
              </tr>
            ))}
            <tr className="morbidity-total-row">
              <td />
              <th scope="row">Total</th>
              <td className="num">{totalReported}</td>
            </tr>
          </tbody>
        </table>
      </section>
    );
  }

  return (
    <section id="bhc-report-print" data-print-state={printState} data-print-key={printKey} className="print-only">
      <h1 className="text-base font-bold text-neutral-900">AKAY BHC Reports</h1>
      <p className="mt-1 text-[12px] text-neutral-600">{facilityName}</p>
      <p className="mt-1 text-[12px] text-neutral-600">
        {categoryLabel} · {periodLabel}
        {ageGroup && ageGroup !== "all" ? ` · Age ${ageGroup}` : ""}
      </p>
      <p className="mt-1 text-[11px] text-neutral-500">
        Generated {new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
      </p>
      {notes.length ? (
        <ul className="mt-3 list-disc pl-4 text-[11px] text-neutral-600">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      <table aria-label="Reporting summary" className="mt-4 w-full text-left text-[12px]">
        <colgroup>
          <col />
          <col style={{ width: "20%" }} />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className="border-b border-neutral-300 py-1.5">Indicator</th>
            <th scope="col" className="num border-b border-neutral-300 py-1.5 text-right">Count</th>
          </tr>
        </thead>
        <tbody>
          {(summary.length ? summary : cards).map((row, index) => (
            <tr key={`${row.label}-${index}`}>
              <th scope="row" className="border-b border-neutral-200 py-1.5 text-left font-normal">{row.label}</th>
              <td className="num border-b border-neutral-200 py-1.5 text-right tabular-nums">{row.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
