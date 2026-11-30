import { NextResponse, type NextRequest } from "next/server";

/**
 * Edge guard (Next.js 16 "proxy", formerly middleware): rejects paths with malformed
 * percent-escapes with 400 instead of letting routing fail with a 500.
 */
export function proxy(request: NextRequest): NextResponse {
  try {
    decodeURIComponent(request.nextUrl.pathname);
  } catch {
    return new NextResponse("Bad Request", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  return NextResponse.next();
}

export const config = {
  // /api is excluded: proxying must stream request bodies (uploads) untouched.
  matcher: ["/((?!_next/|api/|media/|icon.svg).*)"],
};
