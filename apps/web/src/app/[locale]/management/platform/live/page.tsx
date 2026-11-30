import type { Metadata } from "next";
import type { LiveAuctionRowDto } from "@find/contracts";
import { Badge, EmptyState, PageHead } from "@find/ui";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.live, robots: { index: false } };
}

export default async function AdminLivePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const rows = await authedGetOrNotFound<LiveAuctionRowDto[]>("/admin/live");
  const L = t.adm.live;
  return (
    <div className="f-stack">
      <PageHead title={L.title} />
      {rows.length === 0 ? (
        <EmptyState title={L.none} />
      ) : (
        <div className="f-tablewrap">
          <table className="f-table" data-testid="admin-live">
            <thead>
              <tr>
                <th scope="col">{t.ws.nav.auctions}</th>
                <th scope="col">{t.adm.auctions.house}</th>
                <th scope="col">{t.adm.auctions.run}</th>
                <th scope="col">{L.openLots}</th>
                <th scope="col">{L.sold}</th>
                <th scope="col">{L.total}</th>
                <th scope="col">{L.lastEvent}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.house.slug}/${r.slug}`}>
                  <td>{r.title}</td>
                  <td>{r.house.name}</td>
                  <td>
                    <Badge tone={r.runState === "OPEN" ? "live" : "neutral"}>{t.runState[r.runState] ?? r.runState}</Badge>
                  </td>
                  <td className="f-table__num"><bdi>{r.openLots}</bdi></td>
                  <td className="f-table__num"><bdi>{r.soldLots}</bdi></td>
                  <td className="f-table__num"><bdi>{r.totalLots}</bdi></td>
                  <td>{r.lastEventAt ? new Date(r.lastEventAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
