import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  Camera,
  Check,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Upload,
  X,
} from "lucide-react";

function friendlyCameraError(error) {
  const name = error?.name || "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Camera permission was denied. Allow camera access in your browser address bar, or use the file/native camera picker instead.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No camera was found on this device. Connect a webcam or use the upload/file picker instead.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "The camera is currently being used by another app (like Zoom, Teams, or Camera). Close that app and try again.";
  }
  if (name === "SecurityError") {
    return "Live camera capture requires HTTPS or localhost. Use the native camera / file picker instead.";
  }
  return error?.message || "Unable to start the camera on this device.";
}

/**
 * Live webcam / rear-camera viewfinder modal using navigator.mediaDevices.getUserMedia.
 * Supports desktop webcams, USB document cameras, and mobile front/rear cameras,
 * with quick Retake / Use & Done / Use & Snap Next and clean MediaStream teardown.
 */
export default function LiveCameraModal({
  open,
  remainingSlots = 1,
  currentCount = 0,
  maxPages = 8,
  onCaptureFile,
  onFallbackNative,
  onClose,
}) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const previewUrlRef = useRef("");

  const [starting, setStarting] = useState(true);
  const [cameraError, setCameraError] = useState("");
  const [facingMode, setFacingMode] = useState("environment");
  const [devices, setDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [retryNonce, setRetryNonce] = useState(0);
  const [captured, setCaptured] = useState(null); // { file, previewUrl, width, height }
  const [capturing, setCapturing] = useState(false);

  function stopStream() {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }

  function clearCapturedPreview() {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = "";
    }
    setCaptured(null);
  }

  // Close on Escape key (capture phase so parent ModalShell stays open underneath).
  useEffect(() => {
    if (!open) return undefined;
    function onKeyDown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose?.();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  // Start / switch MediaStream while modal is open and not reviewing a captured frame.
  useEffect(() => {
    if (!open) {
      stopStream();
      clearCapturedPreview();
      return undefined;
    }

    if (captured) {
      return undefined;
    }

    let cancelled = false;

    async function startCamera() {
      stopStream();
      setStarting(true);
      setCameraError("");

      if (!navigator?.mediaDevices?.getUserMedia) {
        setStarting(false);
        setCameraError(
          "Live camera capture is unavailable in this browser or non-HTTPS connection. Use the native camera / file picker instead.",
        );
        return;
      }

      const videoConstraints = selectedDeviceId
        ? {
            deviceId: { exact: selectedDeviceId },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          }
        : {
            facingMode: { ideal: facingMode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          };

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        if (cancelled) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }

        // Enumerate cameras after permission is granted so labels/count are accurate.
        if (navigator.mediaDevices.enumerateDevices) {
          const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
          const cams = all.filter((d) => d.kind === "videoinput");
          if (!cancelled) setDevices(cams);
        }

        if (!cancelled) setStarting(false);
      } catch (err) {
        if (cancelled) return;
        // If an exact deviceId failed (e.g., unplugged), retry once with default constraints.
        if (selectedDeviceId) {
          setSelectedDeviceId("");
          return;
        }
        setStarting(false);
        setCameraError(friendlyCameraError(err));
      }
    }

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [open, facingMode, selectedDeviceId, retryNonce, captured]);

  // Ensure preview ObjectURL is revoked on unmount.
  useEffect(() => {
    return () => {
      stopStream();
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = "";
      }
    };
  }, []);

  if (!open) return null;

  function handleSwitchCamera() {
    if (devices.length > 1) {
      const activeTrack = streamRef.current?.getVideoTracks?.()[0];
      const currentId = selectedDeviceId || activeTrack?.getSettings?.()?.deviceId || "";
      const currentIndex = devices.findIndex((d) => d.deviceId === currentId);
      const nextDevice = devices[(currentIndex + 1) % devices.length];
      if (nextDevice?.deviceId) {
        setSelectedDeviceId(nextDevice.deviceId);
        return;
      }
    }
    setSelectedDeviceId("");
    setFacingMode((mode) => (mode === "environment" ? "user" : "environment"));
  }

  function handleSnap() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight || capturing) return;

    setCapturing(true);
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setCapturing(false);
      setCameraError("Unable to capture frame from camera.");
      return;
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      (blob) => {
        setCapturing(false);
        if (!blob) {
          setCameraError("Failed to capture photo. Please try again.");
          return;
        }
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
        const file = new File([blob], `paper-camera-${timestamp}.jpg`, {
          type: "image/jpeg",
          lastModified: Date.now(),
        });
        const url = URL.createObjectURL(blob);
        if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = url;
        stopStream();
        setCaptured({
          file,
          previewUrl: url,
          width: canvas.width,
          height: canvas.height,
        });
      },
      "image/jpeg",
      0.92,
    );
  }

  async function handleAccept({ snapAnother }) {
    if (!captured?.file) return;
    const file = captured.file;
    clearCapturedPreview();
    await onCaptureFile?.(file);
    if (!snapAnother || remainingSlots <= 1) {
      onClose?.();
    }
  }

  const canSwitchCamera = devices.length > 1 || !selectedDeviceId;

  return createPortal(
    <div
      className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/85 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Live camera capture"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-neutral-950 text-white shadow-2xl ring-1 ring-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="flex items-center justify-between gap-2 border-b border-neutral-800 bg-neutral-900 px-4 py-3">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Camera size={16} aria-hidden="true" />
              Camera Capture
              <span className="rounded-full bg-neutral-800 px-2 py-0.5 text-[11px] font-medium text-neutral-300">
                {currentCount}/{maxPages} pages
              </span>
            </h3>
            <p className="mt-0.5 text-[11px] text-neutral-400">
              Hold the paper ITR flat in good lighting so handwritten vitals and notes are sharp.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {onFallbackNative ? (
              <button
                type="button"
                onClick={() => {
                  stopStream();
                  onClose?.();
                  onFallbackNative();
                }}
                className="rounded-lg border border-neutral-700 bg-neutral-800 px-2.5 py-1.5 text-[11px] font-semibold text-neutral-200 hover:bg-neutral-700"
              >
                Native / File
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close camera"
              className="rounded-lg p-1.5 text-neutral-300 hover:bg-neutral-800 hover:text-white"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Viewfinder or captured shot review */}
        <div className="relative flex min-h-[320px] flex-1 items-center justify-center overflow-hidden bg-black sm:min-h-[420px]">
          {captured ? (
            <img
              src={captured.previewUrl}
              alt="Captured paper form preview"
              className="max-h-[65vh] w-auto object-contain"
            />
          ) : cameraError ? (
            <div className="max-w-md space-y-3 p-6 text-center">
              <AlertCircle size={32} className="mx-auto text-amber-400" aria-hidden="true" />
              <p className="text-sm font-semibold text-white">Camera Unavailable</p>
              <p className="text-xs leading-relaxed text-neutral-300">{cameraError}</p>
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setCameraError("");
                    setSelectedDeviceId("");
                    setRetryNonce((n) => n + 1);
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-3 text-xs font-semibold text-white hover:bg-neutral-700"
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  Retry Camera
                </button>
                {onFallbackNative ? (
                  <button
                    type="button"
                    onClick={() => {
                      stopStream();
                      onClose?.();
                      onFallbackNative();
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 text-xs font-semibold text-white hover:bg-brand-700"
                  >
                    <Upload size={13} aria-hidden="true" />
                    Use Device Camera / File Picker
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="max-h-[65vh] w-full object-contain"
              />
              {/* Subtle document framing corners */}
              {!starting ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-6 rounded-lg border border-white/25"
                />
              ) : null}
              {starting ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/70 text-xs text-neutral-300">
                  <Loader2 size={24} className="animate-spin" aria-hidden="true" />
                  <span>Starting camera…</span>
                </div>
              ) : null}
            </>
          )}
        </div>

        {/* Bottom controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-800 bg-neutral-900 px-4 py-3">
          {captured ? (
            <>
              <button
                type="button"
                onClick={clearCapturedPreview}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-3.5 text-xs font-semibold text-white hover:bg-neutral-700"
              >
                <RotateCcw size={14} aria-hidden="true" />
                Retake
              </button>
              <div className="flex flex-wrap items-center gap-2">
                {remainingSlots > 1 ? (
                  <button
                    type="button"
                    onClick={() => handleAccept({ snapAnother: true })}
                    className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-brand-500/50 bg-brand-950/60 px-3.5 text-xs font-semibold text-brand-100 hover:bg-brand-900/70"
                  >
                    <Plus size={14} aria-hidden="true" />
                    Use &amp; Snap Next Page
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => handleAccept({ snapAnother: false })}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-brand-600 px-4 text-xs font-semibold text-white hover:bg-brand-700"
                >
                  <Check size={15} aria-hidden="true" />
                  Use Photo
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2">
                {canSwitchCamera && !cameraError ? (
                  <button
                    type="button"
                    disabled={starting}
                    onClick={handleSwitchCamera}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-3 text-xs font-semibold text-neutral-200 hover:bg-neutral-700 disabled:opacity-40"
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    Switch Camera
                  </button>
                ) : (
                  <span className="text-[11px] text-neutral-400">
                    {devices[0]?.label || ""}
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={starting || Boolean(cameraError) || capturing}
                onClick={handleSnap}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-brand-600 px-6 text-xs font-bold text-white shadow-lg ring-2 ring-white/20 transition-transform hover:bg-brand-500 active:scale-95 disabled:bg-neutral-700 disabled:text-neutral-400"
              >
                <Camera size={16} aria-hidden="true" />
                {capturing ? "Capturing…" : "Capture Photo"}
              </button>

              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-9 items-center rounded-lg px-3 text-xs font-medium text-neutral-400 hover:text-white"
              >
                Cancel
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
