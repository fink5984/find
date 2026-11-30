import type { Locale } from "@/i18n/config";

/**
 * Central place for the origins of the two independent interfaces (Phase 04.6):
 * the public marketplace and the management system. Both are served by this Next.js app today,
 * the management system under the `/{locale}/management` route segment.
 *
 * Deployment-time configuration (server-side env, read at request time):
 * - PUBLIC_SITE_ORIGIN      absolute origin of the public site, e.g. https://find.example.com
 * - MANAGEMENT_ORIGIN       absolute origin of the management system, e.g. https://manage.find.example.com
 *                           (unset = same origin as the public site, path-based)
 *
 * When MANAGEMENT_ORIGIN points at a dedicated host, `src/proxy.ts` rewrites that host's
 * `/{locale}/...` requests onto the `/{locale}/management/...` routes, so links inside the
 * management system work unchanged on either deployment. Nothing else hard-codes an origin.
 */

/** The route segment that hosts the management system inside this app. */
export const MANAGEMENT_SEGMENT = "management";

function origin(value: string | undefined): string {
  const v = (value ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^/\s]+$/i.test(v) ? v : "";
}

export function publicSiteOrigin(): string {
  return origin(process.env.PUBLIC_SITE_ORIGIN);
}

export function managementOrigin(): string {
  return origin(process.env.MANAGEMENT_ORIGIN);
}

/** Host name of a dedicated management deployment, or null when path-based. */
export function managementHost(): string | null {
  const o = managementOrigin();
  if (!o) return null;
  try {
    return new URL(o).host.toLowerCase();
  } catch {
    return null;
  }
}

/** Entry URL of the management system (absolute when it lives on its own origin). */
export function managementEntryUrl(locale: Locale): string {
  return `${managementOrigin()}/${locale}/${MANAGEMENT_SEGMENT}`;
}

/** URL of a public page, absolute when the public site lives on another origin than the caller. */
export function publicUrl(path: string): string {
  return `${managementOrigin() ? publicSiteOrigin() : ""}${path}`;
}

/** True for a management path (`/he/management`, `/en/management/...`). */
export function isManagementPath(path: string): boolean {
  return /^\/(he|en)\/management(\/|$|\?)/.test(path);
}
