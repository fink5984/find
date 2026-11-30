"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { buttonClass, EmptyState } from "@find/ui";
import { getDictionary, isLocale } from "@/i18n";

export default function NotFound() {
  const params = useParams<{ locale: string }>();
  const locale = isLocale(params?.locale ?? "") ? (params.locale as "he" | "en") : "he";
  const t = getDictionary(locale);
  return (
    <div style={{ paddingBlock: 40 }}>
      <EmptyState
        title={<span data-testid="not-found">{t.errors.notFoundTitle}</span>}
        actions={
          <>
            <Link href={`/${locale}`} className={buttonClass()}>
              {t.common.backHome}
            </Link>
            <Link href={`/${locale}/lots`} className={buttonClass({ variant: "outline" })}>
              {t.common.viewAll}
            </Link>
          </>
        }
      >
        {t.errors.notFoundBody}
      </EmptyState>
    </div>
  );
}
