// One entry per permission-gated module. `permission` is what the backend's EnforceActionPermissions
// asks for to read it; `skeleton` is the PageSkeletonLoader variant blurred behind a locked page.
export const ACCESS_MODULES = {
  families: { label: "Households", permission: "families.view", skeleton: "table" },
  familiesManage: { label: "Manage Households", permission: "families.manage", skeleton: "form" },
  patients: { label: "Patients", permission: "patients.register", skeleton: "table" },
  patientDirectory: { label: "Patients", permission: "patients.register", skeleton: "table" },
  consultations: { label: "Consultations", permission: "consultations.encode", skeleton: "form" },
  paperEncoding: { label: "For Encoding", permission: "consultations.encode", skeleton: "table" },
  history: { label: "Health Records & History", permission: "clinical.history", skeleton: "health-records" },
  followups: { label: "Follow-up Management", permission: "followups.manage", skeleton: "follow-ups" },
  referrals: { label: "Referral Submission", permission: "referrals.submit", skeleton: "form" },
  inventory: { label: "Medicines & Health Supplies", permission: "inventory.view", skeleton: "medicine" },
  inventoryManage: { label: "Stock Management", permission: "inventory.manage", skeleton: "medicine" },
  dispensing: { label: "Dispensing", permission: "items.dispense", skeleton: "module" },
  reports: { label: "Reports", permission: "reports.view", skeleton: "reports" },
  rhu: { label: "RHU Operations", permission: "rhu.manage", skeleton: "table" },
  rhuIntake: { label: "Intake", permission: "rhu.intake", skeleton: "table" },
};

/** Admins keep their existing read access (navigationAllowed treats them the same way). */
export function canAccessModule(user, module) {
  if (user?.role === "admin") return true;
  if (module === "patientDirectory" && ["bhc", "rhu"].includes(user?.role) && (user.permissions || []).includes("clinical.history")) return true;
  // Bridge until O5 moves intake APIs off rhu.manage: default desk staff keep Incoming Referrals / QR Scanner.
  if (module === "rhuIntake" && user?.role === "rhu") {
    const permissions = user.permissions || [];
    return permissions.includes("rhu.intake") || permissions.includes("rhu.manage");
  }
  if (module === "paperEncoding" && ["bhc", "rhu"].includes(user?.role)) {
    const permissions = user.permissions || [];
    return permissions.includes("consultations.encode") || permissions.includes("consultations.finalize");
  }
  const permission = ACCESS_MODULES[module]?.permission;
  return Boolean(permission) && (user?.permissions || []).includes(permission);
}
