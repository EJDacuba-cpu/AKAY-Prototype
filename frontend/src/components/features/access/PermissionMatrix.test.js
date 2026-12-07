import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { rolesData } from "../../../utils/staffRoles.fixture.js";
import { availableDuties, roleDefaults } from "../../../utils/staffRoles.js";

const cacheDir = mkdtempSync(join(tmpdir(), "akay-permission-matrix-"));
const server = await createServer({
  configFile: false,
  cacheDir,
  plugins: [react()],
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});

after(async () => {
  await server.close();
  if (!resolve(cacheDir).startsWith(resolve(tmpdir()) + sep)) throw new Error("Unexpected cache directory");
  rmSync(cacheDir, { recursive: true, force: true });
});

const { default: PermissionMatrix } = await server.ssrLoadModule("/src/components/features/access/PermissionMatrix.jsx");

function checkboxMatches(html) {
  return [...html.matchAll(/<input\b[^>]*type="checkbox"[^>]*>/g)].map(match => match[0]);
}

test("Midwife and Doctor presets render all facility duties checked and disabled with no Added badges or Reset button", () => {
  for (const [roleKey, tier] of [["midwife", "bhc"], ["doctor", "rhu"]]) {
    const available = availableDuties(rolesData, tier);
    const defaults = roleDefaults(rolesData, roleKey);
    const html = renderToStaticMarkup(createElement(PermissionMatrix, {
      permissions: defaults,
      available,
      defaults,
      licensedRole: true,
      onChange() {},
      onReset() {},
    }));

    assert.match(html, new RegExp(`Access · ${available.length} of ${available.length} selected`), roleKey);
    const boxes = checkboxMatches(html);
    assert.equal(boxes.length, available.length, roleKey);
    for (const box of boxes) {
      assert.match(box, /\bchecked=""/, roleKey);
      assert.match(box, /\bdisabled=""/, roleKey);
    }
    assert.doesNotMatch(html, />Added</, roleKey);
    assert.doesNotMatch(html, /Reset to role defaults/, roleKey);
  }
});

test("Encoder locks its 3 preset duties while leaving optional duties interactive and controlling Reset state", () => {
  const available = availableDuties(rolesData, "bhc");
  const defaults = roleDefaults(rolesData, "encoder");

  const baseHtml = renderToStaticMarkup(createElement(PermissionMatrix, {
    permissions: defaults,
    available,
    defaults,
    licensedRole: false,
    onChange() {},
    onReset() {},
  }));
  const baseBoxes = checkboxMatches(baseHtml);
  assert.equal(baseBoxes.length, available.length);
  assert.equal(baseBoxes.filter(box => /\bdisabled=""/.test(box)).length, defaults.length);
  assert.equal(baseBoxes.filter(box => /\bchecked=""/.test(box)).length, defaults.length);
  assert.match(baseHtml, /<button\b[^>]*disabled=""[^>]*>.*?Reset to role defaults<\/button>/s);

  const customizedHtml = renderToStaticMarkup(createElement(PermissionMatrix, {
    permissions: [...defaults, "inventory.manage"],
    available,
    defaults,
    licensedRole: false,
    onChange() {},
    onReset() {},
  }));
  const customizedBoxes = checkboxMatches(customizedHtml);
  assert.equal(customizedBoxes.filter(box => /\bdisabled=""/.test(box)).length, defaults.length);
  assert.equal(customizedBoxes.filter(box => /\bchecked=""/.test(box)).length, defaults.length + 1);
  assert.match(customizedHtml, />Added</);
  assert.doesNotMatch(customizedHtml, /<button\b[^>]*disabled=""[^>]*>.*?Reset to role defaults<\/button>/s);
  assert.match(customizedHtml, /Reset to role defaults/);
});
