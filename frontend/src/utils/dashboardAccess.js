export function dashboardAccess(user = {}) {
  const permissions = user?.permissions || [];
  return {
    patients: permissions.includes("patients.register"),
    clinical: permissions.includes("clinical.history"),
    inventory: permissions.includes("inventory.view"),
  };
}

export function navigationAllowed(user, path = "") {
  if (user?.role === "admin") return true;
  const permissions = user?.permissions || [];
  if (
    ["bhc", "rhu"].includes(user?.role) &&
    new RegExp(`^/${user.role}/patients(?:/[^/]+)?$`).test(path) &&
    path !== `/${user.role}/patients/add` &&
    permissions.includes("clinical.history")
  ) return true;
  if (/^\/bhc\/families(?:\/|$)/.test(path)) return permissions.includes("families.view");
  if (/^\/rhu\/families(?:\/|$)/.test(path)) return false;
  if (/^\/(bhc|rhu)\/for-encoding(?:\/|$)/.test(path)) {
    return permissions.includes("consultations.encode") || permissions.includes("consultations.finalize");
  }
  if (user?.role === "rhu" && /^\/rhu\/patient-intake(?:\/|$)/.test(path)) {
    return permissions.includes("rhu.intake") || permissions.includes("rhu.manage") || permissions.includes("patients.register");
  }
  if (user?.role === "rhu" && /^\/rhu\/walk-in-check-in(?:\/|$)/.test(path)) {
    return permissions.includes("patients.register");
  }
  if (user?.role === "rhu" && /^\/rhu\/(incoming-referrals|qr-scanner|referrals\/[^/]+)(?:\/|$)/.test(path)) {
    return permissions.includes("rhu.intake") || permissions.includes("rhu.manage");
  }
  if (user?.role === "rhu" && /^\/rhu\/follow-ups(?:\/|$)/.test(path)) {
    return permissions.includes("followups.manage");
  }
  if (user?.role === "rhu" && /^\/rhu\/medicine-and-supply(?:\/|$)/.test(path)) {
    return permissions.includes("inventory.view") || permissions.includes("items.dispense");
  }
  if (user?.role === "rhu" && /^\/rhu\/to-dispense(?:\/|$)/.test(path)) {
    return permissions.includes("items.dispense");
  }
  const permission = /health-records|follow-ups|referrals|qr-scanner|programs/.test(path)
    ? "clinical.history"
    : /patients/.test(path) ? "patients.register"
      : /reports/.test(path) ? "reports.view"
        : /medicine/.test(path) ? "inventory.view" : null;
  return !permission || permissions.includes(permission);
}
