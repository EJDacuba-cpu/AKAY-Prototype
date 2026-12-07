import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createElement, act } from "react";
import { Window } from "happy-dom";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { MemoryRouter } from "react-router";
import { rolesData } from "../../utils/staffRoles.fixture.js";

const dom = new Window({ url: "http://localhost/" });
for (const key of ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "Event", "CustomEvent", "Node"]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? dom : dom[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = await import("react-dom/client");

const requests = [];
globalThis.rolePresetApi = async (path, options) => {
  if (options?.method === "POST") requests.push(options.body);
  return { available: true, data: { id: 1 }, invite: { delivery: "sent" } };
};
globalThis.rolePresetFixture = rolesData;

const cacheDir = mkdtempSync(join(tmpdir(), "akay-role-presets-"));
const server = await createServer({
  configFile: false,
  cacheDir,
  optimizeDeps: { noDiscovery: true, include: [] },
  plugins: [
    {
      name: "role-preset-fixtures",
      enforce: "pre",
      load(id) {
        const path = id.replaceAll("\\", "/");
        if (path.endsWith("/layout/DashboardLayout.jsx")) return "export default function Layout({children}) { return children; }";
        if (path.endsWith("/services/apiClient.js")) return "export const apiRequest = (...args) => globalThis.rolePresetApi(...args); export const unwrapData = value => value.data;";
        if (path.endsWith("/services/notificationService.js")) return "export const notifyNotificationChange = () => {};";
        if (path.endsWith("/services/facilityService.js")) return "export const getBarangayHealthCenters = async () => [{id:1,name:'Test BHC',status:'active'}]; export const getRuralHealthUnits = async () => [{id:2,name:'Test RHU',status:'active'}];";
        if (path.endsWith("/services/staffRolesService.js")) return "export const getStaffRoles = async () => globalThis.rolePresetFixture;";
        if (path.endsWith("/access/FacilityPickerModal.jsx")) return "import {createElement} from 'react'; export default function Picker({facilities,onSelect}) { return createElement('button',{type:'button',onClick:()=>onSelect(facilities[0])},`Select ${facilities[0].name}`); }";
      },
    },
    react(),
  ],
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});

const { default: AddUser } = await server.ssrLoadModule("/src/pages/admin/AddUser.jsx");

after(async () => {
  await server.close();
  await dom.happyDOM.close();
  delete globalThis.rolePresetApi;
  delete globalThis.rolePresetFixture;
  if (!resolve(cacheDir).startsWith(resolve(tmpdir()) + sep)) throw new Error("Unexpected cache directory");
  rmSync(cacheDir, { recursive: true, force: true });
});

async function withForm(run) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const button = text => [...document.querySelectorAll("button")].find(node => node.textContent.trim() === text || node.getAttribute("aria-label") === text);
  const click = async text => {
    const target = button(text);
    assert.ok(target, `missing button: ${text}`);
    await act(async () => target.click());
  };
  const input = label => [...container.querySelectorAll("label")].find(node => node.textContent.trim().startsWith(label))?.querySelector("input");
  const type = async (field, value) => {
    assert.ok(field);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    await act(async () => root.render(createElement(MemoryRouter, {}, createElement(AddUser))));
    await run({ container, button, click, input, type });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

test("BHC Midwife locks all 14 checked checkboxes and Encoder locks its 3 preset duties while allowing optional additions", async () => {
  requests.length = 0;
  await withForm(async ({ container, button, click, input, type }) => {
    await act(async () => [...container.querySelectorAll("button")].find(node => node.textContent.startsWith("Barangay Health Center")).click());
    await click("Select Test BHC");
    await click("Continue");
    await type(input("Full name"), "Midwife Example");
    await type(input("Email"), "midwife@example.test");
    await type(input("Contact number"), "09171234567");
    await click("Continue");

    const midwifeBoxes = [...container.querySelectorAll('input[type="checkbox"]')];
    assert.equal(midwifeBoxes.length, 14);
    assert.ok(midwifeBoxes.every(box => box.checked && box.disabled));
    assert.equal(button("Reset to role defaults"), undefined);

    // Switching to Encoder should not prompt Replace access because Midwife was unmodified.
    await click("Encoder");
    const encoderBoxes = [...container.querySelectorAll('input[type="checkbox"]')];
    assert.equal(encoderBoxes.length, 14);
    assert.equal(encoderBoxes.filter(box => box.disabled).length, 3);
    assert.equal(encoderBoxes.filter(box => box.checked).length, 3);
    assert.equal(button("Reset to role defaults").disabled, true);

    // Clicking a locked preset checkbox cannot uncheck it.
    const registerBox = input("Register patients");
    assert.equal(registerBox.disabled, true);
    assert.equal(registerBox.checked, true);
    await act(async () => registerBox.click());
    assert.equal(registerBox.checked, true);

    // Optional checkbox can be toggled on and then reset back to defaults.
    const manageStockBox = input("Manage stock");
    assert.equal(manageStockBox.disabled, false);
    assert.equal(manageStockBox.checked, false);
    await act(async () => manageStockBox.click());
    assert.equal(manageStockBox.checked, true);
    assert.equal(button("Reset to role defaults").disabled, false);

    await click("Reset to role defaults");
    assert.equal(input("Manage stock").checked, false);
    assert.equal(input("Register patients").checked, true);
    assert.equal(button("Reset to role defaults").disabled, true);

    // Switch back to Midwife and submit: all 14 BHC permissions are sent.
    await click("Midwife");
    await click("Continue");
    await act(async () => container.querySelector('input[type="checkbox"]').click());
    await click("Create Account");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].staff_role, "midwife");
    assert.equal(requests[0].permissions.length, 14);
  });
});

test("RHU Doctor selects and locks all 14 RHU checkboxes and submits them all", async () => {
  requests.length = 0;
  await withForm(async ({ container, click, input, type }) => {
    await act(async () => [...container.querySelectorAll("button")].find(node => node.textContent.startsWith("Rural Health Unit")).click());
    await click("Select Test RHU");
    await click("Continue");
    await type(input("Full name"), "Doctor Example");
    await type(input("Email"), "doctor@example.test");
    await type(input("Contact number"), "09171234567");
    await click("Continue");

    // Nurse opens first with 7 locked presets.
    const nurseBoxes = [...container.querySelectorAll('input[type="checkbox"]')];
    assert.equal(nurseBoxes.length, 14);
    assert.equal(nurseBoxes.filter(box => box.disabled && box.checked).length, 7);

    // Selecting Doctor checks and locks all 14 RHU duties.
    await click("Doctor");
    const doctorBoxes = [...container.querySelectorAll('input[type="checkbox"]')];
    assert.equal(doctorBoxes.length, 14);
    assert.ok(doctorBoxes.every(box => box.checked && box.disabled));

    await type(input("PRC License No."), "0012345");
    await click("Continue");
    await act(async () => container.querySelector('input[type="checkbox"]').click());
    await click("Create Account");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].staff_role, "doctor");
    assert.equal(requests[0].permissions.length, 14);
  });
});
