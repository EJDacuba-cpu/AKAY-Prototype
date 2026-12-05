import { useEffect, useState } from "react";
import { FileImage } from "lucide-react";

import { fetchPaperPageBlobUrl } from "../../../services/paperIntakeService";

/**
 * Loads an authorized private paper photo thumbnail via blob URL and revokes
 * it cleanly on unmount so credentials never touch public URLs or leaks.
 */
export default function PaperPageThumb({
  intakeId,
  page,
  variant = "thumb",
  className = "h-16 w-14",
  alt = "Paper consultation page",
}) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);

  const pageId = page?.id;
  const rotation = Number(page?.rotation) || 0;

  useEffect(() => {
    if (!intakeId || !pageId) return undefined;
    const controller = new AbortController();
    let objectUrl = "";
    setFailed(false);

    fetchPaperPageBlobUrl(intakeId, pageId, { variant, signal: controller.signal })
      .then((createdUrl) => {
        if (controller.signal.aborted) {
          URL.revokeObjectURL(createdUrl);
          return;
        }
        objectUrl = createdUrl;
        setUrl(createdUrl);
      })
      .catch((error) => {
        if (error?.name === "AbortError" || controller.signal.aborted) return;
        setFailed(true);
      });

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [intakeId, pageId, variant]);

  if (failed || !pageId) {
    return (
      <div
        className={`flex items-center justify-center rounded-lg border border-neutral-200 bg-neutral-100 text-neutral-400 ${className}`}
      >
        <FileImage size={18} aria-hidden="true" />
      </div>
    );
  }

  if (!url) {
    return (
      <div
        className={`animate-pulse rounded-lg border border-neutral-200 bg-neutral-100 ${className}`}
      />
    );
  }

  return (
    <div
      className={`overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100 ${className}`}
    >
      <img
        src={url}
        alt={alt}
        style={rotation ? { transform: `rotate(${rotation}deg)` } : undefined}
        className="h-full w-full object-cover"
      />
    </div>
  );
}
