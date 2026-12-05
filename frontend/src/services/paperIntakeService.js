import { apiRequest, apiUpload, unwrapData } from "./apiClient";

export async function listPaperIntakes(params = {}, options = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const query = search.toString();
  const payload = await apiRequest(`/paper-intakes${query ? `?${query}` : ""}`, options);
  return unwrapData(payload);
}

export async function getPaperIntakeSummary({ from, to } = {}, options = {}) {
  const search = new URLSearchParams();
  if (from) search.set("from", from);
  if (to) search.set("to", to);
  const query = search.toString();
  const payload = await apiRequest(`/paper-intakes/summary${query ? `?${query}` : ""}`, options);
  return unwrapData(payload);
}

export async function getPaperIntake(id, options = {}) {
  const payload = await apiRequest(`/paper-intakes/${encodeURIComponent(id)}`, options);
  return unwrapData(payload);
}

export async function createPaperIntake(body, options = {}) {
  const payload = await apiRequest("/paper-intakes", {
    method: "POST",
    body,
    ...options,
  });
  return unwrapData(payload);
}

export async function uploadPaperIntakePage(
  intakeId,
  { photo, thumb, label, rotation = 0, width, height },
  { onProgress, signal } = {},
) {
  const formData = new FormData();
  formData.append("photo", photo);
  if (thumb) formData.append("thumb", thumb);
  if (label) formData.append("label", label);
  formData.append("rotation", String(rotation || 0));
  if (width) formData.append("width", String(width));
  if (height) formData.append("height", String(height));

  const payload = await apiUpload(
    `/paper-intakes/${encodeURIComponent(intakeId)}/pages`,
    formData,
    { onProgress, signal },
  );
  return unwrapData(payload);
}

export async function updatePaperIntakePages(intakeId, pages, options = {}) {
  const payload = await apiRequest(`/paper-intakes/${encodeURIComponent(intakeId)}/pages`, {
    method: "PATCH",
    body: { pages },
    ...options,
  });
  return unwrapData(payload);
}

export async function removePaperIntakePage(intakeId, pageId, options = {}) {
  const payload = await apiRequest(
    `/paper-intakes/${encodeURIComponent(intakeId)}/pages/${encodeURIComponent(pageId)}`,
    { method: "DELETE", ...options },
  );
  return unwrapData(payload);
}

/**
 * Streams a private paper intake page through the authorized backend endpoint
 * and returns a browser Object URL (caller must revoke via URL.revokeObjectURL).
 */
export async function fetchPaperPageBlobUrl(intakeId, pageId, { variant = "full", signal } = {}) {
  const query = variant === "thumb" ? "?variant=thumb" : "";
  const blob = await apiRequest(
    `/paper-intakes/${encodeURIComponent(intakeId)}/pages/${encodeURIComponent(pageId)}${query}`,
    { responseType: "blob", signal },
  );
  return URL.createObjectURL(blob);
}

export async function startEncodingPaperIntake(intakeId, options = {}) {
  const payload = await apiRequest(`/paper-intakes/${encodeURIComponent(intakeId)}/start-encoding`, {
    method: "POST",
    body: options,
  });
  return unwrapData(payload);
}

export async function flagPaperIntakeRecapture(intakeId, reason) {
  const payload = await apiRequest(`/paper-intakes/${encodeURIComponent(intakeId)}/flag-recapture`, {
    method: "POST",
    body: { reason },
  });
  return unwrapData(payload);
}

export async function resolvePaperIntakeRecapture(intakeId) {
  const payload = await apiRequest(`/paper-intakes/${encodeURIComponent(intakeId)}/resolve-recapture`, {
    method: "POST",
  });
  return unwrapData(payload);
}

export async function voidPaperIntake(intakeId, reason) {
  const payload = await apiRequest(`/paper-intakes/${encodeURIComponent(intakeId)}/void`, {
    method: "POST",
    body: { reason },
  });
  return unwrapData(payload);
}
