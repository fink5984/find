import type { Metadata } from "next";
import Link from "next/link";
import type { AdminHouseDto, PageDto } from "@find/contracts";
import { Badge, buttonClass, PageHead } from "@find/ui";
import { CreateHouseForm } from "@/components/admin/AdminForms";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.admin.title, robots: { index: false } };
}

export default async function AdminHousesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const houses = await authedGetOrNotFound<PageDto<AdminHouseDto>>("/admin/houses", { pageSize: 60 });
  const a = t.admin;
  return (
    <div className="f-stack">
      <PageHead title={a.houses} subtitle={a.housesLead} />
      <CreateHouseForm locale={locale} />
      <div className="f-tablewrap">
        <table className="f-table" data-testid="admin-houses">
          <thead>
            <tr>
              <th scope="col">{a.cols.house}</th>
              <th scope="col">{a.cols.status}</th>
              <th scope="col">{a.cols.profile}</th>
              <th scope="col">{a.cols.members}</th>
              <th scope="col">{a.cols.auctions}</th>
              <th scope="col">
                <span className="f-visually-hidden">{t.ws.open}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {houses.items.map((h) => (
              <tr key={h.id}>
                <td>
                  <strong>{h.name}</strong>
                  <div className="f-meta">
                    <bdi>{h.slug}</bdi>
                  </div>
                </td>
                <td>
                  <Badge tone={h.status === "ACTIVE" ? "positive" : "negative"}>{h.status === "ACTIVE" ? a.active : a.suspended}</Badge>
                </td>
                <td>{h.publicationStatus === "PUBLISHED" ? t.settings.visible : t.settings.hidden}</td>
                <td className="f-table__num">
                  <bdi>
                    {h.memberCount}
                    {h.pendingInvitations ? ` (+${h.pendingInvitations})` : ""}
                  </bdi>
                </td>
                <td className="f-table__num">
                  <bdi>
                    {h.auctionCounts.PUBLISHED} / {Object.values(h.auctionCounts).reduce((x, y) => x + y, 0)}
                  </bdi>
                </td>
                <td>
                  <Link className={buttonClass({ size: "sm", variant: "outline" })} href={`/${locale}/admin/houses/${h.slug}`}>
                    {t.ws.open}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
