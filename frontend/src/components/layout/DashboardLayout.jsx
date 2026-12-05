import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Menu } from "lucide-react";
import { getPaperIntakeSummary } from "../../services/paperIntakeService";
import { queryKeys } from "../../utils/queryKeys";
import WorkingFacility from "./WorkingFacility";
import { PatientRegistrationEntryProvider } from "../features/patients/PatientRegistrationEntry";
import TopBarBreadcrumbs from "./TopBarBreadcrumbs";
import { getBreadcrumbs } from "../../utils/breadcrumbs";
import { navigationAllowed } from "../../utils/dashboardAccess";
import {
  applySidebarAccess,
  hasSidebarOpenIntent,
  isSidebarPathActive,
} from "../../utils/sidebarNavigation";
import { useLocation, useNavigate } from "react-router";
import { getCurrentUser, logoutUser } from "../../utils/auth";
import { formDraftOwnerContext } from "../../utils/formDraftRequest";
import { prepareDraftLogout, draftLogoutDescription, hasActiveFormDraft } from "../../services/formDraftSession";
import {
  formatFacilityName,
  formatUserName,
} from "../../utils/formatters";
import { sidebarAccountSubtitle } from "../../utils/sidebarAccountRole";
import { useNotifications } from "../../hooks/useNotificationsContext";
import {
  ConfirmationModal,
  ConnectionStatusBanner,
  TopLoadingBar,
} from "../common";
import useConnectionStatus from "../../hooks/useConnectionStatus";
import { useAkayLoadingLifecycle } from "../../hooks/useAkayLoadingLifecycle";
import {
  AKAY_CONTENT_LOADING_END,
  AKAY_CONTENT_LOADING_START,
} from "../../utils/loadingEvents";
import NotificationDropdown from "../features/notifications/NotificationDropdown";
import NotificationModal from "../features/notifications/NotificationModal";
import {
  DesktopSidebar,
  MobileSidebarDrawer,
  menuByRole,
} from "./sidebar";

let sidebarExpandedMemory = false;
const ROUTE_LOADING_MIN_MS = 520;
const ROUTE_LOADING_FADE_MS = 360;

