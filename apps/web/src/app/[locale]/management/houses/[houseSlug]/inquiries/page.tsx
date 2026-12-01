import type { Metadata } from "next";
import Link from "next/link";
import { INQUIRY_STATUSES, type InquiryStatus, type ManageInquiryDto, type PageDto } from "@find/contracts";
import { PageHead } from "@find/ui";
import { ResultsPagination } from "@/components/catalog";
import { InquiriesManager } from "@/components/manage/InquiriesManager";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale, type SearchParamsPromise } from "@/lib/page";
import { qs, ws } from "@/lib/routes";
import { parsePage } from "@/lib/search-params";
import { requireMe } from "@/lib/session";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.mg.inquiries.title };
}

/** House workspace: buyer questions from lot pages (Phase 04.6). */
export default async function InquiriesPage({ params, searchParams }: { params: Params; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const me = await requireMe(locale, ws.section(locale, houseSlug, "inquiries"));
  const sp = await searchParams;
  const status = INQUIRY_STATUSES.find((s) => s === sp.status) as InquiryStatus | undefined;
  const page = parsePage(typeof sp.page === "string" ? sp.page : undefined);
  const list = await authedGetOrNotFound<PageDto<ManageInquiryDto>>(`/manage/houses/${encodeURIComponent(houseSlug)}/inquiries`, { status, page, pageSize: 30 });
  const membership = me.memberships.find((m) => m.house.slug === houseSlug);
  const canRespond = !!membership?.permissions.includes("bidders.review");
  const base = ws.section(locale, houseSlug, "inquiries");
  const I = t.mg.inquiries;
  return (
    <>
      <PageHead title={I.title} subtitle={I.lead} />
      <ul className="f-filters">
        {[undefined, ...INQUIRY_STATUSES].map((s) => (
          <li key={s ?? "all"}>
            <Link className="f-chip" href={`${base}${qs({ status: s })}`} aria-current={s === status ? "true" : undefined}>
              {s ? I.status[s] : I.all}
            </Link>
          </li>
        ))}
      </ul>
      <InquiriesManager locale={locale} houseSlug={houseSlug} items={list.items} canRespond={canRespond} />
      <ResultsPagination page={page} pageSize={30} total={list.total} totalPages={list.totalPages} hrefForPage={(p) => `${base}${qs({ status, page: p }, { page: 1 })}`} t={t} />
    </>
  );
}
