/**
 * Media credential scoping, verified with the provider SDK's own token verifier (no server needed):
 * viewers can never publish, publishers only camera + microphone, tokens are short-lived and bound
 * to one room. This does NOT test a live media connection (see LIVE_AUCTION_TEST_REPORT.md).
 */
import { TokenVerifier } from "livekit-server-sdk";
import { describe, expect, it } from "vitest";
import { DisabledMediaProvider, LiveKitMediaProvider, MediaProviderUnavailable, mediaIdentity, PUBLISHER_PREFIX, VIEWER_PREFIX } from "./media-provider.js";

const cfg = { livekitUrl: "http://127.0.0.1:7880", livekitPublicUrl: "ws://127.0.0.1:7880", livekitApiKey: "unit-test-key", livekitApiSecret: "unit-test-secret-that-is-long-enough-123", ingressEnabled: false, recordingEnabled: false };
const verifier = new TokenVerifier(cfg.livekitApiKey, cfg.livekitApiSecret);

describe("LiveKit media credentials", () => {
  const provider = new LiveKitMediaProvider(cfg);

  it("viewer tokens subscribe only: no media, data or admin rights", async () => {
    const t = await provider.issueToken({ roomName: "test-room-1", identity: `${VIEWER_PREFIX}abc`, displayName: "viewer", canPublish: false, ttlSeconds: 600 });
    const claims = await verifier.verify(t.token);
    expect(claims.video).toMatchObject({ room: "test-room-1", roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false, roomAdmin: false, roomCreate: false, roomRecord: false, hidden: true });
    expect(claims.video?.canPublishSources ?? []).toEqual([]);
    expect(claims.sub).toBe(`${VIEWER_PREFIX}abc`);
    expect((claims.exp ?? 0) - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(600);
    expect(t.url).toBe("ws://127.0.0.1:7880");
  });

  it("publisher tokens publish camera + microphone only, in one room", async () => {
    const t = await provider.issueToken({ roomName: "test-room-1", identity: `${PUBLISHER_PREFIX}x`, displayName: "Auctioneer", canPublish: true, ttlSeconds: 900 });
    const claims = await verifier.verify(t.token);
    expect(claims.video).toMatchObject({ room: "test-room-1", canPublish: true, canPublishData: false, roomAdmin: false });
    expect(claims.video?.canPublishSources).toEqual(expect.arrayContaining(["camera", "microphone"]));
    expect(claims.video?.canPublishSources).toHaveLength(2);
  });

  it("a token signed with another secret is rejected", async () => {
    const other = new LiveKitMediaProvider({ ...cfg, livekitApiSecret: "another-secret-that-is-long-enough-xyz" });
    const t = await other.issueToken({ roomName: "r", identity: "view_1", displayName: "v", canPublish: false, ttlSeconds: 60 });
    await expect(verifier.verify(t.token)).rejects.toThrow();
  });

  it("invalid webhook signatures are refused", async () => {
    expect(await provider.verifyWebhook('{"event":"room_started"}', undefined)).toBeNull();
    expect(await provider.verifyWebhook('{"event":"room_started"}', "Bearer forged")).toBeNull();
  });

  it("identities are deterministic, prefixed by role and contain no personal data", () => {
    const a = mediaIdentity(PUBLISHER_PREFIX, "user-1", "salt");
    expect(a).toBe(mediaIdentity(PUBLISHER_PREFIX, "user-1", "salt"));
    expect(a).not.toBe(mediaIdentity(PUBLISHER_PREFIX, "user-1", "other-salt"));
    expect(a).toMatch(/^pub_[0-9a-f]{24}$/);
  });
});

describe("disabled provider", () => {
  it("never pretends a stream exists", async () => {
    const p = new DisabledMediaProvider();
    expect(p.available).toBe(false);
    await expect(p.issueToken()).rejects.toBeInstanceOf(MediaProviderUnavailable);
    await expect(p.createRoom()).rejects.toBeInstanceOf(MediaProviderUnavailable);
    expect(await p.roomState()).toEqual({ exists: false, participants: [], viewerCount: 0 });
  });
});
