/**
 * Small server-compatible helpers shared by workspace and admin pages.
 */
import Link from "next/link";
import type { AuditEventDto, AuctionPublicationStatus, ManageAuctionSummaryDto } from "@find/contracts";
import { Badge, buttonClass, type BadgeTone } from "@find/ui";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatShortDateTime } from "@/i18n/format";
import { ws } from "@/lib/routes";

const PUB_TONE: Record<AuctionPublicationStatus, BadgeTone> = { DRAFT: "neutral", SCHEDULED: "brand", PUBLISHED: "positive", CANCELLED: "negative", ARCHIVED: "neutral" };

export function PubBadge({ status, t }: { status: AuctionPublicationStatus; t: Dictionary }) {
  return <Badge tone={PUB_TONE[status]}>{t.pubStatus[status]}</Badge>;
}

const tzLocal = () => "UTC";

export function AuctionsTable({ items, locale, t, houseSlug, readOnlyLinks }: { items: ManageAuctionSummaryDto[]; locale: Locale; t: Dictionary; houseSlug: string; readOnlyLinks?: boolean }) {
  return (
    <div className="f-tablewrap">
      <table className="f-table" data-testid="auctions-table">
        <thead>
          <tr>
            <th scope="col">{t.ws.columns.auction}</th>
            <th scope="col">{t.ws.columns.number}</th>
            <th scope="col">{t.ws.columns.status}</th>
            <th scope="col">{t.ws.columns.starts}</th>
            <th scope="col">{t.ws.columns.lots}</th>
            <th scope="col">{t.ws.columns.pending}</th>
            {readOnlyLinks ? null : (
              <th scope="col">
                <span className="f-visually-hidden">{t.ws.open}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {items.map((a) => (
            <tr key={a.id}>
              <td>
                {readOnlyLinks ? <strong>{a.title}</strong> : <Link href={ws.auction(locale, houseSlug, a.slug)}><strong>{a.title}</strong></Link>}
                <div className="f-meta">{t.status.format[a.format]}</div>
              </td>
              <td className="f-table__num">
                <bdi>{a.auctionNumber ?? "—"}</bdi>
              </td>
              <td>
                <PubBadge status={a.publicationStatus} t={t} />
              </td>
              <td className="f-table__num">{formatShortDateTime(a.startsAt, a.timezone || tzLocal(), locale)}</td>
              <td className="f-table__num">
                <bdi>
                  {a.publishedLotCount}/{a.lotCount}
                </bdi>
              </td>
              <td className="f-table__num">
                <bdi>{a.pendingRegistrations}</bdi>
              </td>
              {readOnlyLinks ? null : (
                <td>
                  <Link className={buttonClass({ variant: "outline", size: "sm" })} href={ws.auction(locale, houseSlug, a.slug)}>
                    {t.ws.open}
                  </Link>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ActivityList({ items, locale, showHouse }: { items: AuditEventDto[]; locale: Locale; showHouse?: boolean }) {
  return (
    <ul className="f-list" data-testid="activity">
      {items.map((e) => (
        <li key={e.id}>
          <div>
            <code dir="ltr" style={{ fontSize: 12 }}>
              {e.action}
            </code>
            <div className="f-meta">
              {e.actor ? e.actor.name : "system"}
              {showHouse && e.house ? ` · ${e.house.name}` : ""}
            </div>
          </div>
          <span className="f-meta">
            <bdi>{formatShortDateTime(e.occurredAt, Intl.DateTimeFormat().resolvedOptions().timeZone, locale)}</bdi>
          </span>
        </li>
      ))}
    </ul>
  );
}
