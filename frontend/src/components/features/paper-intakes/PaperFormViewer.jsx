import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronRight,
  Contrast,
  Flag,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import { fetchPaperPageBlobUrl } from "../../../services/paperIntakeService";
import { normalizeRotation } from "../../../utils/paperImagePrep";

/**
 * Interactive handwritten paper consultation viewer:
 * - Authorized private blob loading with in-memory page cache
 * - Pointer drag-to-pan, mouse-wheel & button zoom (50%–350%), double-click zoom
 * - 90° rotation + high-contrast filter for faint pen/pencil handwriting
 * - Page tabs, fullscreen modal mode, and optional "Flag Unreadable" action
 */
export default function PaperFormViewer({
  intake,
  initialPageIndex = 0,
  onFlagRecapture = null,
  className = "",
  compact = false,
}) {
  const pages = intake?.pages || [];
  const [pageIndex, setPageIndex] = useState(initialPageIndex);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [extraRotation, setExtraRotation] = useState(0);
  const [highContrast, setHighContrast] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const [imageUrl, setImageUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [dragging, setDragging] = useState(false);

  const cacheRef = useRef(new Map());
  const dragOriginRef = useRef(null);

  const safeIndex = Math.min(Math.max(0, pageIndex), Math.max(0, pages.length - 1));
  const activePage = pages[safeIndex] || null;
  const totalRotation = normalizeRotation((Number(activePage?.rotation) || 0) + extraRotation);

  // Clean up cached blob URLs when intake changes or component unmounts.
  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      for (const url of cache.values()) {
        URL.revokeObjectURL(url);
      }
      cache.clear();
    };
  }, [intake?.id]);

  // Reset pan/zoom/extra rotation when switching pages.
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setExtraRotation(0);
  }, [activePage?.id]);

  useEffect(() => {
    if (!intake?.id || !activePage?.id) {
      setImageUrl("");
      return undefined;
    }

    const cacheKey = `${intake.id}:${activePage.id}`;
    if (cacheRef.current.has(cacheKey)) {
      setImageUrl(cacheRef.current.get(cacheKey));
      setLoading(false);
      setLoadError("");
      return undefined;
    }

    const controller = new AbortController();
    setLoading(true);
    setLoadError("");

    fetchPaperPageBlobUrl(intake.id, activePage.id, { variant: "full", signal: controller.signal })
      .then((url) => {
        if (controller.signal.aborted) {
          URL.revokeObjectURL(url);
          return;
        }
        cacheRef.current.set(cacheKey, url);
        setImageUrl(url);
        setLoading(false);
      })
      .catch((error) => {
        if (error?.name === "AbortError" || controller.signal.aborted) return;
        setLoadError(error?.message || "Unable to load this paper page.");
        setLoading(false);
      });

    return () => controller.abort();
  }, [intake?.id, activePage?.id]);

  function adjustZoom(delta) {
    setZoom((current) => {
      const next = Math.min(3.5, Math.max(0.5, Number((current + delta).toFixed(2))));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }

  function resetView() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setExtraRotation(0);
  }

  function handlePointerDown(event) {
    if (zoom <= 1) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
    dragOriginRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  }

  function handlePointerMove(event) {
    if (!dragging || !dragOriginRef.current) return;
    const dx = event.clientX - dragOriginRef.current.startX;
    const dy = event.clientY - dragOriginRef.current.startY;
    setPan({
      x: dragOriginRef.current.origX + dx,
      y: dragOriginRef.current.origY + dy,
    });
  }

  function handlePointerUp() {
    setDragging(false);
    dragOriginRef.current = null;
  }

  function handleWheel(event) {
    if (event.ctrlKey || Math.abs(event.deltaY) > 0) {
      event.preventDefault();
      adjustZoom(event.deltaY < 0 ? 0.2 : -0.2);
    }
  }

  function renderViewerBody(isModal = false) {
    return (
      <div className={`flex min-h-0 flex-1 flex-col bg-neutral-950 text-white ${isModal ? "h-full" : ""}`}>
        {/* Page tabs */}
        {pages.length > 0 ? (
          <div className="flex items-center justify-between gap-2 border-b border-neutral-800 bg-neutral-900 px-3 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
              {pages.map((page, index) => {
                const selected = index === safeIndex;
                return (
                  <button
                    key={page.id}
                    type="button"
                    onClick={() => setPageIndex(index)}
                    className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      selected
                        ? "bg-brand-600 text-white"
                        : "bg-neutral-800 text-neutral-300 hover:bg-neutral-700"
                    }`}
                  >
                    {page.label ? `${index + 1}. ${page.label}` : `Page ${index + 1}`}
                  </button>
                );
              })}
            </div>
            {pages.length > 1 ? (
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={safeIndex === 0}
                  onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
                  className="rounded p-1 text-neutral-300 hover:bg-neutral-800 disabled:opacity-30"
                  aria-label="Previous page"
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="text-[11px] text-neutral-400">
                  {safeIndex + 1}/{pages.length}
                </span>
                <button
                  type="button"
                  disabled={safeIndex >= pages.length - 1}
                  onClick={() => setPageIndex((i) => Math.min(pages.length - 1, i + 1))}
                  className="rounded p-1 text-neutral-300 hover:bg-neutral-800 disabled:opacity-30"
                  aria-label="Next page"
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Interactive canvas */}
        <div
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onDoubleClick={() => {
            if (zoom > 1) {
              resetView();
            } else {
              setZoom(2);
            }
          }}
          className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden select-none ${
            zoom > 1 ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-zoom-in"
          }`}
          style={{ touchAction: zoom > 1 ? "none" : "auto" }}
        >
          {loading ? (
            <div className="flex flex-col items-center gap-2 text-xs text-neutral-400">
              <Loader2 size={22} className="animate-spin" aria-hidden="true" />
              <span>Loading handwritten form…</span>
            </div>
          ) : loadError ? (
            <div className="max-w-xs rounded-lg border border-alert-500/40 bg-alert-950/50 p-4 text-center text-xs text-alert-200">
              <p className="font-semibold">Unable to load page</p>
              <p className="mt-1 opacity-90">{loadError}</p>
            </div>
          ) : imageUrl ? (
            <img
              src={imageUrl}
              alt={activePage?.label || `Paper consultation page ${safeIndex + 1}`}
              draggable={false}
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${totalRotation}deg)`,
                filter: highContrast ? "contrast(1.38) brightness(1.06)" : undefined,
                transition: dragging ? "none" : "transform 120ms ease-out",
              }}
              className="max-h-full max-w-full object-contain"
            />
          ) : (
            <p className="text-xs text-neutral-400">No paper pages attached.</p>
          )}
        </div>

        {/* Controls toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-800 bg-neutral-900 px-3 py-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => adjustZoom(-0.25)}
              title="Zoom out"
              aria-label="Zoom out"
              className="rounded-md p-1.5 text-neutral-200 hover:bg-neutral-800"
            >
              <ZoomOut size={15} />
            </button>
            <span className="min-w-[44px] text-center text-[11px] font-semibold text-neutral-300">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => adjustZoom(0.25)}
              title="Zoom in"
              aria-label="Zoom in"
              className="rounded-md p-1.5 text-neutral-200 hover:bg-neutral-800"
            >
              <ZoomIn size={15} />
            </button>
            <button
              type="button"
              onClick={() => setExtraRotation((r) => normalizeRotation(r + 90))}
              title="Rotate 90°"
              aria-label="Rotate 90 degrees"
              className="rounded-md p-1.5 text-neutral-200 hover:bg-neutral-800"
            >
              <RotateCw size={15} />
            </button>
            <button
              type="button"
              onClick={() => setHighContrast((v) => !v)}
              title="Toggle high contrast for faint handwriting"
              aria-pressed={highContrast}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                highContrast
                  ? "bg-amber-500 text-neutral-950"
                  : "text-neutral-200 hover:bg-neutral-800"
              }`}
            >
              <Contrast size={13} />
              {!compact ? "Contrast" : null}
            </button>
            <button
              type="button"
              onClick={resetView}
              title="Reset zoom and rotation"
              aria-label="Reset view"
              className="rounded-md p-1.5 text-neutral-300 hover:bg-neutral-800"
            >
              <RotateCcw size={14} />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {onFlagRecapture ? (
              <button
                type="button"
                onClick={onFlagRecapture}
                title="Flag blurry or unreadable handwriting"
                className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20"
              >
                <Flag size={12} />
                Unreadable?
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setFullscreen((v) => !v)}
              title={fullscreen ? "Exit fullscreen" : "Fullscreen viewer"}
              aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen viewer"}
              className="rounded-md p-1.5 text-neutral-200 hover:bg-neutral-800"
            >
              {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className={`flex min-h-0 flex-col overflow-hidden ${className}`}>
        {renderViewerBody(false)}
      </div>

      {fullscreen
        ? createPortal(
            <div
              className="fixed inset-0 z-[10060] flex flex-col bg-black/95"
              role="dialog"
              aria-modal="true"
              aria-label="Paper form fullscreen viewer"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-neutral-800 bg-neutral-900 px-4 py-2.5 text-xs text-white">
                <span className="font-semibold">
                  Paper Consultation · {intake?.patient?.full_name || "Patient"} ({pages.length} page{pages.length === 1 ? "" : "s"})
                </span>
                <button
                  type="button"
                  onClick={() => setFullscreen(false)}
                  className="rounded-md bg-neutral-800 px-3 py-1 text-xs font-semibold text-white hover:bg-neutral-700"
                >
                  Close Fullscreen
                </button>
              </div>
              {renderViewerBody(true)}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
