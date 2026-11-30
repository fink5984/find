import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { WorkspaceNav } from "@/components/manage/WorkspaceNav";
import { resolveLocale } from "@/lib/page";
import { requireMe } from "@/lib/session";

/** Platform administration — SUPER_ADMIN only (the API enforces it on every call too). */
export default async function AdminLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const me = await requireMe(locale, `/${locale}/admin`);
  if (me.platformRole !== "SUPER_ADMIN") notFound();
  return (
    <div className="f-workspace">
      <WorkspaceNav
        eyebrow={t.account.platformAdmin}
        title={t.admin.title}
        label={t.admin.title}
        items={[
          { href: `/${locale}/admin`, label: t.admin.houses },
          { href: `/${locale}/admin/audit`, label: t.admin.audit },
        ]}
      />
      <div className="f-workspace__main">{children}</div>
    </div>
  );
}
