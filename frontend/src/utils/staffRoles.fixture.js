/** Shape of GET /staff-roles, mirroring backend StaffRoles, for unit tests only. */
const bhcAvailable = ["patients.register", "consultations.encode", "consultations.finalize", "clinical.history", "clinical.background.update", "records.correct", "followups.manage", "referrals.submit", "inventory.view", "inventory.manage", "items.dispense", "reports.view", "families.view", "families.manage"];
const rhuAvailable = ["patients.register", "consultations.encode", "consultations.finalize", "clinical.history", "records.correct", "followups.manage", "inventory.view", "inventory.manage", "items.dispense", "reports.view", "rhu.manage", "rhu.intake", "rhu.providers.manage", "conditions.confirm"];
const rhuNurse = ["patients.register", "clinical.history", "rhu.manage", "rhu.providers.manage", "conditions.confirm", "inventory.view", "reports.view"];
const encoder = ["patients.register", "consultations.encode", "inventory.view"];
export const rolesData = {
  roles: [
    { key: "midwife", label: "Midwife", tier: "bhc", licensed: true, defaults: bhcAvailable },
    { key: "bhw", label: "BHW", tier: "bhc", licensed: false, defaults: ["patients.register"] },
    { key: "encoder", label: "Encoder", tier: "bhc", licensed: false, defaults: encoder },
    { key: "nurse", label: "Nurse", tier: "rhu", licensed: true, defaults: rhuNurse },
    { key: "doctor", label: "Doctor", tier: "rhu", licensed: true, defaults: rhuAvailable },
    { key: "intake_staff", label: "RHU Staff", tier: "rhu", licensed: false, defaults: ["patients.register", "rhu.intake", "inventory.view"] },
  ],
  available: {
    bhc: bhcAvailable,
    rhu: rhuAvailable,
  },
};
