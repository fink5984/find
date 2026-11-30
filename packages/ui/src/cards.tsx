import type { ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { type LinkAs } from "./primitives";

/* ------------------------------------------------------------------ */
/* Badge / status                                                      */
/* ------------------------------------------------------------------ */

export type BadgeTone = "live" | "positive" | "negative" | "neutral" | "brand";

/**
 * Status badge. Always carries visible text and a tone-specific mark shape
 * (filled dot, outlined dot, bar), so status is never conveyed by colour alone.
 */
export function Badge({ tone = "neutral", children, className }: { tone?: BadgeTone; children: ReactNode; className?: string }) {
  return (
    <span className={cx("f-badge", `f-badge--${tone}`, className)}>
      <span className="f-badge__mark" aria-hidden="true" />
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Image frame                                                         */
/* ------------------------------------------------------------------ */

export interface ImageInfo {
  url: string;
  width: number;
  height: number;
  alt: string;
}

export interface ArtProps {
  image: ImageInfo | null;
  /** Text shown when there is no image. */
  emptyLabel: string;
  className?: string;
  priority?: boolean;
  /** Override alt (e.g. "" when the image is decorative next to a text link). */
  alt?: string;
  sizes?: string;
}

export function Art({ image, emptyLabel, className, priority, alt, sizes }: ArtProps) {
  return (
    <div className={cx("f-art", !image && "f-art--empty", className)}>
      {image ? (
        <img
          src={image.url}
          width={image.width}
          height={image.height}
          alt={alt ?? image.alt}
          loading={priority ? "eager" : "lazy"}
          decoding="async"
          fetchPriority={priority ? "high" : undefined}
          sizes={sizes}
        />
      ) : (
        <span>{emptyLabel}</span>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Lot card                                                            */
/* ------------------------------------------------------------------ */

export interface LotCardProps {
  href: string;
  title: string;
  image: ImageInfo | null;
  /** e.g. "Art & Design · Lot 24A" */
  kicker: ReactNode;
  /** Right side of the kicker line, e.g. auction date. */
  kickerEnd?: ReactNode;
  badge?: ReactNode;
  priceLabel: ReactNode;
  price: ReactNode;
  priceNote?: ReactNode;
  emptyImageLabel: string;
  linkAs?: LinkAs;
  headingLevel?: "h2" | "h3";
}

/** Whole card is clickable through the title link (single tab stop, no nested interactives). */
export function LotCard({
  href,
  title,
  image,
  kicker,
  kickerEnd,
  badge,
  priceLabel,
  price,
  priceNote,
  emptyImageLabel,
  linkAs: LinkEl = "a",
  headingLevel: H = "h3",
}: LotCardProps) {
  return (
    <article className="f-lotcard">
      <div className="f-lotcard__media">
        <Art image={image} emptyLabel={emptyImageLabel} alt="" sizes="(max-width: 600px) 50vw, 33vw" />
      </div>
      {badge ? <div className="f-lotcard__badge">{badge}</div> : null}
      <div className="f-lotcard__meta">
        <div className="f-lotcard__kicker">
          <span>{kicker}</span>
          {kickerEnd ? <span>{kickerEnd}</span> : null}
        </div>
        <H className="f-lotcard__title">
          <LinkEl href={href}>{title}</LinkEl>
        </H>
        <div className="f-price-line">
          <div>
            <small className="f-price__label">{priceLabel}</small>
            <strong className="f-price__amount">{price}</strong>
            {priceNote ? <small className="f-price__note">{priceNote}</small> : null}
          </div>
        </div>
      </div>
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Auction card / row                                                  */
/* ------------------------------------------------------------------ */

export interface AuctionCardProps {
  href: string;
  title: string;
  houseName: string;
  image: ImageInfo | null;
  /** Logo of the house, shown next to its name. */
  houseLogo?: ImageInfo | null;
  when: ReactNode;
  meta: ReactNode[];
  badge?: ReactNode;
  emptyImageLabel: string;
  linkAs?: LinkAs;
  headingLevel?: "h2" | "h3";
}

/** Large card for index pages. */
export function AuctionCard({ href, title, houseName, houseLogo, image, when, meta, badge, emptyImageLabel, linkAs: LinkEl = "a", headingLevel: H = "h3" }: AuctionCardProps) {
  return (
    <article className="f-auctioncard">
      <Art image={image} emptyLabel={emptyImageLabel} alt="" sizes="(max-width: 600px) 100vw, 33vw" />
      <div className="f-auctioncard__body">
        <div className="f-auctioncard__top">
          <span className="f-housemark">
            {houseLogo ? <img src={houseLogo.url} width={houseLogo.width} height={houseLogo.height} alt="" loading="lazy" decoding="async" /> : null}
            <span>{houseName}</span>
          </span>
          {badge}
        </div>
        <H className="f-auctioncard__title">
          <LinkEl href={href}>{title}</LinkEl>
        </H>
        <div className="f-auctioncard__meta">
          <span>{when}</span>
          {meta.map((m, i) => (
            <span key={i}>{m}</span>
          ))}
        </div>
      </div>
    </article>
  );
}

/** Compact row (reference "auctionrow") for the home page. */
export function AuctionRow({ href, title, houseName, image, when, meta, emptyImageLabel, linkAs: LinkEl = "a", headingLevel: H = "h3" }: AuctionCardProps) {
  return (
    <article className="f-auctionrow">
      <Art image={image} emptyLabel={emptyImageLabel} alt="" />
      <div className="f-auctionrow__body">
        <div className="f-auctionrow__house">{houseName}</div>
        <H className="f-auctionrow__title">
          <LinkEl href={href}>{title}</LinkEl>
        </H>
        <div className="f-auctionrow__meta">
          {when}
          {meta.map((m, i) => (
            <span key={i}> · {m}</span>
          ))}
        </div>
      </div>
      <span className="f-auctionrow__arrow" aria-hidden="true">
        <Icon name="arrow" />
      </span>
    </article>
  );
}
