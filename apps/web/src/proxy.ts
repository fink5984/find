import { NextResponse, type NextRequest } from "next/server";

/**
 * Edge guard (Next.js 16 "proxy", formerly middleware):
 *  - rejects paths with malformed percent-escapes with 400 instead of a routing 500;
 *  - passes the requested path to server components (`x-find-path`) so protected layouts can send
 *    the user back to the exact page after sign-in;
 *  - on a dedicated management host (MANAGEMENT_ORIGIN, Phase 04.6) maps `/{locale}/...` onto the
 *    `/{locale}/management/...` routes, so the management system can move to its own sub-domain
 *    without code changes. Public pages are not served on that host.
 */
export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  try {
    decodeURIComponent(pathname);
  } catch {
    return new NextResponse("Bad Request", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
  }

  const headers = new Headers(request.headers);
  headers.set("x-find-path", `${pathname}${search}`);

  const mgmtHost = managementHost();
  const host = (request.headers.get("host") ?? "").toLowerCase();
  if (mgmtHost && host === mgmtHost) {
    const m = /^\/(he|en)(\/.*)?$/.exec(pathname);
    if (!m) return NextResponse.redirect(new URL("/he", request.url));
    const rest = m[2] ?? "";
    if (!rest.startsWith("/management") && !/^\/(login|register|forgot-password|reset-password|invite)(\/|$)/.test(rest)) {
      const url = request.nextUrl.clone();
      url.pathname = `/${m[1]}/management${rest}`;
      return NextResponse.rewrite(url, { request: { headers } });
    }
  }
  return NextResponse.next({ request: { headers } });
}

function managementHost(): string | null {
  const v = (process.env.MANAGEMENT_ORIGIN ?? "").trim();
  if (!v) return null;
  try {
    return new URL(v).host.toLowerCase();
  } catch {
    return null;
  }
}

export const config = {
  // /api is excluded: proxying must stream request bodies (uploads) untouched.
  matcher: ["/((?!_next/|api/|media/|icon.svg).*)"],
};
