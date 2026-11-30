import { proxyToApi } from "@/lib/proxy-to-api";

/** Same-origin proxy for /api/v1/*, /api/auth/* and /api/docs* (see lib/proxy-to-api.ts). */
export const dynamic = "force-dynamic";

const handler = (request: Request) => proxyToApi(request, "/api/");

export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE, handler as HEAD, handler as OPTIONS };
