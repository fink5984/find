import type { Metadata } from "next";
import { HallDisplay } from "@/components/live/HallDisplay";
import { resolveLocale, type LocaleParams } from "@/lib/page";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.live.hallDisplay, robots: { index: false } };
}

/** Full-screen hall display; authorised by the display secret in the URL fragment (client side). */
export default async function HallPage({ params }: { params: LocaleParams }) {
  const { locale } = await resolveLocale(params);
  return <HallDisplay locale={locale} />;
}
