import test from "node:test";
import assert from "node:assert/strict";
import { dashboardAccess, navigationAllowed } from "./dashboardAccess.js";
import { canAccessModule } from "../config/accessModules.js";

test("dashboard access flags follow assigned duties", () => {
  assert.deepEqual(
    dashboardAccess({ permissions: ["patients.register", "consultations.encode", "inventory.view"] }),
    { patients: true, clinical: false, inventory: true },
  );
  assert.deepEqual(
    dashboardAccess({ permissions: ["clinical.history"] }),
    { patients: false, clinical: true, inventory: false },
  );
});

test("sidebar locks restricted modules but keeps assigned modules and admin navigation", () => {
  const encoder = { permissions: ["patients.register", "inventory.view"] };
  assert.equal(navigationAllowed(encoder, "/bhc/patients"), true);
  assert.equal(navigationAllowed(encoder, "/bhc/medicine-availability"), true);
  for (const path of ["health-records", "referrals", "follow-ups", "reports", "programs"]) {
    assert.equal(navigationAllowed(encoder, `/bhc/${path}`), false);
  }
  assert.equal(navigationAllowed({ role: "admin" }, "/admin/reports"), true);
});

test("RHU doctor availability is not locked behind inventory", () => {
  const rhu = { role: "rhu", permissions: ["clinical.history"] };
  assert.equal(navigationAllowed(rhu, "/rhu/doctor-availability"), true);
  assert.equal(navigationAllowed(rhu, "/rhu/medicine-management"), false);
  assert.equal(navigationAllowed(rhu, "/rhu/follow-ups"), false);
  assert.equal(navigationAllowed({ role: "rhu", permissions: ["followups.manage"] }, "/rhu/follow-ups"), true);
});

test("BHC clinical history can read the directory without gaining patient registration or RHU access", () => {
  const history = { role: "bhc", permissions: ["clinical.history"] };
  assert.equal(navigationAllowed(history, "/bhc/patients"), true);
  assert.equal(navigationAllowed(history, "/bhc/patients/add"), false);
  assert.equal(navigationAllowed(history, "/rhu/patients"), false);
  assert.equal(canAccessModule(history, "patientDirectory"), true);
  assert.equal(canAccessModule(history, "patients"), false);
  assert.equal(canAccessModule({ ...history, role: "rhu" }, "patientDirectory"), true);
  assert.equal(canAccessModule({ role: "bhc", permissions: ["inventory.view"] }, "patientDirectory"), false);
});

test("RHU registration can open the patient directory and add page", () => {
  const rhu = { role: "rhu", permissions: ["patients.register", "clinical.history"] };
  assert.equal(navigationAllowed(rhu, "/rhu/patients"), true);
  assert.equal(navigationAllowed(rhu, "/rhu/patients/add"), true);
  assert.equal(canAccessModule(rhu, "patients"), true);
});

test("RHU history without register can open the patient directory but cannot add", () => {
  const rhu = { role: "rhu", permissions: ["clinical.history"] };
  assert.equal(navigationAllowed(rhu, "/rhu/patients"), true);
  assert.equal(navigationAllowed(rhu, "/rhu/patients/42"), true);
  assert.equal(navigationAllowed(rhu, "/rhu/patients/add"), false);
  assert.equal(canAccessModule(rhu, "patients"), false);
  assert.equal(canAccessModule(rhu, "patientDirectory"), true);
});

test("RHU intake nav locks without rhu.intake or rhu.manage", () => {
  const historyOnly = { role: "rhu", permissions: ["clinical.history"] };
  const desk = { role: "rhu", permissions: ["clinical.history", "rhu.manage"] };
  const intake = { role: "rhu", permissions: ["rhu.intake"] };
  assert.equal(navigationAllowed(historyOnly, "/rhu/incoming-referrals"), false);
  assert.equal(navigationAllowed(historyOnly, "/rhu/qr-scanner"), false);
  assert.equal(navigationAllowed(historyOnly, "/rhu/referrals/AKY-1"), false);
  assert.equal(canAccessModule(historyOnly, "rhuIntake"), false);
  assert.equal(navigationAllowed(desk, "/rhu/incoming-referrals"), true);
  assert.equal(navigationAllowed(desk, "/rhu/qr-scanner"), true);
  assert.equal(navigationAllowed(desk, "/rhu/referrals/AKY-1"), true);
  assert.equal(canAccessModule(desk, "rhuIntake"), true);
  assert.equal(navigationAllowed(intake, "/rhu/incoming-referrals"), true);
  assert.equal(navigationAllowed(intake, "/rhu/referrals/AKY-1"), true);
  assert.equal(canAccessModule(intake, "rhuIntake"), true);
  assert.equal(navigationAllowed({ role: "bhc", permissions: ["clinical.history"] }, "/bhc/referrals"), true);
  assert.equal(navigationAllowed(historyOnly, "/rhu/patients/9/referrals/5"), true);
  assert.equal(navigationAllowed({ role: "rhu", permissions: ["rhu.intake"] }, "/rhu/patients/9/referrals/5"), false);
});

