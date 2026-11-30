import type { Metadata } from "next";
import type { AdminCategoryDto, PlatformAssetDto } from "@find/contracts";
import { Badge, PageHead, Panel } from "@find/ui";
import { ActionButton, QuickForm, UploadButton } from "@/components/admin/AdminKit";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.categories, robots: { index: false } };
}

/** Category taxonomy: create, edit, image, order, featured, safe reassignment, guarded deletion. */
export default async function AdminCategoriesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const [cats, images] = await Promise.all([authedGetOrNotFound<AdminCategoryDto[]>("/admin/categories"), authedGetOrNotFound<PlatformAssetDto[]>("/admin/assets", { purpose: "CATEGORY_IMAGE" })]);
  const C = t.adm.categories;
  const api = "/api/v1/admin/categories";
  const imageOptions = [{ value: "", label: C.none }, ...images.map((i) => ({ value: i.id, label: i.originalFilename }))];
  const parentOptions = [{ value: "", label: C.none }, ...cats.map((c) => ({ value: c.id, label: locale === "he" ? c.name.he : c.name.en }))];
  const toBody = (v: Record<string, string | boolean>) => ({ slug: v.slug, nameHe: v.nameHe, nameEn: v.nameEn, parentId: v.parentId || null, sortOrder: Number(v.sortOrder || 0), isActive: Boolean(v.isActive), isFeatured: Boolean(v.isFeatured), imageAssetId: v.imageAssetId || null });
  return (
    <div className="f-stack">
      <PageHead title={C.title} />
      <Panel title={t.adm.upload}>
        <UploadButton locale={locale} label={t.adm.upload} path="/api/v1/admin/assets/CATEGORY_IMAGE" />
      </Panel>
      <Panel title={t.adm.create}>
        <QuickForm
          locale={locale}
          path={api}
          submitLabel={t.adm.create}
          testId="category-create"
          transform={toBody}
          fields={[
            { name: "slug", label: C.slug, required: true, ltr: true },
            { name: "nameHe", label: C.nameHe, required: true },
            { name: "nameEn", label: C.nameEn, required: true },
            { name: "parentId", label: C.parent, type: "select", options: parentOptions },
            { name: "sortOrder", label: C.order, type: "number", initial: 0 },
            { name: "isActive", label: C.active, type: "checkbox", initial: true },
            { name: "isFeatured", label: C.featured, type: "checkbox", initial: false },
          ]}
        />
      </Panel>
      <div className="f-tablewrap">
        <table className="f-table" data-testid="admin-categories">
          <thead>
            <tr>
              <th scope="col">{C.nameHe}</th>
              <th scope="col">{C.slug}</th>
              <th scope="col">{C.lots}</th>
              <th scope="col">{C.order}</th>
              <th scope="col">
                <span className="f-visually-hidden">{t.adm.edit}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {cats.map((c) => (
              <tr key={c.id} data-slug={c.slug}>
                <td>
                  <strong>{locale === "he" ? c.name.he : c.name.en}</strong>
                  <div className="f-meta">{locale === "he" ? c.name.en : c.name.he}</div>
                  {!c.isActive ? <Badge tone="neutral">{t.adm.filters.deactivated}</Badge> : null}
                  {c.isFeatured ? <Badge tone="brand">{C.featured}</Badge> : null}
                </td>
                <td>
                  <bdi>{c.slug}</bdi>
                </td>
                <td className="f-table__num">
                  <bdi>
                    {c.lotCount.operational} / {c.lotCount.historical}
                  </bdi>
                </td>
                <td className="f-table__num">
                  <bdi>{c.sortOrder}</bdi>
                </td>
                <td>
                  <div className="f-inline">
                    <ActionButton
                      locale={locale}
                      label={t.adm.edit}
                      method="PATCH"
                      path={`${api}/${c.id}`}
                      transform={toBody}
                      fields={[
                        { name: "slug", label: C.slug, initial: c.slug, required: true, ltr: true },
                        { name: "nameHe", label: C.nameHe, initial: c.name.he, required: true },
                        { name: "nameEn", label: C.nameEn, initial: c.name.en, required: true },
                        { name: "parentId", label: C.parent, type: "select", options: parentOptions.filter((o) => o.value !== c.id), initial: c.parentId ?? "" },
                        { name: "sortOrder", label: C.order, type: "number", initial: c.sortOrder },
                        { name: "isActive", label: C.active, type: "checkbox", initial: c.isActive },
                        { name: "isFeatured", label: C.featured, type: "checkbox", initial: c.isFeatured },
                        { name: "imageAssetId", label: t.adm.upload, type: "select", options: imageOptions, initial: c.image?.assetId ?? "" },
                      ]}
                    />
                    <ActionButton
                      locale={locale}
                      label={C.reassign}
                      path={`${api}/${c.id}/reassign`}
                      fields={[
                        { name: "targetCategoryId", label: C.target, type: "select", options: parentOptions.filter((o) => o.value && o.value !== c.id), required: true, initial: cats.find((x) => x.id !== c.id)?.id ?? "" },
                        { name: "reason", label: t.adm.reason, required: true },
                      ]}
                    />
                    <ActionButton locale={locale} label={t.adm.delete} method="DELETE" path={`${api}/${c.id}`} confirmText={C.deleteBlocked} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
