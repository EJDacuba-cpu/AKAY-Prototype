import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileCheck2,
  Flag,
  ImagePlus,
  Loader2,
  Pill,
  Play,
  RotateCw,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import toast from "react-hot-toast";

import DashboardLayout from "../../components/layout/DashboardLayout";
import ModalShell, { ModalButton } from "../../components/common/modals/ModalShell";
import PaperCaptureModal from "../../components/features/paper-intakes/PaperCaptureModal";
import PaperPageThumb from "../../components/features/paper-intakes/PaperPageThumb";
import useAccess from "../../hooks/useAccess";
import {
  flagPaperIntakeRecapture,
  listPaperIntakes,
  removePaperIntakePage,
  resolvePaperIntakeRecapture,
  startEncodingPaperIntake,
  updatePaperIntakePages,
  voidPaperIntake,
} from "../../services/paperIntakeService";
import { formatDate } from "../../utils/formatters";
import {
  MAX_PAPER_PAGES,
  overdueBadgeMeta,
  PAGE_LABEL_OPTIONS,
  paperIntakeStatusMeta,
  rotateClockwise,
} from "../../utils/paperImagePrep";
import { queryKeys } from "../../utils/queryKeys";

const VALID_TABS = new Set([
  "pending",
  "in_progress",
  "for_review",
  "needs_recapture",
  "encoded",
  "voided",
]);