test("RHU Medicine parent and To Dispense follow inventory and dispense duties", () => {
  const inventoryOnly = { role: "rhu", permissions: ["inventory.view"] };
  const dispenseOnly = { role: "rhu", permissions: ["items.dispense"] };

  assert.equal(navigationAllowed(inventoryOnly, "/rhu/medicine-management"), true);
  assert.equal(navigationAllowed(inventoryOnly, "/rhu/medicine-and-supply"), true);
  assert.equal(navigationAllowed(inventoryOnly, "/rhu/to-dispense"), false);

  assert.equal(navigationAllowed(dispenseOnly, "/rhu/to-dispense"), true);
  assert.equal(navigationAllowed(dispenseOnly, "/rhu/medicine-and-supply"), true);
  assert.equal(navigationAllowed(dispenseOnly, "/rhu/medicine-management"), false);
});

test("RHU Patient Intake and Visit Check-in follow intake and register duties", () => {
  const intakeStaff = { role: "rhu", permissions: ["patients.register", "rhu.intake"] };
  const historyOnly = { role: "rhu", permissions: ["clinical.history"] };
  const intakeOnly = { role: "rhu", permissions: ["rhu.intake"] };
  const registerOnly = { role: "rhu", permissions: ["patients.register"] };
  const manageOnly = { role: "rhu", permissions: ["rhu.manage"] };

  assert.equal(navigationAllowed(intakeStaff, "/rhu/walk-in-check-in"), true);
  assert.equal(navigationAllowed(intakeStaff, "/rhu/patient-intake"), true);
  assert.equal(navigationAllowed(registerOnly, "/rhu/patient-intake"), true);
  assert.equal(navigationAllowed(registerOnly, "/rhu/walk-in-check-in"), true);
  assert.equal(navigationAllowed(manageOnly, "/rhu/patient-intake"), true);
  assert.equal(navigationAllowed(intakeOnly, "/rhu/patient-intake"), true);
  assert.equal(navigationAllowed(historyOnly, "/rhu/walk-in-check-in"), false);
  assert.equal(navigationAllowed(historyOnly, "/rhu/patient-intake"), false);
  assert.equal(navigationAllowed(intakeOnly, "/rhu/walk-in-check-in"), false);
  assert.equal(navigationAllowed(manageOnly, "/rhu/walk-in-check-in"), false);
  assert.equal(intakeOnly ? navigationAllowed(intakeOnly, "/rhu/incoming-referrals") : false, true);
});

test("For Encoding worklist follows consultations.encode and consultations.finalize", () => {
  const encoder = { role: "bhc", permissions: ["patients.register", "consultations.encode"] };
  const bhw = { role: "bhc", permissions: ["patients.register"] };
  const rhuDoctor = { role: "rhu", permissions: ["clinical.history", "consultations.finalize"] };
  const rhuDesk = { role: "rhu", permissions: ["patients.register", "rhu.intake"] };

  assert.equal(navigationAllowed(encoder, "/bhc/for-encoding"), true);
  assert.equal(canAccessModule(encoder, "paperEncoding"), true);
  assert.equal(navigationAllowed(bhw, "/bhc/for-encoding"), false);
  assert.equal(canAccessModule(bhw, "paperEncoding"), false);
  assert.equal(navigationAllowed(rhuDoctor, "/rhu/for-encoding"), true);
  assert.equal(canAccessModule(rhuDoctor, "paperEncoding"), true);
  assert.equal(navigationAllowed(rhuDesk, "/rhu/for-encoding"), false);
  assert.equal(canAccessModule(rhuDesk, "paperEncoding"), false);
});
