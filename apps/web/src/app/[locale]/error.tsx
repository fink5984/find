"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect } from "react";
import { Button, buttonClass, ErrorState } from "@find/ui";
import { getDictionary, isLocale } from "@/i18n";

/** Error boundary for all public pages (e.g. API unavailable). Never shows internals. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const params = useParams<{ locale: string }>();
  const locale = isLocale(params?.locale ?? "") ? (params.locale as "he" | "en") : "he";
  const t = getDictionary(locale);

  useEffect(() => {
    // The digest correlates with the server log; the message itself is not displayed.
    console.error("page_error", error.digest ?? "");
  }, [error]);

  return (
    <div style={{ paddingBlock: 40 }}>
      <ErrorState
        title={t.errors.errorTitle}
        actions={
          <>
            <Button onClick={reset}>{t.common.retry}</Button>
            <Link href={`/${locale}`} className={buttonClass({ variant: "outline" })}>
              {t.common.backHome}
            </Link>
          </>
        }
      >
        {t.errors.errorBody}
      </ErrorState>
    </div>
  );
}
