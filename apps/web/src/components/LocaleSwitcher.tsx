"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Icon } from "@find/ui";

interface LocaleSwitcherProps {
  target: string;
  label: string;
  ariaLabel: string;
  targetLang: string;
}

/** Switches language while keeping the current page and query string. */
export function LocaleSwitcher({ target, label, ariaLabel, targetLang }: LocaleSwitcherProps) {
  const pathname = usePathname() ?? "/";
  const search = useSearchParams()?.toString();
  const rest = pathname.replace(/^\/[a-z]{2}(?=\/|$)/, "");
  const href = `/${target}${rest}${search ? `?${search}` : ""}`;
  return <LocaleLink href={href} label={label} ariaLabel={ariaLabel} targetLang={targetLang} />;
}

/** Server-safe fallback (used while search params are not yet available). */
export function LocaleLink({ href, label, ariaLabel, targetLang }: { href: string; label: string; ariaLabel: string; targetLang: string }) {
  return (
    <Link href={href} className="f-langswitch" hrefLang={targetLang} lang={targetLang} aria-label={ariaLabel} data-testid="locale-switch">
      <Icon name="globe" size={17} />
      {label}
    </Link>
  );
}
