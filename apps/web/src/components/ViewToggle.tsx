"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Icon } from "@find/ui";

export const VIEW_COOKIE = "find_lot_view";

/**
 * Grid / list switch for lot catalogues. The choice is remembered in a first-party cookie (one year,
 * Lax, no personal data) so the server renders the preferred layout on every page.
 */
export function ViewToggle({ view, labels }: { view: "grid" | "list"; labels: { label: string; grid: string; list: string } }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const set = (v: "grid" | "list") => {
    if (v === view) return;
    document.cookie = `${VIEW_COOKIE}=${v}; Path=/; Max-Age=31536000; SameSite=Lax`;
    start(() => router.refresh());
  };
  return (
    <div className="f-viewtoggle" role="group" aria-label={labels.label} aria-busy={pending} data-testid="view-toggle">
      <button type="button" aria-pressed={view === "grid"} onClick={() => set("grid")}>
        <Icon name="grid" size={16} />
        {labels.grid}
      </button>
      <button type="button" aria-pressed={view === "list"} onClick={() => set("list")}>
        <Icon name="list" size={16} />
        {labels.list}
      </button>
    </div>
  );
}