function ManagePagesModal({ intake, onClose, onChanged, onOpenAddPages }) {
  const [pages, setPages] = useState(() => intake?.pages || []);
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState("");
  const [error, setError] = useState("");

  if (!intake) return null;

  function move(index, delta) {
    setPages((current) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= current.length) return current;
      const copy = [...current];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, item);
      return copy.map((page, idx) => ({ ...page, page_order: idx + 1 }));
    });
  }

  function patchPage(pageId, patch) {
    setPages((current) =>
      current.map((page) => (page.id === pageId ? { ...page, ...patch } : page)),
    );
  }

  async function handleSaveOrder() {
    if (pages.length === 0) return;
    setSaving(true);
    setError("");
    try {
      await updatePaperIntakePages(
        intake.id,
        pages.map((page, idx) => ({
          id: page.id,
          page_order: idx + 1,
          label: page.label || null,
          rotation: page.rotation || 0,
        })),
      );
      toast.success("Page order and labels updated.");
      await onChanged?.();
      onClose?.();
    } catch (err) {
      setError(err?.message || "Unable to update pages.");
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove(pageId) {
    setRemovingId(pageId);
    setError("");
    try {
      const updated = await removePaperIntakePage(intake.id, pageId);
      setPages(updated?.pages || []);
      toast.success("Page removed.");
      await onChanged?.();
    } catch (err) {
      setError(err?.message || "Unable to remove page.");
    } finally {
      setRemovingId("");
    }
  }

  return (
    <ModalShell
      open
      title="Manage Paper Form Pages"
      subtitle={`${intake.patient?.full_name || "Patient"} · Visit ${formatDate(intake.visit_date, intake.visit_date)}`}
      size="lg"
      appearance="plain"
      onClose={onClose}
      closeDisabled={saving || Boolean(removingId)}
      footer={
        <>
          <ModalButton onClick={onClose} disabled={saving}>
            Close
          </ModalButton>
          {intake.can_mutate_pages && pages.length < MAX_PAPER_PAGES ? (
            <ModalButton
              onClick={() => {
                onClose?.();
                onOpenAddPages?.(intake);
              }}
              disabled={saving}
            >
              <ImagePlus size={14} aria-hidden="true" />
              Add Pages
            </ModalButton>
          ) : null}
          {intake.can_mutate_pages && pages.length > 0 ? (
            <ModalButton variant="primary" primary onClick={handleSaveOrder} disabled={saving}>
              {saving ? "Saving…" : "Save Changes"}
            </ModalButton>
          ) : null}
        </>
      }
    >
      <div className="space-y-3">
        {pages.length === 0 ? (
          <p className="rounded-lg border border-dashed border-neutral-300 p-4 text-center text-xs text-neutral-500">
            No active pages remaining. Click &ldquo;Add Pages&rdquo; to upload a readable photo.
          </p>
        ) : (
          <ul className="space-y-2">
            {pages.map((page, index) => (
              <li
                key={page.id}
                className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-200 bg-white p-2.5"
              >
                <PaperPageThumb
                  intakeId={intake.id}
                  page={page}
                  className="h-16 w-14 shrink-0"
                  alt={`Page ${index + 1}`}
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[11px] font-semibold text-neutral-700">
                      Page {index + 1}
                    </span>
                    <select
                      disabled={!intake.can_mutate_pages || saving}
                      value={page.label || ""}
                      onChange={(e) => patchPage(page.id, { label: e.target.value })}
                      className="h-7 rounded-md border border-neutral-200 bg-white px-2 text-xs text-neutral-800"
                    >
                      <option value="">Unlabeled</option>
                      {PAGE_LABEL_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                    </select>
                  </div>
                  <p className="truncate text-[11px] text-neutral-500">{page.original_name}</p>
                </div>
                {intake.can_mutate_pages ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => patchPage(page.id, { rotation: rotateClockwise(page.rotation) })}
                      title="Rotate 90°"
                      className="rounded-md p-1.5 text-neutral-600 hover:bg-neutral-100"
                    >
                      <RotateCw size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={saving || index === 0}
                      onClick={() => move(index, -1)}
                      title="Move up"
                      className="rounded-md p-1.5 text-neutral-600 hover:bg-neutral-100 disabled:opacity-40"
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={saving || index === pages.length - 1}
                      onClick={() => move(index, 1)}
                      title="Move down"
                      className="rounded-md p-1.5 text-neutral-600 hover:bg-neutral-100 disabled:opacity-40"
                    >
                      <ArrowDown size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={saving || removingId === page.id}
                      onClick={() => handleRemove(page.id)}
                      title="Remove page"
                      className="rounded-md p-1.5 text-neutral-500 hover:bg-alert-50 hover:text-alert-700 disabled:opacity-40"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {error ? (
          <p role="alert" className="rounded-lg border border-alert-200 bg-alert-50 px-3 py-2 text-xs text-alert-700">
            {error}
          </p>
        ) : null}
      </div>
    </ModalShell>
  );
}

function ReasonModal({ open, title, subtitle, confirmLabel, tone = "primary", onClose, onConfirm }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!open) return null;

  async function submit() {
    if (reason.trim().length < 3) {
      setError("Please enter a brief reason (at least 3 characters).");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onConfirm(reason.trim());
      setReason("");
      onClose?.();
    } catch (err) {
      setError(err?.message || "Action failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      open={open}
      title={title}
      subtitle={subtitle}
      size="md"
      appearance="plain"
      onClose={onClose}
      closeDisabled={busy}
      footer={
        <>
          <ModalButton onClick={onClose} disabled={busy}>Cancel</ModalButton>
          <ModalButton
            variant={tone === "danger" ? "danger" : "primary"}
            primary
            disabled={busy || reason.trim().length < 3}
            onClick={submit}
          >
            {busy ? "Saving…" : confirmLabel}
          </ModalButton>
        </>
      }
    >
      <div className="space-y-2">
        <textarea
          rows={3}
          maxLength={300}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Describe what needs attention…"
          className="w-full rounded-lg border border-neutral-300 bg-white p-2.5 text-[13px] text-neutral-900 focus:border-ink-600 focus:outline-none focus:ring-2 focus:ring-ink-400/30"
        />
        {error ? <p className="text-xs text-alert-700">{error}</p> : null}
      </div>
    </ModalShell>
  );
}

export default function ForEncodingPage({ role = "bhc" }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const access = useAccess();
  const [searchParams, setSearchParams] = useSearchParams();

  const rawTab = searchParams.get("tab") || "pending";
  const activeTab = VALID_TABS.has(rawTab) ? rawTab : "pending";

  const [search, setSearch] = useState("");
  const [visitFrom, setVisitFrom] = useState("");
  const [visitTo, setVisitTo] = useState("");
  const [dispensedOnly, setDispensedOnly] = useState(false);

  const [captureOpen, setCaptureOpen] = useState(false);
  const [addingPagesFor, setAddingPagesFor] = useState(null);
  const [managingIntake, setManagingIntake] = useState(null);
  const [flaggingIntake, setFlaggingIntake] = useState(null);
  const [voidingIntake, setVoidingIntake] = useState(null);
  const [startingId, setStartingId] = useState("");

  const canCapture =
    role === "rhu"
      ? access.can("consultations.encode") || access.can("consultations.finalize")
      : access.can("consultations.encode");
  const canFinalize = access.can("consultations.finalize");

  const queryFilters = useMemo(
    () => ({
      tab: activeTab,
      search: search.trim(),
      visit_from: visitFrom,
      visit_to: visitTo,
      has_paper_dispensing: dispensedOnly ? 1 : "",
    }),
    [activeTab, search, visitFrom, visitTo, dispensedOnly],
  );

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.paperIntakes(role, queryFilters),
    queryFn: () => listPaperIntakes(queryFilters),
    staleTime: 10_000,
  });

  const items = data?.items || [];
  const counts = data?.counts || {
    pending: 0,
    in_progress: 0,
    for_review: 0,
    needs_recapture: 0,
    encoded: 0,
    voided: 0,
  };
  const thresholds = data?.thresholds || { amber_days: 3, red_days: 7 };

  async function invalidateAll() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.paperIntakes(role) }),
      queryClient.invalidateQueries({ queryKey: ["paper-intake-summary", role] }),
      ...(role === "rhu" ? [queryClient.invalidateQueries({ queryKey: queryKeys.rhuVisits() })] : []),
    ]);
  }

  const resolveMutation = useMutation({
    mutationFn: (intakeId) => resolvePaperIntakeRecapture(intakeId),
    onSuccess: async () => {
      toast.success("Marked readable and returned to the encoding queue.");
      await invalidateAll();
    },
    onError: (err) => toast.error(err?.message || "Unable to resolve re-capture flag."),
  });

  function selectTab(nextTab) {
    const next = new URLSearchParams(searchParams);
    next.set("tab", nextTab);
    setSearchParams(next, { replace: true });
  }

  async function handleStartOrResume(intake) {
    setStartingId(intake.id);
    try {
      const result = await startEncodingPaperIntake(intake.id);
      await invalidateAll();
      if (result?.redirect_path) {
        navigate(result.redirect_path);
      }
    } catch (err) {
      toast.error(err?.message || "Unable to open this paper consultation for encoding.");
    } finally {
      setStartingId("");
    }
  }

  const tabs = [
    { key: "pending", label: "Pending", count: counts.pending },
    { key: "in_progress", label: "In Progress", count: counts.in_progress },
    {
      key: "for_review",
      label: role === "rhu" ? "Ready for Doctor" : "For Review",
      count: counts.for_review,
    },
    { key: "needs_recapture", label: "Needs Re-capture", count: counts.needs_recapture },
    { key: "encoded", label: "Encoded", count: counts.encoded },
    { key: "voided", label: "Voided", count: counts.voided },
  ];

  return (
    <DashboardLayout role={role} title="For Encoding">
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-neutral-900">
              For Encoding
            </h1>
            <p className="mt-0.5 text-sm text-neutral-600">
              Handwritten paper consultations photographed during busy clinic hours. Any facility staff with encoding access can transcribe them side-by-side into AKAY.
            </p>
          </div>
          {canCapture ? (
            <button
              type="button"
              onClick={() => setCaptureOpen(true)}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-brand-700"
            >
              <Camera size={15} aria-hidden="true" />
              Capture Paper Form
            </button>
          ) : null}
        </div>

        {/* Status tabs */}
        <div className="flex flex-wrap gap-1.5 border-b border-neutral-200 pb-3">
          {tabs.map((tab) => {
            const active = activeTab === tab.key;
            const alertPill =
              tab.key === "needs_recapture" && tab.count > 0
                ? "bg-alert-100 text-alert-700"
                : tab.key === "for_review" && tab.count > 0
                  ? "bg-indigo-100 text-indigo-700"
                  : active
                    ? "bg-white/20 text-white"
                    : "bg-neutral-100 text-neutral-600";
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => selectTab(tab.key)}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? "bg-ink-700 text-white"
                    : "border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50"
                }`}
              >
                <span>{tab.label}</span>
                <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${alertPill}`}>
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-neutral-200 bg-white p-3.5">
          <div className="min-w-[200px] flex-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
              Patient
            </label>
            <div className="relative mt-1">
              <Search
                size={14}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search patient name…"
                className="h-9 w-full rounded-lg border border-neutral-300 bg-white pl-8 pr-3 text-xs text-neutral-900 focus:border-ink-600 focus:outline-none"
              />
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
              Visit From
            </label>
            <input
              type="date"
              value={visitFrom}
              onChange={(e) => setVisitFrom(e.target.value)}
              className="mt-1 h-9 rounded-lg border border-neutral-300 bg-white px-2.5 text-xs text-neutral-900"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
              Visit To
            </label>
            <input
              type="date"
              value={visitTo}
              onChange={(e) => setVisitTo(e.target.value)}
              className="mt-1 h-9 rounded-lg border border-neutral-300 bg-white px-2.5 text-xs text-neutral-900"
            />
          </div>
          <label className="flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 text-xs font-medium text-neutral-700">
            <input
              type="checkbox"
              checked={dispensedOnly}
              onChange={(e) => setDispensedOnly(e.target.checked)}
              className="h-3.5 w-3.5 accent-ink-700"
            />
            Dispensed on paper
          </label>
        </div>

        {/* List */}
        {isPending ? (
          <div className="flex items-center justify-center rounded-xl border border-neutral-200 bg-white py-14 text-sm text-neutral-500">
            <Loader2 size={18} className="mr-2 animate-spin" aria-hidden="true" />
            Loading paper consultations…
          </div>
        ) : isError ? (
          <div className="rounded-xl border border-alert-200 bg-alert-50 p-5 text-sm text-alert-700">
            <p className="font-semibold">Unable to load the For Encoding worklist.</p>
            <p className="mt-1 text-xs">{error?.message || "Please try again."}</p>
            <button
              type="button"
              onClick={() => refetch()}
              className="mt-3 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-alert-800 shadow-xs ring-1 ring-alert-200"
            >
              Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-neutral-300 bg-white py-14 text-center">
            <FileCheck2 size={28} className="mx-auto text-neutral-400" aria-hidden="true" />
            <p className="mt-2 text-sm font-semibold text-neutral-800">
              No paper consultations in this tab
            </p>
            <p className="mt-1 text-xs text-neutral-500">
              {activeTab === "pending"
                ? "All photographed paper forms have been picked up for encoding."
                : "Try another status tab or clear your filters."}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {items.map((intake) => {
              const statusBadge = paperIntakeStatusMeta(intake);
              const ageBadge = overdueBadgeMeta(intake.days_pending, {
                amberDays: thresholds.amber_days,
                redDays: thresholds.red_days,
              });
              const firstPage = intake.pages?.[0] || null;
              const isBusy = startingId === intake.id;
              const isOverdueAmber =
                !["encoded", "voided"].includes(intake.status) && ageBadge.level !== "normal";

              return (
                <article
                  key={intake.id}
                  className={`rounded-xl border bg-white p-4 shadow-xs transition-colors ${
                    ageBadge.level === "red" && !["encoded", "voided"].includes(intake.status)
                      ? "border-alert-300 bg-alert-50/20"
                      : isOverdueAmber
                        ? "border-amber-300 bg-amber-50/30"
                        : "border-neutral-200"
                  }`}
                >
                  <div className="flex flex-wrap items-start gap-4">
                    {/* Thumbnail preview button */}
                    <button
                      type="button"
                      onClick={() => setManagingIntake(intake)}
                      className="relative shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-500"
                      title="Inspect or manage pages"
                    >
                      <PaperPageThumb
                        intakeId={intake.id}
                        page={firstPage}
                        className="h-20 w-16"
                      />
                      <span className="absolute -bottom-1.5 -right-1.5 rounded-full bg-neutral-900 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
                        {intake.page_count}p
                      </span>
                    </button>

                    {/* Core details */}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/${role}/patients/${intake.patient_id}`}
                          className="text-sm font-bold text-neutral-900 hover:text-brand-700 hover:underline"
                        >
                          {intake.patient?.full_name || "Patient"}
                        </Link>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusBadge.className}`}
                        >
                          {statusBadge.label}
                        </span>
                        {!["encoded", "voided"].includes(intake.status) ? (
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${ageBadge.className}`}
                          >
                            <Clock size={11} aria-hidden="true" />
                            {ageBadge.label}
                          </span>
                        ) : null}
                        {intake.has_paper_dispensing ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-purple-200 bg-purple-50 px-2 py-0.5 text-[11px] font-semibold text-purple-800">
                            <Pill size={11} aria-hidden="true" />
                            Dispensed on paper
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-neutral-600">
                        <span>
                          Visit date:{" "}
                          <strong className="font-semibold text-neutral-900">
                            {formatDate(intake.visit_date, intake.visit_date)}
                          </strong>
                        </span>
                        <span>
                          Captured by{" "}
                          <strong className="font-medium text-neutral-800">
                            {intake.captured_by?.name || "Staff"}
                          </strong>{" "}
                          ({formatDate(intake.captured_at, "")})
                        </span>
                        {intake.attending_provider_name ? (
                          <span>Examined by: {intake.attending_provider_name}</span>
                        ) : null}
                      </div>

                      {intake.capture_note ? (
                        <p className="text-xs text-neutral-600">
                          Note: <span className="italic">{intake.capture_note}</span>
                        </p>
                      ) : null}

                      {intake.status === "encoding" && intake.draft?.editor_name ? (
                        <p className="text-xs font-medium text-brand-700">
                          {intake.draft.is_mine
                            ? "You are currently encoding this form."
                            : `Currently being encoded by ${intake.draft.editor_name}.`}
                        </p>
                      ) : null}

                      {intake.status === "needs_recapture" && intake.flag_reason ? (
                        <div className="flex items-start gap-1.5 rounded-lg border border-alert-200 bg-alert-50 px-2.5 py-1.5 text-xs text-alert-800">
                          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                          <span>
                            <strong>Re-capture requested:</strong> {intake.flag_reason}
                            {intake.flagged_by?.name ? ` (${intake.flagged_by.name})` : ""}
                          </span>
                        </div>
                      ) : null}

                      {intake.status === "voided" && intake.void_reason ? (
                        <p className="text-xs text-neutral-500">
                          Voided by {intake.voided_by?.name || "Staff"}: {intake.void_reason}
                        </p>
                      ) : null}
                    </div>

                    {/* Action buttons */}
                    <div className="flex flex-wrap items-center gap-2">
                      {intake.status === "captured" ? (
                        <button
                          type="button"
                          disabled={isBusy || intake.page_count === 0}
                          onClick={() => handleStartOrResume(intake)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-brand-700 disabled:bg-neutral-200 disabled:text-neutral-500"
                        >
                          {isBusy ? (
                            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                          ) : (
                            <Play size={13} aria-hidden="true" />
                          )}
                          Start Encoding
                        </button>
                      ) : null}

                      {intake.status === "encoding" ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleStartOrResume(intake)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-700 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-ink-600 disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                          ) : (
                            <ClipboardCheck size={14} aria-hidden="true" />
                          )}
                          {intake.awaiting_review && canFinalize
                            ? role === "rhu"
                              ? "Diagnose & Finalize"
                              : "Review & Finalize"
                            : "Resume Encoding"}
                        </button>
                      ) : null}

                      {intake.status === "needs_recapture" ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setAddingPagesFor(intake)}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-700 px-3 text-xs font-semibold text-white hover:bg-ink-600"
                          >
                            <ImagePlus size={14} aria-hidden="true" />
                            Add / Fix Pages
                          </button>
                          <button
                            type="button"
                            disabled={resolveMutation.isPending || intake.page_count === 0}
                            onClick={() => resolveMutation.mutate(intake.id)}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                          >
                            <CheckCircle2 size={14} aria-hidden="true" />
                            Mark Ready
                          </button>
                        </>
                      ) : null}

                      {intake.status === "encoded" && intake.health_record_id ? (
                        <Link
                          to={`/${role}/health-records/${intake.health_record_id}`}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
                        >
                          View Record
                        </Link>
                      ) : null}

                      {intake.can_mutate_pages ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setManagingIntake(intake)}
                            className="inline-flex h-9 items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                          >
                            Pages ({intake.page_count})
                          </button>
                          {intake.status !== "needs_recapture" ? (
                            <button
                              type="button"
                              onClick={() => setFlaggingIntake(intake)}
                              title="Flag blurry or missing page"
                              className="inline-flex h-9 items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-medium text-neutral-600 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-800"
                            >
                              <Flag size={13} aria-hidden="true" />
                              Flag
                            </button>
                          ) : null}
                          {intake.can_void ? (
                            <button
                              type="button"
                              onClick={() => setVoidingIntake(intake)}
                              title="Void wrong or duplicate capture"
                              className="inline-flex h-9 items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-medium text-neutral-500 hover:border-alert-200 hover:bg-alert-50 hover:text-alert-700"
                            >
                              <XCircle size={13} aria-hidden="true" />
                              Void
                            </button>
                          ) : null}
                        </>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Standalone capture modal */}
      <PaperCaptureModal
        open={captureOpen}
        role={role}
        onClose={() => setCaptureOpen(false)}
        onSaved={async (_intake, { captureNext }) => {
          toast.success(
            captureNext
              ? "Paper consultation saved. Ready for the next patient."
              : "Paper consultation saved to For Encoding.",
          );
          await invalidateAll();
        }}
      />

      {/* Add pages modal for existing / flagged intake */}
      <PaperCaptureModal
        open={Boolean(addingPagesFor)}
        role={role}
        existingIntake={addingPagesFor}
        onClose={() => setAddingPagesFor(null)}
        onSaved={async () => {
          toast.success("Additional page(s) uploaded.");
          await invalidateAll();
        }}
      />

      {/* Manage / reorder / rotate / remove pages */}
      {managingIntake ? (
        <ManagePagesModal
          key={`${managingIntake.id}-${managingIntake.version || 0}`}
          intake={managingIntake}
          onClose={() => setManagingIntake(null)}
          onChanged={invalidateAll}
          onOpenAddPages={(item) => setAddingPagesFor(item)}
        />
      ) : null}

      {/* Flag unreadable */}
      <ReasonModal
        open={Boolean(flaggingIntake)}
        title="Flag as Needs Re-capture"
        subtitle={`Explain which page is blurry or cut off for ${flaggingIntake?.patient?.full_name || "this patient"}.`}
        confirmLabel="Flag for Re-capture"
        onClose={() => setFlaggingIntake(null)}
        onConfirm={async (reason) => {
          await flagPaperIntakeRecapture(flaggingIntake.id, reason);
          toast.success("Flagged for re-capture. The staff who captured it has been notified.");
          await invalidateAll();
        }}
      />

      {/* Void intake */}
      <ReasonModal
        open={Boolean(voidingIntake)}
        title="Void Paper Consultation?"
        subtitle={`Enter why this capture for ${voidingIntake?.patient?.full_name || "this patient"} should be voided (e.g., wrong patient or duplicate).`}
        confirmLabel="Void Capture"
        tone="danger"
        onClose={() => setVoidingIntake(null)}
        onConfirm={async (reason) => {
          await voidPaperIntake(voidingIntake.id, reason);
          toast.success("Paper consultation voided.");
          await invalidateAll();
        }}
      />
    </DashboardLayout>
  );
}
