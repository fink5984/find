import { redirect } from "next/navigation";
import type { MeDto } from "@find/contracts";
import type { Locale } from "@/i18n/config";
import { ApiRequestError, authedGet } from "./api";

/** The signed-in user (via the API session check), or null. */
export async function getMe(): Promise<MeDto | null> {
  try {
    return await authedGet<MeDto>("/me");
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 401) return null;
    throw error;
  }
}

/** Requires a session; otherwise redirects to sign-in and back here afterwards. */
export async function requireMe(locale: Locale, next: string): Promise<MeDto> {
  const me = await getMe();
  if (!me) redirect(`/${locale}/login?next=${encodeURIComponent(next)}`);
  return me;
}
