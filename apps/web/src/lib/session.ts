import { headers } from "next/headers";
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

/** The path (with query) of the current request, as recorded by the proxy; null if unknown. */
export async function currentPath(): Promise<string | null> {
  const p = (await headers()).get("x-find-path");
  return p && /^\/(he|en)(\/|$|\?)/.test(p) && !p.startsWith("//") ? p : null;
}

/**
 * Requires a session; otherwise redirects to sign-in and back afterwards — to the exact page that
 * was requested when known, else to `fallback`.
 */
export async function requireMe(locale: Locale, fallback: string): Promise<MeDto> {
  const me = await getMe();
  if (!me) {
    const next = (await currentPath()) ?? fallback;
    redirect(`/${locale}/login?next=${encodeURIComponent(next)}`);
  }
  return me;
}

/** True when the user may enter the management system (any house membership or a platform role). */
export function hasManagementAccess(me: MeDto): boolean {
  return me.memberships.length > 0 || me.platformRole === "SUPER_ADMIN";
}