export default function DashboardLayout({
  role,
  title,
  children,
  hideSidebar = false,
  // Replaces the default content padding, for pages that manage their own
  // edge spacing (e.g. a full-bleed board that fills the viewport).
  contentClassName = "px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-5 lg:p-6",
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();

  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(() => hasSidebarOpenIntent(location));
  const [sidebarExpanded, setSidebarExpanded] = useState(() => hasSidebarOpenIntent(location) || sidebarExpandedMemory);

  const {
    unreadCount,
    markAsRead,
    deleteNotification,
    selectedNotif,
    setSelectedNotif,
  } = useNotifications();

  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [logoutModalOpen, setLogoutModalOpen] = useState(false);
  const [logoutLoading, setLogoutLoading] = useState(false);
  const [logoutDraftDescription, setLogoutDraftDescription] = useState("Make sure your work is saved before signing out.");
  const [logoutChecking, setLogoutChecking] = useState(false);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeLoadingComplete, setRouteLoadingComplete] = useState(false);
  const [contentLoadingCount, setContentLoadingCount] = useState(0);
  const routeLoadingStartedAtRef = useRef(0);
  const routeCompleteTimerRef = useRef(null);
  const routeFadeTimerRef = useRef(null);
  const connectionStatus = useConnectionStatus();
  const { shouldShowRouteLoading } = useAkayLoadingLifecycle();
  const routeKey = location.pathname;

  const currentUser = getCurrentUser();
  const canSeePaperBadge =
    (role === "bhc" || role === "rhu") &&
    ((currentUser?.permissions || []).includes("consultations.encode") ||
      (currentUser?.permissions || []).includes("consultations.finalize"));
  const { data: paperSummary } = useQuery({
    queryKey: queryKeys.paperIntakeSummary(role),
    queryFn: () => getPaperIntakeSummary(),
    enabled: canSeePaperBadge,
    staleTime: 60_000,
    retry: false,
  });

  // Unassigned modules stay listed but locked, so every account keeps the same navigation layout.
  const menuSections = (menuByRole[role] || []).map(section => ({ ...section,
    items: section.items.map((item) => {
      const accessed = applySidebarAccess(item, currentUser, navigationAllowed);
      if (
        !accessed.locked &&
        (accessed.path === "/bhc/for-encoding" || accessed.path === "/rhu/for-encoding") &&
        Number(paperSummary?.pending_total) > 0
      ) {
        return {
          ...accessed,
          badge: {
            count: Number(paperSummary.pending_total),
            tone: Number(paperSummary.overdue_amber) > 0 ? "amber" : "neutral",
          },
        };
      }
      return accessed;
    }),
  }));
  const user = getCurrentUser() || {
    name: "AKAY User",
    position: "Personnel",
    facility: "Bulakan, Bulacan",
  };
  const displayUser = {
    ...user,
    name: formatUserName(user, "AKAY User"),
    roleLabel: sidebarAccountSubtitle(user),
    facility: formatFacilityName(
      user.facility_name ||
        user.facilityName ||
        user.assigned_facility ||
        user.assignedFacility ||
        user.facility ||
        user.assignedBarangayHealthCenter ||
        user.assignedRuralHealthUnit ||
        user.barangayHealthCenter ||
        user.barangay_health_center ||
        user.ruralHealthUnit ||
        user.rural_health_unit,
      role === "admin" ? "Municipal Health Office" : "No facility assigned",
    ),
  };

  useEffect(() => {
    sidebarExpandedMemory = sidebarExpanded;
  }, [sidebarExpanded]);

  useEffect(() => {
    function clearRouteLoadingTimers() {
      window.clearTimeout(routeCompleteTimerRef.current);
      window.clearTimeout(routeFadeTimerRef.current);
    }

    if (!shouldShowRouteLoading(routeKey)) {
      clearRouteLoadingTimers();
      setRouteLoading(false);
      setRouteLoadingComplete(false);
      return undefined;
    }

    clearRouteLoadingTimers();
    routeLoadingStartedAtRef.current = Date.now();
    setRouteLoading(true);
    setRouteLoadingComplete(false);

    return clearRouteLoadingTimers;
  }, [routeKey, shouldShowRouteLoading]);

  useEffect(() => {
    function handleContentLoadingStart() {
      setContentLoadingCount((count) => count + 1);
    }

    function handleContentLoadingEnd() {
      setContentLoadingCount((count) => Math.max(0, count - 1));
    }

    window.addEventListener(
      AKAY_CONTENT_LOADING_START,
      handleContentLoadingStart,
    );
    window.addEventListener(AKAY_CONTENT_LOADING_END, handleContentLoadingEnd);

    return () => {
      window.removeEventListener(
        AKAY_CONTENT_LOADING_START,
        handleContentLoadingStart,
      );
      window.removeEventListener(
        AKAY_CONTENT_LOADING_END,
        handleContentLoadingEnd,
      );
    };
  }, []);

  useEffect(() => {
    window.clearTimeout(routeCompleteTimerRef.current);
    window.clearTimeout(routeFadeTimerRef.current);

    if (!routeLoading || contentLoadingCount > 0) return undefined;

    const elapsed = Date.now() - routeLoadingStartedAtRef.current;
    const completionDelay = Math.max(ROUTE_LOADING_MIN_MS - elapsed, 120);

    routeCompleteTimerRef.current = window.setTimeout(() => {
      setRouteLoadingComplete(true);
      routeFadeTimerRef.current = window.setTimeout(() => {
        setRouteLoading(false);
        setRouteLoadingComplete(false);
      }, ROUTE_LOADING_FADE_MS);
    }, completionDelay);

    return () => {
      window.clearTimeout(routeCompleteTimerRef.current);
      window.clearTimeout(routeFadeTimerRef.current);
    };
  }, [contentLoadingCount, routeLoading, routeKey]);

  useEffect(() => {
    if (!connectionStatus.restoredAt) return;

    queryClient.refetchQueries({ type: "active" });
  }, [connectionStatus.restoredAt, queryClient]);

  useEffect(() => {
    function handleBlockingLoadingStart() {
      setIsNotifOpen(false);
      setMobileDrawerOpen(false);
    }

    window.addEventListener(
      "akay:blocking-loading-start",
      handleBlockingLoadingStart,
    );

    return () => {
      window.removeEventListener(
        "akay:blocking-loading-start",
        handleBlockingLoadingStart,
      );
    };
  }, []);

  async function handleLogoutRequest() {
    if (logoutLoading || logoutChecking) return;
    setIsNotifOpen(false);
    setMobileDrawerOpen(false);
    setLogoutModalOpen(true);
    if (hasActiveFormDraft(formDraftOwnerContext(getCurrentUser() || {}))) {
      setLogoutChecking(true);
      try {
        const report = await prepareDraftLogout(formDraftOwnerContext(getCurrentUser() || {}));
        setLogoutDraftDescription(draftLogoutDescription(report));
      } finally { setLogoutChecking(false); }
    }
  }

  async function handleConfirmLogout() {
    if (logoutLoading || logoutChecking) return;

    setLogoutLoading(true);
    try {
      await logoutUser();
    } catch (error) {
      if (import.meta.env.DEV) {
        console.warn("Logout endpoint was unavailable; local session cleared.", {
          status: error?.status || null,
          code: error?.code || "",
        });
      }
    } finally {
      setLogoutModalOpen(false);
      setLogoutLoading(false);
      navigate("/login", { replace: true });
    }
  }

  function isMenuActive(path) {
    return isSidebarPathActive(path, location, role);
  }

  const handleDropdownSelect = (notif) => {
    markAsRead(notif.id);
    setIsNotifOpen(false);
    if (notif?.link) {
      navigate(notif.link);
      return;
    }
    setSelectedNotif(notif);
    setIsModalOpen(true);
  };

  const handleSeeAll = () => {
    setIsNotifOpen(false);
    navigate("/notifications");
  };

  const handleCloseModal = () => {
    setIsModalOpen(false);
    setSelectedNotif(null);
  };

  return (
    <PatientRegistrationEntryProvider role={role}>
    <div className="relative flex h-dvh overflow-hidden bg-[var(--color-shell)] text-neutral-900">
      <style>
        {`
          .akay-sidebar-scroll {
            scrollbar-width: none;
            -ms-overflow-style: none;
          }

          .akay-sidebar-scroll::-webkit-scrollbar {
            display: none;
          }

          .akay-content-scroll {
            scrollbar-width: thin;
            scrollbar-color: var(--color-neutral-300) transparent;
          }

          .akay-content-scroll::-webkit-scrollbar {
            width: 5px;
          }

          .akay-content-scroll::-webkit-scrollbar-track {
            background: transparent;
          }

          .akay-content-scroll::-webkit-scrollbar-thumb {
            background-color: var(--color-neutral-300);
            border-radius: 999px;
          }
        `}
      </style>

      {!hideSidebar && (
        <div className="no-print">
          <DesktopSidebar
            expanded={sidebarExpanded}
            menuSections={menuSections}
            user={displayUser}
            isMenuActive={isMenuActive}
            onToggle={() => setSidebarExpanded((prev) => !prev)}
            onLogout={handleLogoutRequest}
          />

          {mobileDrawerOpen && (
            <div
              onClick={() => setMobileDrawerOpen(false)}
              className="fixed inset-0 z-40 bg-gray-950/25 transition-opacity md:hidden"
            />
          )}

          <MobileSidebarDrawer
            open={mobileDrawerOpen}
            menuSections={menuSections}
            user={displayUser}
            isMenuActive={isMenuActive}
            onClose={() => setMobileDrawerOpen(false)}
            onLogout={handleLogoutRequest}
          />
        </div>
      )}

      <main
        className={`flex h-dvh min-w-0 flex-1 flex-col transition-[margin] duration-300 ease-in-out md:p-2 ${
          hideSidebar ? "" : sidebarExpanded ? "md:ml-60 md:pl-0" : "md:ml-[72px] md:pl-0"
        }`}
      >
        {/* The content canvas: a rounded sheet inset in the tinted shell. */}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--color-bg)] md:rounded-xl md:border md:border-neutral-200/80 md:shadow-xs">
