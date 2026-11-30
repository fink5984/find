"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { buttonClass, Icon } from "@find/ui";
import type { Locale } from "@/i18n/config";

/** Sign-in / join links that bring the visitor back to the page they started from. */
export function SignInLinks({ locale, signIn, register }: { locale: Locale; signIn: string; register: string }) {
  const pathname = usePathname() ?? `/${locale}`;
  const search = useSearchParams()?.toString() ?? "";
  const here = `${pathname}${search ? `?${search}` : ""}`;
  // Never loop back to an auth page.
  const next = /^\/(he|en)\/(login|register|forgot-password|reset-password)(\/|$|\?)/.test(here) ? null : here;
  const q = next ? `?next=${encodeURIComponent(next)}` : "";
  return (
    <>
      <Link href={`/${locale}/login${q}`} className={buttonClass({ variant: "outline", size: "sm" })} data-testid="sign-in-link">
        <Icon name="user" size={16} />
        {signIn}
      </Link>
      <Link href={`/${locale}/register${q}`} className={buttonClass({ size: "sm" })}>
        {register}
      </Link>
    </>
  );
}
