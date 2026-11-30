import { describe, expect, it, vi } from "vitest";
import { assertAllowedUrl, guardedLookup, isPublicAddress, safeGet, SafeHttpError, withRetry } from "./safe-http.js";

describe("SSRF: address validation", () => {
  it.each([
    "10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.5.4", "172.31.255.255", "192.168.1.1", "100.64.1.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.5",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.1.2.3", "64:ff9b::7f00:1", "2001:db8::1",
  ])("blocks %s", (ip) => expect(isPublicAddress(ip)).toBe(false));

  it.each(["8.8.8.8", "151.101.1.1", "2606:4700::1111", "::ffff:8.8.8.8", "172.32.0.1"])("allows public %s", (ip) => expect(isPublicAddress(ip)).toBe(true));

  it("rejects non-IP input", () => expect(isPublicAddress("localhost")).toBe(false));
});

describe("SSRF: URL allow-list", () => {
  const hosts = ["img.example.com"];
  it("accepts only https on approved hosts and the default port", () => {
    expect(assertAllowedUrl("https://img.example.com/a.jpg", hosts).hostname).toBe("img.example.com");
    for (const bad of [
      "http://img.example.com/a.jpg",
      "https://evil.example.com/a.jpg",
      "https://img.example.com.evil.com/a.jpg",
      "https://user:pw@img.example.com/a.jpg",
      "https://img.example.com:8443/a.jpg",
      "https://127.0.0.1/a.jpg",
      "https://[::1]/a.jpg",
      "file:///etc/passwd",
      "not a url",
    ]) {
      expect(() => assertAllowedUrl(bad, hosts), bad).toThrow(SafeHttpError);
    }
  });

  it("validates the resolved address at connect time (DNS rebinding guard)", async () => {
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => guardedLookup("localhost", {}, (e) => resolve(e)));
    expect(err?.code).toBe("EADDR_BLOCKED");
    // An allow-listed name that resolves to loopback is refused before any request is sent.
    await expect(safeGet("https://localhost/x", { allowedHosts: ["localhost"], maxBytes: 1000, timeoutMs: 5000 })).rejects.toMatchObject({ code: "ADDRESS_BLOCKED" });
  });
});

describe("retries with exponential backoff", () => {
  const retryable = () => new SafeHttpError("HTTP_503", "busy", { status: 503, retryable: true });

  it("retries temporary failures and then succeeds", async () => {
    const sleep = vi.fn(async () => undefined);
    let calls = 0;
    const result = await withRetry(async () => {
      calls++;
      if (calls < 3) throw retryable();
      return "ok";
    }, { maxAttempts: 5, baseDelayMs: 100, sleep });
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    const [first, second] = sleep.mock.calls.map((c) => (c as unknown as [number])[0]);
    expect(first).toBeGreaterThanOrEqual(50);
    expect(second).toBeGreaterThanOrEqual(100); // grows exponentially
  });

  it("honours Retry-After and stops at maxAttempts", async () => {
    const sleep = vi.fn(async () => undefined);
    await expect(
      withRetry(async () => {
        throw new SafeHttpError("HTTP_429", "slow down", { status: 429, retryable: true, retryAfterMs: 7000 });
      }, { maxAttempts: 3, sleep }),
    ).rejects.toMatchObject({ code: "HTTP_429" });
    expect(sleep).toHaveBeenCalledTimes(2);
    expect((sleep.mock.calls[0] as unknown as [number])[0]).toBeGreaterThanOrEqual(7000);
  });

  it("does not retry permanent errors", async () => {
    let calls = 0;
    await expect(
      withRetry(async () => {
        calls++;
        throw new SafeHttpError("URL_HOST_NOT_ALLOWED", "no");
      }, { maxAttempts: 5, sleep: async () => undefined }),
    ).rejects.toBeInstanceOf(SafeHttpError);
    expect(calls).toBe(1);
  });
});
