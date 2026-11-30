import type { Metadata } from "next";
import Link from "next/link";
import type { AdminUserSummaryDto, PageDto } from "@find/contracts";
import { Badge, buttonClass, PageHead } from "@find/ui";
import { Pager, pageOf, qsOf, str } from "@/components/admin/Pager";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale, type SearchParamsPromise } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.users, robots: { index: false } };
}

export default async function AdminUsersPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const sp = await searchParams;
  const q = str(sp.q);
  const status = str(sp.status);
  const role = str(sp.role);
  const verified = str(sp.verified);
  const page = pageOf(sp.page);
  const list = await authedGetOrNotFound<PageDto<AdminUserSummaryDto>>("/admin/users", { q, status, role, verified, page, pageSize: 25 });
  const U = t.adm.users;
  const F = t.adm.filters;
  const base = `/${locale}/management/platform/users`;
  return (
    <div className="f-stack">
      <PageHead title={U.title} />
      <form className="f-inline" action={base}>
        <label className="f-visually-hidden" htmlFor="uq">
          {F.search}
        </label>
        <input id="uq" name="q" className="f-input" placeholder={F.search} defaultValue={q ?? ""} />
        <label className="f-visually-hidden" htmlFor="us">
          {U.status}
        </label>
        <select id="us" name="status" className="f-select-input" defaultValue={status ?? ""}>
          <option value="">{F.all}</option>
          <option value="ACTIVE">{F.active}</option>
          <option value="SUSPENDED">{F.suspended}</option>
          <option value="DEACTIVATED">{F.deactivated}</option>
        </select>
        <label className="f-visually-hidden" htmlFor="ur">
          {U.role}
        </label>
        <select id="ur" name="role" className="f-select-input" defaultValue={role ?? ""}>
          <option value="">{F.all}</option>
          <option value="USER">{F.user}</option>
          <option value="SUPER_ADMIN">{F.superAdmin}</option>
        </select>
        <label className="f-visually-hidden" htmlFor="uv">
          {F.verified}
        </label>
        <select id="uv" name="verified" className="f-select-input" defaultValue={verified ?? ""}>
          <option value="">{F.all}</option>
          <option value="true">{F.verified}</option>
          <option value="false">{F.unverified}</option>
        </select>
        <button type="submit" className={buttonClass({ size: "sm" })}>
          {F.apply}
        </button>
      </form>
      <div className="f-tablewrap">
        <table className="f-table" data-testid="admin-users">
          <thead>
            <tr>
              <th scope="col">{t.adm.houses.name}</th>
              <th scope="col">{U.status}</th>
              <th scope="col">{U.role}</th>
              <th scope="col">{U.created}</th>
              <th scope="col">
                <span className="f-visually-hidden">{t.ws.open}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((u) => (
              <tr key={u.id}>
                <td>
                  <strong>{u.name}</strong>
                  <div className="f-meta">
                    <bdi>{u.email}</bdi> · {u.emailVerified ? F.verified : F.unverified}
                  </div>
                </td>
                <td>
                  <Badge tone={u.status === "ACTIVE" ? "positive" : "negative"}>{u.status === "ACTIVE" ? F.active : u.status === "SUSPENDED" ? F.suspended : F.deactivated}</Badge>
                </td>
                <td>{u.platformRole === "SUPER_ADMIN" ? F.superAdmin : F.user}</td>
                <td>{new Date(u.createdAt).toLocaleDateString(locale === "he" ? "he-IL" : "en-GB")}</td>
                <td>
                  <Link className={buttonClass({ size: "sm", variant: "outline" })} href={`${base}/${u.id}`}>
                    {t.ws.open}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={list.page} totalPages={list.totalPages} href={(p) => qsOf(base, { q, status, role, verified, page: p })} prev={t.adm.prev} next={t.adm.next} />
    </div>
  );
}
