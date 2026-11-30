import { PreviewFrame } from "@/components/manage/PreviewFrame";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export const metadata = { robots: { index: false } };

export default async function PreviewPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  return <PreviewFrame src={`/${locale}/preview/${encodeURIComponent(houseSlug)}/${encodeURIComponent(auctionSlug)}`} banner={t.preview.banner} labels={{ desktop: t.preview.desktop, mobile: t.preview.mobile }} />;
}
