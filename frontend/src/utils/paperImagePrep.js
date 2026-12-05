// Client-side photo preparation and pure helpers for Paper Consultation Intakes.
// Re-encoding through canvas fixes EXIF orientation, shrinks files for barangay
// mobile connections (~300–600 KB), and strips EXIF/GPS metadata before upload.

export const MAX_PAPER_PAGES = 8;
export const MAX_RAW_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB raw camera file before compression
export const MAX_PREPARED_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB backend limit
export const FULL_MAX_EDGE_PX = 2000;
export const THUMB_MAX_EDGE_PX = 400;
export const FULL_JPEG_QUALITY = 0.85;
export const THUMB_JPEG_QUALITY = 0.75;
export const OVERDUE_AMBER_DAYS = 3;
export const OVERDUE_RED_DAYS = 7;

export const PAGE_LABEL_OPTIONS = [
  "ITR Front",
  "ITR Back",
  "Prenatal",
  "EPI",
  "Lab / Other",
];

export const ALLOWED_INPUT_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

export function todayLocalDateString(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatFileSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function normalizeRotation(degrees) {
  const value = ((Number(degrees) || 0) % 360 + 360) % 360;
  if ([0, 90, 180, 270].includes(value)) return value;
  return 0;
}

export function rotateClockwise(degrees) {
  return normalizeRotation((Number(degrees) || 0) + 90);
}

export function overdueBadgeMeta(daysPending, { amberDays = OVERDUE_AMBER_DAYS, redDays = OVERDUE_RED_DAYS } = {}) {
  const days = Math.max(0, Math.floor(Number(daysPending) || 0));
  if (days >= redDays) {
    return {
      level: "red",
      label: `${days}d pending`,
      className: "border-alert-200 bg-alert-50 text-alert-700",
    };
  }
  if (days >= amberDays) {
    return {
      level: "amber",
      label: `${days}d pending`,
      className: "border-amber-200 bg-amber-50 text-amber-800",
    };
  }
  return {
    level: "normal",
    label: days === 0 ? "Today" : `${days}d ago`,
    className: "border-neutral-200 bg-neutral-50 text-neutral-600",
  };
}

export function paperIntakeStatusMeta(intake = {}) {
  if (intake.status === "encoded") {
    return { label: "Encoded", className: "border-emerald-200 bg-emerald-50 text-emerald-700" };
  }
  if (intake.status === "voided") {
    return { label: "Voided", className: "border-neutral-200 bg-neutral-100 text-neutral-600" };
  }
  if (intake.status === "needs_recapture") {
    return { label: "Needs Re-capture", className: "border-alert-200 bg-alert-50 text-alert-700" };
  }
  if (intake.status === "encoding") {
    if (intake.awaiting_review || intake.draft?.review_state === "review") {
      return {
        label: intake.facility_type === "rhu" ? "Ready for Doctor" : "For Review",
        className: "border-indigo-200 bg-indigo-50 text-indigo-700",
      };
    }
    return { label: "Encoding", className: "border-brand-200 bg-brand-50 text-brand-700" };
  }
  return { label: "Pending", className: "border-amber-200 bg-amber-50 text-amber-800" };
}

export function canAccessPaperWorklist(user = {}) {
  if (!user || !["bhc", "rhu"].includes(user.role)) return false;
  const permissions = user.permissions || [];
  return permissions.includes("consultations.encode") || permissions.includes("consultations.finalize");
}

export function canCapturePaperForm(user = {}) {
  if (!user || !["bhc", "rhu"].includes(user.role)) return false;
  const permissions = user.permissions || [];
  if (user.role === "rhu") {
    return permissions.includes("consultations.encode") || permissions.includes("consultations.finalize");
  }
  return permissions.includes("consultations.encode");
}

export function computeScaledDimensions(width, height, maxEdge) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const longest = Math.max(w, h);
  if (longest <= maxEdge) return { width: w, height: h };
  const ratio = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(w * ratio)),
    height: Math.max(1, Math.round(h * ratio)),
  };
}

function safeJpegName(originalName = "paper-page.jpg", suffix = "") {
  const stem = String(originalName || "paper-page")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "paper-page";
  return `${stem}${suffix}.jpg`;
}

async function decodeImageSource(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close?.(),
      };
    } catch {
      // Fall back to HTMLImageElement decoding below.
    }
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This image could not be decoded. Try taking a JPEG or PNG photo."));
    };
    img.src = url;
  });
}

function renderToJpegBlob(source, width, height, quality) {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      reject(new Error("Canvas rendering is unavailable in this browser."));
      return;
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, width, height);
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Failed to encode compressed photo."));
          return;
        }
        resolve(blob);
      },
      "image/jpeg",
      quality,
    );
  });
}

/**
 * Validates, resizes (~2000px long edge for handwriting legibility), strips
 * EXIF/GPS via canvas re-encode, and builds a 400px thumbnail File.
 */
export async function preparePaperPhoto(file) {
  if (!file) throw new Error("No photo selected.");
  const mime = String(file.type || "").toLowerCase();
  if (mime && !mime.startsWith("image/")) {
    throw new Error("Please select an image photo (JPEG, PNG, or WebP).");
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error("Photo is too large (max 20 MB before compression).");
  }

  const decoded = await decodeImageSource(file);
  try {
    const fullDims = computeScaledDimensions(decoded.width, decoded.height, FULL_MAX_EDGE_PX);
    const thumbDims = computeScaledDimensions(decoded.width, decoded.height, THUMB_MAX_EDGE_PX);

    const [fullBlob, thumbBlob] = await Promise.all([
      renderToJpegBlob(decoded.source, fullDims.width, fullDims.height, FULL_JPEG_QUALITY),
      renderToJpegBlob(decoded.source, thumbDims.width, thumbDims.height, THUMB_JPEG_QUALITY),
    ]);

    if (fullBlob.size > MAX_PREPARED_FILE_BYTES) {
      throw new Error("Compressed photo still exceeds the 10 MB upload limit.");
    }

    const photoFile = new File([fullBlob], safeJpegName(file.name), {
      type: "image/jpeg",
      lastModified: Date.now(),
    });
    const thumbFile = new File([thumbBlob], safeJpegName(file.name, "-thumb"), {
      type: "image/jpeg",
      lastModified: Date.now(),
    });

    return {
      photoFile,
      thumbFile,
      width: fullDims.width,
      height: fullDims.height,
      size: photoFile.size,
      originalName: file.name || photoFile.name,
      previewUrl: URL.createObjectURL(thumbBlob),
      fullPreviewUrl: URL.createObjectURL(fullBlob),
    };
  } finally {
    decoded.cleanup();
  }
}
