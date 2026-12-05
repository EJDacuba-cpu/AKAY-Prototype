import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ChevronDown, ChevronRight, Lock } from "lucide-react";
import { RESTRICTED_MESSAGE } from "../../common/access/RestrictedArea";
import {
  LOCKED_NAV_ITEM_CLASS,
  SECTION_LABEL_CLASS,
  childLinkClass,
  navItemClass,
} from "./sidebarStyles";

export default function FullSidebarNav({ menuSections, isMenuActive, onNavigate }) {
  const navigate = useNavigate();
  const [expandedGroups, setExpandedGroups] = useState({});

  useEffect(() => {
    setExpandedGroups((current) => {
      const next = { ...current };
      let changed = false;
      menuSections.forEach((section) => {
        section.items.forEach((item) => {
          if (item.children?.length && isMenuActive(item.path) && !Object.hasOwn(next, item.path)) {
            next[item.path] = true;
            changed = true;
          }
        });
      });
      return changed ? next : current;
    });
  }, [isMenuActive, menuSections]);

  return (
    <nav className="akay-sidebar-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-1">
      {menuSections.map((section) => (
        <div key={section.section} className="mb-5">
          <p className={`mb-1.5 ${SECTION_LABEL_CLASS}`}>{section.section}</p>

          <div className="space-y-0.5">
            {section.items.map((item) => {
              const Icon = item.icon;
              const active = isMenuActive(item.path);
              const hasChildren = item.children?.length > 0;
              const expanded = expandedGroups[item.path] ?? active;

              if (item.locked) {
                return (
                  <span
                    key={`${section.section}-${item.label}`}
                    role="link"
                    aria-disabled="true"
                    tabIndex={0}
                    aria-label={`${item.label}: ${RESTRICTED_MESSAGE}`}
                    title={RESTRICTED_MESSAGE}
                    className={`${LOCKED_NAV_ITEM_CLASS} gap-2.5 pl-2.5 pr-3`}
                  >
                    <Icon size={16} strokeWidth={1.9} className="shrink-0" />
                    <span className="truncate">{item.label}</span>
                    <Lock size={13} className="ml-auto shrink-0" aria-hidden="true" />
                  </span>
                );
              }

              if (hasChildren) {
                return (
                  <div key={`${section.section}-${item.label}`} className="space-y-0.5">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => {
                        setExpandedGroups((current) => ({
                          ...current,
                          [item.path]: (!active && Boolean(item.defaultPath)) || !expanded,
                        }));
                        if (!active && item.defaultPath) navigate(item.defaultPath, { state: { openSidebarGroup: item.path } });
                      }}
                      className={`${navItemClass(active)} gap-2.5 pl-2.5 pr-3 text-left`}
                    >
                      <Icon
                        size={16}
                        strokeWidth={active ? 2.25 : 1.9}
                        className="shrink-0"
                      />
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {expanded ? (
                        <ChevronDown size={14} className="shrink-0" />
                      ) : (
                        <ChevronRight size={14} className="shrink-0" />
                      )}
                    </button>

                    {expanded && (
                      <div className="ml-[19px] space-y-0.5 border-l border-neutral-200 pl-1.5 pt-0.5">
                        {item.children.map((child) => {
                          const childActive = isMenuActive(child.path);
                          return (
                            <Link
                              key={child.path}
                              to={child.path}
                              aria-current={childActive ? "page" : undefined}
                              onClick={onNavigate}
                              className={childLinkClass(childActive)}
                            >
                              {childActive && (
                                <span className="absolute -left-[7px] top-1.5 bottom-1.5 w-0.5 rounded-full bg-brand-600" />
                              )}
                              {child.label}
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              }

              return (
                <Link
                  key={`${section.section}-${item.label}`}
                  to={item.path}
                  onClick={onNavigate}
                  className={`${navItemClass(active)} gap-2.5 pl-2.5 pr-3`}
                >
                  <Icon
                    size={16}
                    strokeWidth={active ? 2.25 : 1.9}
                    className="shrink-0"
                  />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.badge?.count > 0 ? (
                    <span
                      className={`ml-auto inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                        item.badge.tone === "amber"
                          ? "bg-amber-100 text-amber-900 ring-1 ring-amber-300"
                          : active
                            ? "bg-white/25 text-white"
                            : "bg-neutral-200 text-neutral-700"
                      }`}
                    >
                      {item.badge.count > 99 ? "99+" : item.badge.count}
                    </span>
                  ) : null}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}
