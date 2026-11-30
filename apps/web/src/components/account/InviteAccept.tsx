"use client";

import { useState } from "react";
import { Button, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, errorMessage, hardNavigate } from "@/lib/client-api";

export function InviteAccept({ locale, token }: { locale: Locale; token: string }) {
  const t = getDictionary(locale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ houseSlug: string }>(`/api/v1/invitations/${token}/accept`, {});
      hardNavigate(`/${locale}/management/houses/${res.houseSlug}`);
    } catch (err) {
      setError(errorMessage(err, t.codes));
      setBusy(false);
    }
  };
  return (
    <div className="f-stack">
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Button block onClick={() => void accept()} disabled={busy} data-testid="accept-invitation">
        {busy ? t.auth.working : t.invite.accept}
      </Button>
    </div>
  );
}
