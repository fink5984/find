import type { Metadata } from "next";
import type { ContentBlockDto, FeaturedItemDto } from "@find/contracts";
import { Badge, Notice, PageHead, Panel } from "@find/ui";
import { ActionButton, QuickForm } from "@/components/admin/AdminKit";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.content, robots: { index: false } };
}

const iso = (v: string | boolean | undefined) => (typeof v === "string" && v ? new Date(v).toISOString() : null);

/** Content consumed by the existing home page: featured auctions/houses and the hero block. */
export default async function AdminContentPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const [featured, blocks] = await Promise.all([authedGetOrNotFound<FeaturedItemDto[]>("/admin/content/featured"), authedGetOrNotFound<ContentBlockDto[]>("/admin/content/blocks")]);
  const C = t.adm.content;
  const api = "/api/v1/admin/content";
  return (
    <div className="f-stack">
      <PageHead title={C.title} />
      <Notice tone="info">{C.categoriesNote}</Notice>
      <Panel title={C.featured}>
        <ul className="f-list" data-testid="featured-items">
          {featured.map((f) => (
            <li key={f.id}>
              <span>
                <bdi>{f.position}</bdi>. {C.kinds[f.kind]}: {f.target.auctionTitle ?? f.target.houseName}
                {f.liveNow ? <Badge tone="positive">{C.liveNow}</Badge> : null}
                {!f.isVisible ? <Badge tone="neutral">{t.settings.hidden}</Badge> : null}
              </span>
              <span className="f-inline">
                <ActionButton locale={locale} label={f.isVisible ? t.settings.hidden : t.settings.visible} method="PATCH" path={`${api}/featured/${f.id}`} transform={() => ({ isVisible: !f.isVisible })} />
                <ActionButton locale={locale} label={t.adm.delete} method="DELETE" path={`${api}/featured/${f.id}`} confirmText={t.adm.delete} />
              </span>
            </li>
          ))}
        </ul>
        <QuickForm
          locale={locale}
          path={`${api}/featured`}
          submitLabel={t.adm.create}
          testId="featured-create"
          transform={(v) => ({ kind: v.kind, houseSlug: v.houseSlug, auctionSlug: v.kind === "AUCTION" ? v.auctionSlug || null : null, position: Number(v.position || 0), startsAt: iso(v.startsAt), endsAt: iso(v.endsAt), isVisible: Boolean(v.isVisible) })}
          fields={[
            { name: "kind", label: C.kind, type: "select", options: Object.entries(C.kinds).map(([value, label]) => ({ value, label })), initial: "AUCTION" },
            { name: "houseSlug", label: C.houseSlug, required: true, ltr: true },
            { name: "auctionSlug", label: C.auctionSlug, ltr: true },
            { name: "position", label: C.position, type: "number", initial: 0 },
            { name: "startsAt", label: C.starts, type: "datetime" },
            { name: "endsAt", label: C.ends, type: "datetime" },
            { name: "isVisible", label: C.visible, type: "checkbox", initial: true },
          ]}
        />
      </Panel>
      <Panel title={C.blocks}>
        <ul className="f-list" data-testid="content-blocks">
          {blocks.map((b) => (
            <li key={b.id}>
              <span>
                {locale === "he" ? b.title.he : b.title.en}
                {b.liveNow ? <Badge tone="positive">{C.liveNow}</Badge> : null}
              </span>
              <ActionButton locale={locale} label={t.adm.delete} method="DELETE" path={`${api}/blocks/${b.id}`} confirmText={t.adm.delete} />
            </li>
          ))}
        </ul>
        <QuickForm
          locale={locale}
          path={`${api}/blocks`}
          submitLabel={t.adm.create}
          testId="block-create"
          transform={(v) => ({ eyebrowHe: v.eyebrowHe || null, eyebrowEn: v.eyebrowEn || null, titleHe: v.titleHe, titleEn: v.titleEn, bodyHe: v.bodyHe || null, bodyEn: v.bodyEn || null, position: Number(v.position || 0), startsAt: iso(v.startsAt), endsAt: iso(v.endsAt), isVisible: Boolean(v.isVisible) })}
          fields={[
            { name: "eyebrowHe", label: C.eyebrowHe },
            { name: "eyebrowEn", label: C.eyebrowEn },
            { name: "titleHe", label: C.titleHe, required: true },
            { name: "titleEn", label: C.titleEn, required: true },
            { name: "bodyHe", label: C.bodyHe, type: "textarea" },
            { name: "bodyEn", label: C.bodyEn, type: "textarea" },
            { name: "position", label: C.position, type: "number", initial: 0 },
            { name: "startsAt", label: C.starts, type: "datetime" },
            { name: "endsAt", label: C.ends, type: "datetime" },
            { name: "isVisible", label: C.visible, type: "checkbox", initial: true },
          ]}
        />
      </Panel>
    </div>
  );
}
