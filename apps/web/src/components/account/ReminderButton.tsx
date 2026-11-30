"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import type { ReminderStateDto } from "@find/contracts";
import { buttonClass, Icon } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api } from "@/lib/client-api";

/** "Remind me" for an upcoming sale (stored in the account; the reminder job notifies once). */
export function ReminderButton({ locale, houseSlug, auctionSlug, signedIn }: { locale: Locale; houseSlug: string; auctionSlug: string; signedIn: boolean }) {
  const t = getDictionary(locale).me.reminder;
  const pathname = usePathname();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const path = `/api/v1/me/reminders/${encodeURIComponent(houseSlug)}/${encodeURIComponent(auctionSlug)}`;
  useEffect(() => {
    if (!signedIn) return;
    api
      .get<ReminderStateDto>(path)
      .then((r) => setOn(r.reminded))
      .catch(() => setOn(false));
  }, [path, signedIn]);
  if (!signedIn) {
    return (
      <Link className={buttonClass({ variant: "outline" })} href={`/${locale}/login?next=${encodeURIComponent(pathname ?? `/${locale}`)}`}>
        <Icon name="bell" size={16} />
        {t.signIn}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className={buttonClass({ variant: on ? "soft" : "outline" })}
      aria-pressed={!!on}
      disabled={on === null || busy}
      data-testid="reminder-toggle"
      onClick={async () => {
        setBusy(true);
        try {
          const r = await api.put<ReminderStateDto>(path, { on: !on });
          setOn(r.reminded);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Icon name="bell" size={16} />
      {on ? t.added : t.add}
    </button>
  );
}
