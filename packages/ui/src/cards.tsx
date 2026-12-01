import type { CSSProperties, ReactNode } from "react";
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
  /** Small derivative (ג‰₪ 480px on the long side), when the media pipeline produced one. */
  thumbnailUrl?: string | null;
}

/** Thumbnail width for an image whose long side is scaled to 480px (see the media pipeline). */
const THUMB_MAX = 480;

export function imageSrcSet(image: ImageInfo): string | undefined {
  if (!image.thumbnailUrl || !image.width || !image.height) return undefined;
  const long = Math.max(image.width, image.height);
  if (long <= THUMB_MAX) return undefined;
  const thumbW = Math.round((image.width * THUMB_MAX) / long);
  return `${image.thumbnailUrl} ${thumbW}w, ${image.url} ${image.width}w`;
}

/** Width / height, clamped to a sensible frame range (very wide collages and tall documents). */
export function frameRatio(image: Pick<ImageInfo, "width" | "height"> | null, min = 0.8, max = 2): number | null {
  if (!image?.width || !image.height) return null;
  return Math.min(max, Math.max(min, image.width / image.height));
}

export interface ArtProps {
  image: ImageInfo | null;
  /** Text shown when there is no image. */
  emptyLabel: string;
  className?: string;
  priority?: boolean;
  /** Override alt (e.g. "" when the image is decorative next to a text link). */
  alt?: string;
  /** Rendered widths, so the browser picks the thumbnail when it is enough. */
  sizes?: string;
}

export function Art({ image, emptyLabel, className, priority, alt, sizes }: ArtProps) {
  const srcSet = image ? imageSrcSet(image) : undefined;
  return (
    <div className={cx("f-art", !image && "f-art--empty", className)}>
      {image ? (
        <img
          src={image.url}
          srcSet={srcSet}
          sizes={srcSet ? sizes : undefined}
          width={image.width}
          height={image.height}
          alt={alt ?? image.alt}
          loading={priority ? "eager" : "lazy"}
          decoding="async"
          fetchPriority={priority ? "high" : undefined}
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
  /** The lot number, shown once (start of the kicker line), e.g. "Lot 24A". */
  lotLabel: ReactNode;
  /** Rest of the kicker line, e.g. the category. */
  kicker?: ReactNode;
  /** End of the kicker line, e.g. the auction date. */
  kickerEnd?: ReactNode;
  /** Only for in-progress states (live, closing); final results belong to `outcome`. */
  badge?: ReactNode;
  /** Price or sale result (see SaleResult / PriceLine). */
  outcome?: ReactNode;
  /** A control layered above the card link (the favourite toggle). */
  favorite?: ReactNode;
  emptyImageLabel: string;
  linkAs?: LinkAs;
  headingLevel?: "h2" | "h3";
  /** Rendered widths of the image (picks the thumbnail on desktop grids). */
  sizes?: string;
  priority?: boolean;
}

/**
 * Phase 04.7 lot card: image ג†’ lot number ֲ· category ג†’ title ג†’ price/result ג†’ favourite.
 * The whole card is clickable through the title link (single tab stop); the favourite toggle sits
 * above the link layer, so there is no nested interactive element. The image is never cropped:
 * the frame takes the grid's dominant ratio (--f-lot-ratio, set by the grid) on wide screens and
 * the photo's own ratio (--f-img-ratio) in the one-column phone layout. Long titles are clamped
 * visually; the full title stays in the link (and its title attribute).
 */
export function LotCard({
  href,
  title,
  image,
  lotLabel,
  kicker,
  kickerEnd,
  badge,
  outcome,
  favorite,
  emptyImageLabel,
  linkAs: LinkEl = "a",
  headingLevel: H = "h3",
  sizes = "(max-width: 600px) 94vw, (max-width: 1100px) 45vw, 300px",
  priority,
}: LotCardProps) {
  const ratio = frameRatio(image);
  return (
    <article className="f-lotcard" style={ratio ? ({ "--f-img-ratio": ratio.toFixed(3) } as CSSProperties) : undefined}>
      <div className="f-lotcard__media">
        <Art image={image} emptyLabel={emptyImageLabel} alt="" sizes={sizes} priority={priority} />
        {badge ? <div className="f-lotcard__badge">{badge}</div> : null}
      </div>
      {favorite ? <div className="f-lotcard__fav">{favorite}</div> : null}
      <div className="f-lotcard__meta">
        <div className="f-lotcard__kicker">
          <span className="f-lotcard__no">{lotLabel}</span>
          {kicker ? <span className="f-lotcard__cat">{kicker}</span> : null}
          {kickerEnd ? <span className="f-lotcard__end">{kickerEnd}</span> : null}
        </div>
        <H className="f-lotcard__title" dir="auto">
          <LinkEl href={href} title={title}>
            {title}
          </LinkEl>
        </H>
      </div>
      {outcome ? <div className="f-lotcard__price">{outcome}</div> : null}
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Price line and sale result (Phase 04.7)                             */
/* ------------------------------------------------------------------ */

export type PriceVariant = "card" | "list" | "page" | "row";

/**
 * A price that is not a result: "Opening price $900" / "Current bid $1,200 ֲ· 3 bids".
 * `note` is muted context (estimate, bid count).
 */
export function PriceLine({ label, amount, note, variant = "card", kind }: { label: ReactNode; amount: ReactNode; note?: ReactNode; variant?: PriceVariant; kind?: string }) {
  return (
    <div className={cx("f-priceline", `f-priceline--${variant}`)} data-price={kind}>
      <span className="f-priceline__label">{label}</span>
      <span className="f-priceline__amount">{amount}</span>
      {note ? <span className="f-priceline__note">{note}</span> : null}
    </div>
  );
}

export type ResultTone = "sold" | "unsold" | "withdrawn" | "unknown";

/**
 * Sale result as typography, not as a coloured alert box: a short status word ("Sold" in a
 * restrained dark green, every other outcome in neutral grey), the final price in the main text
 * colour, and the price basis ("hammer price", "incl. buyer's premium") as a muted note. An unsold
 * lot is a legitimate commercial outcome, never styled as an error. Variants: card (catalogue
 * grid), list (list view and search rows), row (account tables, history), page (lot page).
 */
export function SaleResult({ tone, label, amount, basis, note, variant = "card" }: { tone: ResultTone; label: ReactNode; amount?: ReactNode; basis?: ReactNode; note?: ReactNode; variant?: PriceVariant }) {
  return (
    <div className={cx("f-result", `f-result--${tone}`, `f-result--${variant}`)} data-result={tone}>
      <span className="f-result__status">{label}</span>
      {amount ? <span className="f-result__amount">{amount}</span> : null}
      {basis ? <span className="f-result__basis">{basis}</span> : null}
      {note ? <span className="f-result__note">{note}</span> : null}
    </div>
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
            <span dir="auto">{houseName}</span>
          </span>
          {badge}
        </div>
        <H className="f-auctioncard__title" dir="auto">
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
        <div className="f-auctionrow__house" dir="auto">{houseName}</div>
        <H className="f-auctionrow__title" dir="auto">
          <LinkEl href={href}>{title}</LinkEl>
        </H>
        <div className="f-auctionrow__meta">
          {when}
          {meta.map((m, i) => (
            <span key={i}> ֲ· {m}</span>
          ))}
        </div>
      </div>
      <span className="f-auctionrow__arrow" aria-hidden="true">
        <Icon name="arrow" />
      </span>
    </article>
  );
}
