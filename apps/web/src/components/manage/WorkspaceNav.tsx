"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SideNav, Tabs } from "@find/ui";

/** Side navigation of a workspace; the longest matching href is the current section. */
export function WorkspaceNav({ eyebrow, title, label, items }: { eyebrow: string; title: string; label: string; items: { href: string; label: string; count?: number; exact?: boolean }[] }) {
  const pathname = usePathname() ?? "";
  const current = items
    .filter((i) => (i.exact ? pathname === i.href : pathname === i.href || pathname.startsWith(`${i.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return <SideNav eyebrow={eyebrow} title={title} label={label} linkAs={Link} items={items.map((i) => ({ ...i, current: i.href === current }))} />;
}

/** Tabs inside an auction (details / catalogue / import / images / publishing / preview). */
export function AuctionTabs({ label, items }: { label: string; items: { href: string; label: string; exact?: boolean }[] }) {
  const pathname = usePathname() ?? "";
  return <Tabs label={label} linkAs={Link} items={items.map((i) => ({ ...i, current: i.exact ? pathname === i.href : pathname.startsWith(i.href) }))} />;
}
