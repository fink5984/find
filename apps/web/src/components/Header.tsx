"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { SiteHeader } from "@find/ui";

export interface HeaderProps {
  homeHref: string;
  homeLabel: string;
  navLabel: string;
  nav: { href: string; label: string }[];
  search: ReactNode;
  actions: ReactNode;
}

/** Thin client wrapper: only computes the active nav item from the current path. */
export function Header({ homeHref, homeLabel, navLabel, nav, search, actions }: HeaderProps) {
  const pathname = usePathname() ?? "";
  // Longest matching prefix wins, so /he/houses/x/auctions/y highlights "auctions"-less paths correctly.
  const current = nav
    .filter((item) => (item.href === homeHref ? pathname === homeHref : pathname === item.href || pathname.startsWith(`${item.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;

  return (
    <SiteHeader
      homeHref={homeHref}
      homeLabel={homeLabel}
      navLabel={navLabel}
      nav={nav.map((item) => ({ ...item, current: item.href === current }))}
      search={search}
      actions={actions}
      linkAs={Link}
    />
  );
}
