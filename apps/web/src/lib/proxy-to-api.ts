/**
 * Same-origin reverse proxy to the API (docs/ARCHIVE: ADR 0007, ADR 0009).
 *
 * Implemented as Route Handlers instead of next.config `rewrites()` because rewrite
 * destinations are baked in at build time; this reads API_INTERNAL_URL per request, so one
 * build can be deployed against any API host. Bodies are streamed (uploads), every Set-Cookie
 * header is preserved (sessions) and redirects are passed through (verification links).
 */

const API_BASE = () => (process.env.API_INTERNAL_URL ?? "http://localhost:4000").replace(/\/+$/, "");

/** Hop-by-hop and recomputed headers that must not be forwarded. */
const DROP_REQUEST = new Set(["host", "connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "proxy-authorization", "proxy-connection", "content-length", "expect"]);
const DROP_RESPONSE = new Set(["connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "content-encoding", "content-length", "set-cookie"]);

export async function proxyToApi(request: Request, allowedPrefix: "/api/" | "/media/u/"): Promise<Response> {
  const url = new URL(request.url);
  // Only well-formed paths under the allowed prefix; the target host is always the API base
  // (string concatenation, so a path like "//evil" cannot change the host).
  if (!url.pathname.startsWith(allowedPrefix) || url.pathname.includes("//") || url.pathname.includes("..")) {
    return new Response("Not Found", { status: 404 });
  }
  const target = `${API_BASE()}${url.pathname}${url.search}`;

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!DROP_REQUEST.has(key.toLowerCase())) headers.set(key, value);
  });
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));

  const hasBody = !["GET", "HEAD"].includes(request.method);
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: hasBody ? request.body : undefined,
      redirect: "manual",
      cache: "no-store",
      // Closing the browser connection (e.g. an event stream) also closes the upstream request.
      signal: request.signal,
      // Required by Node's fetch to stream a request body.
      ...(hasBody ? { duplex: "half" } : {}),
    } as RequestInit);
  } catch {
    console.error(JSON.stringify({ level: "error", msg: "api_proxy_unreachable", path: url.pathname }));
    return Response.json({ error: { code: "SERVICE_UNAVAILABLE", message: "Service unavailable" } }, { status: 503 });
  }

  const out = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!DROP_RESPONSE.has(key.toLowerCase())) out.set(key, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) out.append("set-cookie", cookie);
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}
