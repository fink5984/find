"use client";

import { useState } from "react";

/** Desktop / mobile (390px) frames around the private preview page. */
export function PreviewFrame({ src, banner, labels }: { src: string; banner: string; labels: { desktop: string; mobile: string } }) {
  const [mode, setMode] = useState<"desktop" | "mobile">("desktop");
  return (
    <div>
      <div className="f-preview-banner" role="note">
        <span>{banner}</span>
        <div className="f-segmented" role="group">
          <button type="button" aria-pressed={mode === "desktop"} onClick={() => setMode("desktop")}>
            {labels.desktop}
          </button>
          <button type="button" aria-pressed={mode === "mobile"} onClick={() => setMode("mobile")} data-testid="preview-mobile">
            {labels.mobile}
          </button>
        </div>
      </div>
      <iframe title={banner} src={src} className={mode === "mobile" ? "f-preview-frame f-preview-frame--mobile" : "f-preview-frame"} data-testid="preview-frame" />
    </div>
  );
}
