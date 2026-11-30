"use client";

import { useParams } from "next/navigation";
import { LotGridSkeleton, Skeleton } from "@find/ui";
import { getDictionary, isLocale } from "@/i18n";

/** Route-level loading state (streamed while server components fetch). */
export default function RouteLoading() {
  const params = useParams<{ locale: string }>();
  const t = getDictionary(isLocale(params?.locale ?? "") ? (params.locale as "he" | "en") : "he");
  return (
    <div style={{ paddingBlock: 24 }}>
      <Skeleton width="40%" height={34} />
      <div style={{ blockSize: 12 }} />
      <Skeleton width="25%" height={14} />
      <div style={{ blockSize: 28 }} />
      <LotGridSkeleton label={t.a11y.loading} />
    </div>
  );
}
