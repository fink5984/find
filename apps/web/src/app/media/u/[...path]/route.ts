import { proxyToApi } from "@/lib/proxy-to-api";

/** Validated uploaded-image derivatives served by the local storage driver (a CDN in production). */
export const dynamic = "force-dynamic";

const handler = (request: Request) => proxyToApi(request, "/media/u/");

export { handler as GET, handler as HEAD };
