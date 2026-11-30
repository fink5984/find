"use client";

/**
 * Browser-side calls to the same-origin API (/api/v1 and /api/auth through the web proxy).
 * Cookies are first-party; the API enforces every permission and checks the Origin header.
 */

export class ClientApiError extends Error {
  constructor(
    readonly status: number,
    /** Stable code for user-facing messages, e.g. "LOT_NUMBER_TAKEN". */
    readonly code: string,
    readonly details: { field: string; issue: string }[] = [],
  ) {
    super(code);
  }
}

type Body = Record<string, unknown> | unknown[] | FormData | Blob | undefined;

export async function call<T = unknown>(method: string, path: string, body?: Body): Promise<T> {
  const raw = body instanceof FormData || body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined || raw ? { accept: "application/json" } : { "content-type": "application/json", accept: "application/json" },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch {
    throw new ClientApiError(0, "network");
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data: unknown = text ? safeJson(text) : null;
  if (!res.ok) throw toError(res.status, data);
  return data as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Normalises both error shapes: our API envelope { error: { code, message, details } } (the
 * message carries the specific reason for 403/409) and the auth library's { code, message }.
 */
function toError(status: number, data: unknown): ClientApiError {
  const d = data as {
    error?: { code?: string; message?: string; details?: { field: string; issue: string }[] };
    code?: string;
    message?: string;
  } | null;
  if (d?.error) {
    const details = d.error.details ?? [];
    const specific = details[0]?.issue ?? (d.error.code === "FORBIDDEN" || d.error.code === "CONFLICT" ? d.error.message : undefined);
    return new ClientApiError(status, specific ?? d.error.code ?? "generic", details);
  }
  if (d?.message && /^[A-Z_]+$/.test(d.message)) return new ClientApiError(status, d.message);
  if (d?.code) return new ClientApiError(status, d.code);
  if (status === 429) return new ClientApiError(status, "RATE_LIMITED");
  return new ClientApiError(status, "generic");
}

export const api = {
  get: <T>(path: string) => call<T>("GET", path),
  post: <T>(path: string, body?: Body) => call<T>("POST", path, body ?? {}),
  put: <T>(path: string, body?: Body) => call<T>("PUT", path, body ?? {}),
  patch: <T>(path: string, body?: Body) => call<T>("PATCH", path, body ?? {}),
  del: <T>(path: string) => call<T>("DELETE", path),
};

/** Localised message for an error, from the dictionary's `codes` table. */
export function errorMessage(error: unknown, codes: Record<string, string>): string {
  const code = error instanceof ClientApiError ? error.code : "generic";
  return codes[code] ?? codes.generic ?? "Error";
}

/**
 * Full-page navigation after the session changes (sign-in, sign-out, accepting an invitation,
 * deactivation), so the server-rendered header and every layout re-read the session cookie.
 */
export function hardNavigate(path: string): void {
  window.location.assign(path);
}

/** Money input helpers: the UI shows major units, the API takes minor-unit strings. */
export function minorToInput(amountMinor: string | null | undefined): string {
  if (!amountMinor) return "";
  const padded = amountMinor.padStart(3, "0");
  const whole = padded.slice(0, -2).replace(/^0+(?=\d)/, "");
  const frac = padded.slice(-2);
  return frac === "00" ? whole : `${whole}.${frac}`;
}
