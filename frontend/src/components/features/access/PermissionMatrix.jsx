import { RotateCcw } from "lucide-react";
import { LICENSED_PERMISSIONS, PERMISSION_CATALOG, PERMISSION_GROUPS } from "../../../utils/actionPermissions";
import { AccessChip } from "./AccessChips";

/** Checklist of the duties available at the account's facility, grouped by module. Role preset duties are pre-ticked and locked. */
export default function PermissionMatrix({ permissions, available, defaults, licensedRole, onChange, onReset }) {
  const lockedSet = new Set(defaults);
  const groups = PERMISSION_GROUPS
    .map(group => ({ ...group, keys: available.filter(key => PERMISSION_CATALOG[key].group === group.key) }))
    .filter(group => group.keys.length);
  const isChecked = key => lockedSet.has(key) || permissions.includes(key);
  const selected = available.filter(isChecked).length;
  const hasLocked = available.some(key => lockedSet.has(key));
  const allLocked = available.length > 0 && available.every(key => lockedSet.has(key));
  const hasCustomizations = available.some(key => !lockedSet.has(key) && permissions.includes(key));

  function row(key) {
    const locked = lockedSet.has(key);
    const checked = isChecked(key);
    const info = PERMISSION_CATALOG[key];
    return (
      <label
        key={key}
        className={`flex items-start gap-2.5 rounded-md p-2 text-sm ${
          locked
            ? "cursor-not-allowed select-none bg-slate-100/80"
            : checked
              ? "cursor-pointer bg-slate-50"
              : "cursor-pointer hover:bg-slate-50/70"
        }`}
      >
        <input
          type="checkbox"
          className={locked ? "mt-0.5 cursor-not-allowed accent-slate-400 opacity-60" : "mt-0.5 cursor-pointer"}
          checked={checked}
          disabled={locked}
          onChange={event => {
            if (!locked) onChange(key, event.target.checked);
          }}
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className={`font-medium ${locked ? "text-slate-500" : "text-slate-800"}`}>{info.label}</span>
            {checked && !locked && <AccessChip kind="added" />}
            {checked && !licensedRole && LICENSED_PERMISSIONS.includes(key) && <AccessChip kind="licensed" />}
          </span>
          <span className={`mt-0.5 block text-xs ${locked ? "text-slate-400" : "text-slate-500"}`}>{info.note}</span>
          {info.requires && (
            <span className="mt-0.5 block text-[11px] text-slate-400">
              Also ticks {info.requires.map(required => PERMISSION_CATALOG[required].label).join(", ")}.
            </span>
          )}
        </span>
      </label>
    );
  }

  return (
    <div role="group" aria-labelledby="access-matrix-title" className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="access-matrix-title" className="text-sm font-semibold text-slate-900">Access · {selected} of {available.length} selected</h2>
          {hasLocked && (
            <p className="mt-0.5 text-xs text-slate-500">
              {allLocked
                ? "All duties at this facility are included in this role's preset and cannot be unchecked."
                : "Greyed-out duties are part of this role's preset and cannot be unchecked."}
            </p>
          )}
        </div>
        {!allLocked && (
          <button
            type="button"
            onClick={onReset}
            disabled={!hasCustomizations}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 disabled:cursor-not-allowed disabled:text-slate-400"
          >
            <RotateCcw size={13} aria-hidden="true" /> Reset to role defaults
          </button>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {groups.map(group => (
          <div key={group.key} className="rounded-lg border border-slate-200 p-2">
            <p className="px-2 pt-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{group.label}</p>
            <div className="mt-1 space-y-0.5">{group.keys.map(row)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
