import type { Metadata } from "next";
import type { CommissionAgreementDto } from "@find/contracts";
import { PageHead, Panel } from "@find/ui";
import { QuickForm } from "@/components/admin/AdminKit";
import { CommissionTable, commissionBody, commissionFields } from "@/components/admin/Commission";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.pricing, robots: { index: false } };
}

/** Platform commission (charged to houses; never the buyer's premium). Versioned; no charging yet. */
export default async function AdminPricingPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const rows = await authedGetOrNotFound<CommissionAgreementDto[]>("/admin/pricing/commission");
  const P = t.adm.pricing;
  return (
    <div className="f-stack">
      <PageHead title={P.title} subtitle={P.lead} />
      <Panel title={P.platform}>
        <CommissionTable rows={rows} t={t} locale={locale} />
        <QuickForm locale={locale} path="/api/v1/admin/pricing/commission" submitLabel={t.adm.save} fields={commissionFields(t)} transform={commissionBody} testId="platform-commission" />
      </Panel>
    </div>
  );
}
