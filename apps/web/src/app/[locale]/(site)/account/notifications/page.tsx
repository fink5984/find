import type { Metadata } from "next";
import Link from "next/link";
import { NOTIFICATION_GROUPS, type NotificationDto, type PageDto } from "@find/contracts";
import { PageHead } from "@find/ui";
import { NotificationCenter } from "@/components/account/NotificationCenter";
import { ResultsPagination } from "@/components/catalog";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { accountRoutes, qs } from "@/lib/routes";
import { parsePage } from "@/lib/search-params";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.me.notifications.title, robots: { index: false } };
}

const GROUPS = ["all", ...Object.keys(NOTIFICATION_GROUPS)] as ("all" | keyof typeof NOTIFICATION_GROUPS)[];
const PAGE_SIZE = 30;

/** Notification centre: history, groups, unread filter, mark read / mark all read. */
export default async function NotificationsPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  await requireMe(locale, accountRoutes.notifications(locale));
  const sp = await searchParams;
  const group = GROUPS.find((g) => g === sp.group) ?? "all";
  const unread = sp.unread === "1";
  const page = parsePage(typeof sp.page === "string" ? sp.page : undefined);
  const list = await authedGet<PageDto<NotificationDto>>("/me/notifications", { page, pageSize: PAGE_SIZE, group: group === "all" ? undefined : group, unread: unread ? "1" : undefined });
  const base = accountRoutes.notifications(locale);
  const N = t.me.notifications;
  const href = (o: { group?: string; unread?: boolean; page?: number }) => `${base}${qs({ group: o.group ?? group, unread: (o.unread ?? unread) ? "1" : undefined, page: o.page }, { group: "all", page: 1 })}`;
  return (
    <>
      <PageHead title={N.title} />
      <ul className="f-filters" aria-label={N.title}>
        {GROUPS.map((g) => (
          <li key={g}>
            <Link className="f-chip" href={href({ group: g, page: 1 })} aria-current={g === group ? "true" : undefined}>
              {N.groups[g]}
            </Link>
          </li>
        ))}
        <li>
          <Link className="f-chip" href={href({ unread: !unread, page: 1 })} aria-pressed={unread}>
            {N.unreadOnly}
          </Link>
        </li>
      </ul>
      <NotificationCenter locale={locale} items={list.items} />
      <ResultsPagination page={page} pageSize={PAGE_SIZE} total={list.total} totalPages={list.totalPages} hrefForPage={(p) => href({ page: p })} t={t} />
    </>
  );
}
