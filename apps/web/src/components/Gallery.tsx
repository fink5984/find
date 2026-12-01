"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Art, Icon, type ImageInfo } from "@find/ui";

interface GalleryImage extends ImageInfo {
  thumbnailUrl?: string | null;
}

interface GalleryProps {
  images: GalleryImage[];
  title: string;
  labels: { enlarge: string; close: string; noImage: string; imageOf: string[]; prev: string; next: string; zoomIn: string; zoomOut: string };
}

/**
 * Lot gallery (Phase 04.6): main image (whole, never cropped), thumbnails (small derivatives),
 * swipe on touch, arrow keys, and a full-screen viewer with zoom. Images keep their aspect ratio;
 * thumbnails load lazily and the original files are never sent to the browser.
 */
export function Gallery({ images, title, labels }: GalleryProps) {
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const n = images.length;
  const current = images[index] ?? null;
  const go = useCallback((delta: number) => {
    if (n < 2) return;
    setZoomed(false);
    setIndex((i) => (i + delta + n) % n);
  }, [n]);
  const rtl = typeof document !== "undefined" && document.documentElement.dir === "rtl";

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      // Visual direction: the "next" arrow points left in RTL.
      if (e.key === "ArrowRight") go(rtl ? -1 : 1);
      if (e.key === "ArrowLeft") go(rtl ? 1 : -1);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [open, go, rtl]);

  const onTouchStart = (e: React.TouchEvent) => {
    const p = e.touches[0];
    touch.current = p ? { x: p.clientX, y: p.clientY } : null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touch.current;
    const p = e.changedTouches[0];
    touch.current = null;
    if (!start || !p || zoomed) return;
    const dx = p.clientX - start.x;
    if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(p.clientY - start.y)) return;
    // Swiping towards the reading direction shows the next image.
    go(dx < 0 !== rtl ? 1 : -1);
  };

  // One stable frame for every image of the lot (no layout jump while browsing): the widest
  // photograph's ratio, clamped so tall documents and long panoramas both stay large and whole.
  const frame = Math.min(1.8, Math.max(0.75, ...images.map((im) => (im.width && im.height ? im.width / im.height : 4 / 3))));
  return (
    <section className="f-gallery" aria-label={title} aria-roledescription="carousel" style={{ "--f-gal-ratio": frame.toFixed(3) } as React.CSSProperties}>
      <div className="f-gallery__main" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <Art image={current} emptyLabel={labels.noImage} priority sizes="(max-width: 900px) 100vw, 58vw" />
        {current ? (
          <button type="button" className="f-iconbtn f-gallery__zoom" onClick={() => setOpen(true)} aria-label={labels.enlarge} title={labels.enlarge} data-testid="open-viewer">
            <Icon name="expand" />
          </button>
        ) : null}
        {n > 1 ? (
          <>
            <button type="button" className="f-iconbtn f-gallery__step f-gallery__step--prev" onClick={() => go(-1)} aria-label={labels.prev}>
              <Icon name="chevron" back />
            </button>
            <button type="button" className="f-iconbtn f-gallery__step f-gallery__step--next" onClick={() => go(1)} aria-label={labels.next}>
              <Icon name="chevron" />
            </button>
            <span className="f-gallery__counter" aria-live="polite">
              <span className="f-visually-hidden">{labels.imageOf[index]}</span>
              <bdi aria-hidden="true">
                {index + 1} / {n}
              </bdi>
            </span>
          </>
        ) : null}
      </div>
      {n > 1 ? (
        <ul className="f-thumbs">
          {images.map((image, i) => (
            <li key={image.url}>
              <button type="button" className="f-thumb" onClick={() => setIndex(i)} aria-current={i === index ? "true" : undefined} aria-label={labels.imageOf[i]}>
                <Art image={{ ...image, url: image.thumbnailUrl ?? image.url, thumbnailUrl: null }} emptyLabel="" alt="" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {open && current
        ? createPortal(
            <div className="f-viewer" role="dialog" aria-modal="true" aria-label={title} data-testid="image-viewer">
              <div className="f-viewer__bar">
                <span aria-live="polite">{labels.imageOf[index]}</span>
                <span style={{ display: "flex", gap: 8 }}>
                  <button type="button" onClick={() => setZoomed((z) => !z)} aria-pressed={zoomed} aria-label={zoomed ? labels.zoomOut : labels.zoomIn}>
                    <Icon name={zoomed ? "minus" : "plus"} />
                  </button>
                  <button type="button" onClick={() => setOpen(false)} aria-label={labels.close} autoFocus>
                    <Icon name="close" />
                  </button>
                </span>
              </div>
              <div className="f-viewer__stage" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
                {/* eslint-disable-next-line @next/next/no-img-element -- display derivative, pre-sized */}
                <img src={current.url} width={current.width} height={current.height} alt={current.alt} data-zoomed={zoomed} onClick={() => setZoomed((z) => !z)} />
                {n > 1 ? (
                  <>
                    <button type="button" className="f-viewer__nav f-viewer__nav--prev" onClick={() => go(-1)} aria-label={labels.prev}>
                      <Icon name="chevron" back />
                    </button>
                    <button type="button" className="f-viewer__nav f-viewer__nav--next" onClick={() => go(1)} aria-label={labels.next}>
                      <Icon name="chevron" />
                    </button>
                  </>
                ) : null}
              </div>
              {n > 1 ? (
                <div className="f-viewer__thumbs">
                  {images.map((image, i) => (
                    <button key={image.url} type="button" aria-current={i === index ? "true" : undefined} aria-label={labels.imageOf[i]} onClick={() => setIndex(i)}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- thumbnail derivative */}
                      <img src={image.thumbnailUrl ?? image.url} alt="" loading="lazy" />
                    </button>
                  ))}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}
