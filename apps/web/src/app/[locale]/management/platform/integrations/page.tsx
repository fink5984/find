import type { Metadata } from "next";
import type { IntegrationDto } from "@find/contracts";
import { Badge, PageHead, Panel } from "@find/ui";
import { IntegrationTest } from "@/components/admin/IntegrationTest";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.integrations, robots: { index: false } };
}

/** Safe metadata only. Infrastructure is configured through the deployment environment. */
export default async function AdminIntegrationsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const rows = await authedGetOrNotFound<IntegrationDto[]>("/admin/system/integrations");
  const I = t.adm.integrations;
  return (
    <div className="f-stack" data-testid="admin-integrations">
      <PageHead title={I.title} subtitle={I.lead} />
      {rows.map((r) => (
        <Panel key={r.id} title={I.ids[r.id] ?? r.id} action={<Badge tone={r.status === "UP" ? "positive" : r.status === "DOWN" ? "negative" : "neutral"}>{t.adm.status[r.status]}</Badge>}>
          <dl className="f-kv">
            <dt>{I.configured}</dt>
            <dd>{r.configured ? t.adm.yes : t.adm.no}</dd>
            {r.details.flatMap((d) => [
              <dt key={`${d.label}-k`}>{d.label}</dt>,
              <dd key={`${d.label}-v`}>
                <bdi>{d.value}</bdi>
              </dd>,
            ])}
            {r.configuredVia.length ? (
              <>
                <dt>{I.configuredVia}</dt>
                <dd>
                  <code>{r.configuredVia.join(", ")}</code>
                </dd>
              </>
            ) : null}
          </dl>
          {r.testable ? <IntegrationTest locale={locale} id={r.id} /> : null}
        </Panel>
      ))}
    </div>
  );
}
