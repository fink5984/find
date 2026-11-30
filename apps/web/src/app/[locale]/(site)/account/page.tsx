import type { Metadata } from "next";
import Link from "next/link";
import type { AccountOverviewDto } from "@find/contracts";
import { Badge, Notice, PageHead } from "@find/ui";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { accountRoutes as r } from "@/lib/routes";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.me.overview.title, robots: { index: false } };
}

export default async function AccountOverviewPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const me = await requireMe(locale, r.overview(locale));
  const sp = await searchParams;
  const o = await authedGet<AccountOverviewDto>("/me/overview");
  const O = t.me.overview;
  const cards: { href: string; label: string; value: number; testId: string }[] = [
    { href: r.notifications(locale), label: O.notifications, value: o.unreadNotifications, testId: "ov-notifications" },
    { href: r.favorites(locale), label: O.favorites, value: o.favorites, testId: "ov-favorites" },
    { href: r.bids(locale), label: O.activeBids, value: o.activeBids, testId: "ov-bids" },
    { href: r.wins(locale), label: O.wins, value: o.wins, testId: "ov-wins" },
    { href: r.registrations(locale), label: O.registrations, value: o.registrations, testId: "ov-registrations" },
    { href: r.following(locale), label: O.following, value: o.following, testId: "ov-following" },
    { href: r.searches(locale), label: O.searches, value: o.savedSearches, testId: "ov-searches" },
  ];
  return (
    <>
      <PageHead title={O.title} subtitle={<bdi>{me.email}</bdi>} action={me.emailVerified ? <Badge tone="positive">{t.account.verified}</Badge> : <Badge tone="negative">{t.account.unverified}</Badge>} />
      {sp.verified ? <Notice tone="success">{t.auth.verifiedNotice}</Notice> : null}
      <p className="f-meta">{O.lead}</p>
      <ul className="f-acct__cards" style={{ marginBlock: 16 }}>
        {cards.map((c) => (
          <li key={c.testId}>
            <Link href={c.href} className="f-acct__card" data-testid={c.testId}>
              <small className="f-meta">{c.label}</small>
              <strong>{c.value.toLocaleString(locale === "he" ? "he-IL" : "en-GB")}</strong>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
