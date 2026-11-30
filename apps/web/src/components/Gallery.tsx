"use client";

import { useState } from "react";
import { Art, Dialog, Icon, type ImageInfo } from "@find/ui";

interface GalleryProps {
  images: ImageInfo[];
  title: string;
  labels: { enlarge: string; close: string; noImage: string; imageOf: string[] };
}

/** Lot image gallery: main image, thumbnails, and an accessible enlarge dialog. */
export function Gallery({ images, title, labels }: GalleryProps) {
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const current = images[index] ?? null;

  return (
    <section className="f-gallery" aria-label={title}>
      <div className="f-gallery__main">
        <Art image={current} emptyLabel={labels.noImage} priority sizes="(max-width: 600px) 100vw, 60vw" />
        {current ? (
          <button type="button" className="f-iconbtn f-gallery__zoom" onClick={() => setOpen(true)} aria-label={labels.enlarge} title={labels.enlarge}>
            <Icon name="expand" />
          </button>
        ) : null}
      </div>
      {images.length > 1 ? (
        <ul className="f-thumbs">
          {images.map((image, i) => (
            <li key={image.url}>
              <button
                type="button"
                className="f-thumb"
                onClick={() => setIndex(i)}
                aria-current={i === index ? "true" : undefined}
                aria-label={labels.imageOf[i]}
              >
                <Art image={image} emptyLabel="" alt="" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {current ? (
        <Dialog open={open} onClose={() => setOpen(false)} title={title} closeLabel={labels.close}>
          {/* eslint-disable-next-line @next/next/no-img-element -- local SVG placeholders, pre-sized */}
          <img src={current.url} width={current.width} height={current.height} alt={current.alt} style={{ inlineSize: "100%", blockSize: "auto", borderRadius: "var(--f-radius)" }} />
        </Dialog>
      ) : null}
    </section>
  );
}
