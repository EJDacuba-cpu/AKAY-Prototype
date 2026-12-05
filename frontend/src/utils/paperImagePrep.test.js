import test from "node:test";
import assert from "node:assert/strict";
import {
  canAccessPaperWorklist,
  canCapturePaperForm,
  computeScaledDimensions,
  formatFileSize,
  normalizeRotation,
  overdueBadgeMeta,
  paperIntakeStatusMeta,
  rotateClockwise,
} from "./paperImagePrep.js";

test("computeScaledDimensions preserves aspect ratio and never upscales small photos", () => {
  assert.deepEqual(computeScaledDimensions(4000, 3000, 2000), { width: 2000, height: 1500 });
  assert.deepEqual(computeScaledDimensions(1500, 3000, 2000), { width: 1000, height: 2000 });
  assert.deepEqual(computeScaledDimensions(1200, 900, 2000), { width: 1200, height: 900 });
});

test("rotation helpers stay on 0/90/180/270 steps", () => {
  assert.equal(normalizeRotation(0), 0);
  assert.equal(normalizeRotation(90), 90);
  assert.equal(normalizeRotation(360), 0);
  assert.equal(normalizeRotation(-90), 270);
  assert.equal(normalizeRotation(45), 0);
  assert.equal(rotateClockwise(270), 0);
  assert.equal(rotateClockwise(90), 180);
});

test("overdueBadgeMeta applies 3-day amber and 7-day red thresholds", () => {
  assert.equal(overdueBadgeMeta(0).level, "normal");
  assert.equal(overdueBadgeMeta(2).level, "normal");
  assert.equal(overdueBadgeMeta(3).level, "amber");
  assert.equal(overdueBadgeMeta(6).level, "amber");
  assert.equal(overdueBadgeMeta(7).level, "red");
});

test("paperIntakeStatusMeta distinguishes BHC For Review vs RHU Ready for Doctor", () => {
  assert.equal(paperIntakeStatusMeta({ status: "captured" }).label, "Pending");
  assert.equal(paperIntakeStatusMeta({ status: "needs_recapture" }).label, "Needs Re-capture");
  assert.equal(paperIntakeStatusMeta({ status: "encoding" }).label, "Encoding");
  assert.equal(
    paperIntakeStatusMeta({ status: "encoding", awaiting_review: true, facility_type: "bhc" }).label,
    "For Review",
  );
  assert.equal(
    paperIntakeStatusMeta({ status: "encoding", awaiting_review: true, facility_type: "rhu" }).label,
    "Ready for Doctor",
  );
  assert.equal(paperIntakeStatusMeta({ status: "encoded" }).label, "Encoded");
  assert.equal(paperIntakeStatusMeta({ status: "voided" }).label, "Voided");
});

test("paper worklist and capture helpers follow facility encoding permissions", () => {
  assert.equal(canAccessPaperWorklist({ role: "bhc", permissions: ["consultations.encode"] }), true);
  assert.equal(canAccessPaperWorklist({ role: "bhc", permissions: ["patients.register"] }), false);
  assert.equal(canAccessPaperWorklist({ role: "rhu", permissions: ["consultations.finalize"] }), true);
  assert.equal(canCapturePaperForm({ role: "bhc", permissions: ["consultations.encode"] }), true);
  assert.equal(canCapturePaperForm({ role: "rhu", permissions: ["consultations.finalize"] }), true);
  assert.equal(canCapturePaperForm({ role: "admin", permissions: ["consultations.encode"] }), false);
  assert.equal(formatFileSize(512), "512 B");
  assert.equal(formatFileSize(2048), "2 KB");
});
