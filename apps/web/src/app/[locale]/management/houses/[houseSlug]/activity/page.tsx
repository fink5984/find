import type { Metadata } from "next";
import type { AuditEventDto, PageDto } from "@find/contracts";
import { Notice, PageHead } from "@find/ui";
import { ResultsPagination } from "@/components/catalog";
import { ActivityList } from "@/components/manage/shared";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale, type SearchParamsPromise } from "@/lib/page";
import { ws } from "@/lib/routes";
import { parsePage } from "@/lib/search-params";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.ws.nav.activity, robots: { index: false } };
}

export default async function ActivityPage({ params, searchParams }: { params: Params; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const page = parsePage(typeof (await searchParams).page === "string" ? ((await searchParams).page as string) : undefined);
  const events = await authedGetOrNotFound<PageDto<AuditEventDto>>(`/manage/houses/${encodeURIComponent(houseSlug)}/audit`, { page, pageSize: 50 });
  return (
    <>
      <PageHead title={t.ws.nav.activity} />
      {events.items.length ? <ActivityList items={events.items} locale={locale} /> : <Notice>{t.ws.noActivity}</Notice>}
      <ResultsPagination page={page} pageSize={50} total={events.total} totalPages={events.totalPages} hrefForPage={(p) => `${ws.section(locale, houseSlug, "activity")}?page=${p}`} t={t} />
    </>
  );
}
