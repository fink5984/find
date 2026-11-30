import type { Metadata } from "next";
import type { PlatformAssetDto } from "@find/contracts";
import { PageHead, Panel } from "@find/ui";
import { SettingsEditor, UploadButton } from "@/components/admin/AdminKit";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.settings, robots: { index: false } };
}

/** Platform business settings (typed registry; infrastructure and secrets stay in the deployment). */
export default async function AdminSettingsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const assets = await authedGetOrNotFound<PlatformAssetDto[]>("/admin/assets");
  const S = t.adm.settings;
  const refs = { platformAsset: assets.filter((a) => a.purpose !== "CATEGORY_IMAGE").map((a) => ({ value: a.id, label: `${a.purpose} · ${a.originalFilename}` })) };
  return (
    <div className="f-stack">
      <PageHead title={t.adm.nav.settings} subtitle={S.platformLead} />
      <Panel title={S.assets}>
        <div className="f-inline">
          <UploadButton locale={locale} label={S.uploadLogo} path="/api/v1/admin/assets/LOGO" />
          <UploadButton locale={locale} label={S.uploadFavicon} path="/api/v1/admin/assets/FAVICON" />
        </div>
      </Panel>
      <SettingsEditor locale={locale} url="/api/v1/admin/settings" historyUrl="/api/v1/admin/settings/history" refs={refs} />
    </div>
  );
}