<header className="no-print relative z-30 shrink-0 border-b border-neutral-200/80 bg-white font-sans antialiased">
  <div className="flex h-14 items-center justify-between px-3.5 sm:px-5">
<div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
  {!hideSidebar && (
    <button
      type="button"
      onClick={() => setMobileDrawerOpen(true)}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-600 shadow-xs transition-colors hover:bg-neutral-50 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-400/50 md:hidden"
      aria-label="Open sidebar"
    >
      <Menu size={16} />
    </button>
  )}

  <TopBarBreadcrumbs crumbs={getBreadcrumbs(location.pathname, title, location.search)} />
</div>

            <div className="flex items-center gap-2">
              <WorkingFacility />
              <div className="relative z-[100]">
                <button
                  type="button"
                  onClick={() => setIsNotifOpen((prev) => !prev)}
                  className="relative flex h-9 w-9 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-400/50"
                  aria-label={
                    unreadCount > 0
                      ? `Notifications, ${unreadCount} unread`
                      : "Notifications"
                  }
                >
                  <Bell size={16} />
                  {unreadCount > 0 && (
                    <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-ink-700 px-1 text-[10px] font-semibold leading-none text-white tabular-nums ring-2 ring-white">
                      {unreadCount > 99 ? "99+" : unreadCount}
                    </span>
                  )}
                </button>

                {isNotifOpen && (
                  <NotificationDropdown
                    isOpen={isNotifOpen}
                    onClose={() => setIsNotifOpen(false)}
                    onSelect={handleDropdownSelect}
                    onSeeAll={handleSeeAll}
                  />
                )}
              </div>
            </div>
          </div>
</header>
        <ConnectionStatusBanner
          isOnline={connectionStatus.isOnline}
          restoredAt={connectionStatus.restoredAt}
        />
        <TopLoadingBar active={routeLoading} complete={routeLoadingComplete} />

        <section className={`akay-content-scroll min-w-0 flex-1 overflow-y-auto overflow-x-hidden ${contentClassName}`}>
          {children}
        </section>
        </div>
      </main>

      <NotificationModal
        isOpen={isModalOpen}
        onClose={handleCloseModal}
        notification={selectedNotif}
        onViewRecord={(notif) => {
          if (notif?.link) {
            handleCloseModal();
            navigate(notif.link);
          }
        }}
        onDelete={deleteNotification}
      />

      <ConfirmationModal
        open={logoutModalOpen}
        title="Log out?"
        description={logoutChecking ? "Checking unfinished input before signing out…" : logoutDraftDescription}
        confirmText="Log out"
        cancelText="Keep Working"
        loading={logoutLoading || logoutChecking}
        loadingText={logoutChecking ? "Checking drafts..." : "Logging out..."}
        onCancel={() => {
          if (!logoutLoading && !logoutChecking) setLogoutModalOpen(false);
        }}
        onConfirm={handleConfirmLogout}
      />
    </div>
    </PatientRegistrationEntryProvider>
  );
}
