import type { CSSProperties, ReactNode } from "react";
import { cx } from "./cx";
import { type LinkAs } from "./primitives";

/* ------------------------------------------------------------------ */
/* Pagination                                                          */
/* ------------------------------------------------------------------ */

export type PageToken = number | "gap";

/** Compact page window: first, last, current ±1, with gaps. */
export function pageWindow(page: number, totalPages: number): PageToken[] {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const pages = new Set([1, totalPages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= totalPages));
  const sorted = [...pages].sort((a, b) => a - b);
  const out: PageToken[] = [];
  for (const [i, p] of sorted.entries()) {
    const prev = sorted[i - 1];
    if (prev !== undefined && p - prev > 1) out.push(p - prev === 2 ? prev + 1 : "gap");
    out.push(p);
  }
  return out;
}

export interface PaginationProps {
  page: number;
  totalPages: number;
  hrefForPage: (page: number) => string;
  labels: {
    nav: string;
    previous: string;
    next: string;
    page: (n: number) => string;
  };
  summary?: ReactNode;
  linkAs?: LinkAs;
}

export function Pagination({ page, totalPages, hrefForPage, labels, summary, linkAs: LinkEl = "a" }: PaginationProps) {
  if (totalPages <= 1) return summary ? <p className="f-pagination__summary">{summary}</p> : null;
  const prev = page > 1 ? page - 1 : null;
  const next = page < totalPages ? page + 1 : null;
  return (
    <nav className="f-pagination" aria-label={labels.nav}>
      <ul>
        <li>
          {prev ? (
            <LinkEl className="f-pagination__item" href={hrefForPage(prev)} rel="prev">
              {labels.previous}
            </LinkEl>
          ) : (
            <span className="f-pagination__item" aria-disabled="true">
              {labels.previous}
            </span>
          )}
        </li>
        {pageWindow(page, totalPages).map((token, i) =>
          token === "gap" ? (
            <li key={`gap-${i}`} className="f-pagination__gap" aria-hidden="true">
              …
            </li>
          ) : (
            <li key={token}>
              <LinkEl
                className="f-pagination__item"
                href={hrefForPage(token)}
                aria-label={labels.page(token)}
                aria-current={token === page ? "page" : undefined}
              >
                {token}
              </LinkEl>
            </li>
          ),
        )}
        <li>
          {next ? (
            <LinkEl className="f-pagination__item" href={hrefForPage(next)} rel="next">
              {labels.next}
            </LinkEl>
          ) : (
            <span className="f-pagination__item" aria-disabled="true">
              {labels.next}
            </span>
          )}
        </li>
      </ul>
      {summary ? <p className="f-pagination__summary">{summary}</p> : null}
    </nav>
  );
}

/* ------------------------------------------------------------------ */
/* Skeletons                                                           */
/* ------------------------------------------------------------------ */

export function Skeleton({ width = "100%", height = 16, radius, className }: { width?: CSSProperties["width"]; height?: CSSProperties["height"]; radius?: string; className?: string }) {
  return <span className={cx("f-skeleton", className)} style={{ inlineSize: width, blockSize: height, borderRadius: radius }} aria-hidden="true" />;
}

/** Placeholder grid matching LotCard geometry. `label` is announced to screen readers. */
export function LotGridSkeleton({ count = 6, label }: { count?: number; label: string }) {
  return (
    <div role="status" aria-live="polite">
      <span className="f-visually-hidden">{label}</span>
      <div className="f-lots" aria-hidden="true">
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="f-lotcard">
            <Skeleton height={236} radius="var(--f-radius)" className="f-lotcard-skeleton__img" />
            <div className="f-lotcard__meta">
              <Skeleton width="55%" height={12} />
              <div style={{ blockSize: 10 }} />
              <Skeleton width="85%" height={18} />
              <div style={{ blockSize: 12 }} />
              <Skeleton width="35%" height={22} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Empty / error states                                                */
/* ------------------------------------------------------------------ */

export function EmptyState({ title, children, actions }: { title: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="f-state" role="status">
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
      {actions ? <div className="f-state__actions">{actions}</div> : null}
    </div>
  );
}

export function ErrorState({ title, children, actions }: { title: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="f-state f-state--error" role="alert">
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
      {actions ? <div className="f-state__actions">{actions}</div> : null}
    </div>
  );
}
