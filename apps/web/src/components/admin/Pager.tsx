import Link from "next/link";
import { buttonClass } from "@find/ui";

/** Server-rendered prev/next pagination (URL state). */
export function Pager({ page, totalPages, href, prev, next }: { page: number; totalPages: number; href: (page: number) => string; prev: string; next: string }) {
  if (totalPages <= 1) return null;
  return (
    <nav className="f-inline" aria-label="pagination">
      {page > 1 ? (
        <Link className={buttonClass({ size: "sm", variant: "outline" })} href={href(page - 1)}>
          {prev}
        </Link>
      ) : null}
      <span>
        <bdi>
          {page} / {totalPages}
        </bdi>
      </span>
      {page < totalPages ? (
        <Link className={buttonClass({ size: "sm", variant: "outline" })} href={href(page + 1)}>
          {next}
        </Link>
      ) : null}
    </nav>
  );
}

export function qsOf(base: string, params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  const s = sp.toString();
  return s ? `${base}?${s}` : base;
}

export const str = (v: string | string[] | undefined): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
export const pageOf = (v: string | string[] | undefined): number => {
  const n = Number(typeof v === "string" ? v : "1");
  return Number.isInteger(n) && n > 0 && n < 10_000 ? n : 1;
};
