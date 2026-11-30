"use client";

import { useState } from "react";
import type { IntegrationTestResultDto } from "@find/contracts";
import { Badge, Button } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api } from "@/lib/client-api";

/** Safe connection test (database ping, storage probe, test e-mail to the acting admin, media provider). */
export function IntegrationTest({ locale, id }: { locale: Locale; id: string }) {
  const t = getDictionary(locale);
  const [r, setR] = useState<IntegrationTestResultDto | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="f-inline">
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            setR(await api.post<IntegrationTestResultDto>(`/api/v1/admin/system/integrations/${id}/test`, {}));
          } finally {
            setBusy(false);
          }
        }}
      >
        {t.adm.integrations.test}
      </Button>
      {r ? (
        <Badge tone={r.ok ? "positive" : "negative"}>
          {r.ok ? t.adm.integrations.testOk : t.adm.integrations.testFail} · <bdi>{r.code}</bdi> · <bdi>{r.latencyMs} ms</bdi>
        </Badge>
      ) : null}
    </div>
  );
}
