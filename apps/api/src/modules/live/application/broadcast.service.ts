/**
 * Broadcast lifecycle (package 04), independent of auction execution:
 *   - persisted in broadcast_session; a broadcaster disconnect never touches auction state,
 *   - LIVE only when the provider reports the authorised publisher with a published track,
 *   - publisher tokens only for staff with live.broadcast; viewer tokens can never publish,
 *   - OBS ingress credentials only for live.ingress, fetched from the provider on demand (never stored),
 *   - the house's broadcast-failure policy is explicit, delayed by a grace period and audited.
 */
import { randomBytes } from "node:crypto";
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import type { IngressInfoDto, MediaTokenDto } from "@find/contracts";
import { ApiException, conflict, notFound } from "../../../common/errors.js";
import { JsonLogger } from "../../../common/logger.js";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";
import { PrismaService } from "../../../database/prisma.service.js";
import type { Actor } from "../../identity/guards.js";
import { AuctionEngineService } from "../../auction-engine/application/engine.service.js";
import { uuidv7 } from "../../auction-engine/infrastructure/ids.js";
import type { Tx } from "../../auction-engine/infrastructure/engine.repository.js";
import { type BroadcastStatusValue, broadcastFromClient, broadcastFromProvider } from "../domain/live-domain.js";
import { appendLiveEvent, lockSession } from "../infrastructure/live.repository.js";
import { MEDIA_PROVIDER, type MediaProvider, MediaProviderUnavailable, mediaIdentity, PUBLISHER_PREFIX, VIEWER_PREFIX } from "../media/media-provider.js";
import type { SessionInfo } from "./live-queries.service.js";

interface BroadcastRow {
  id: string;
  session_id: string;
  house_id: string;
  room_name: string;
  status: BroadcastStatusValue;
  publisher_mode: "BROWSER" | "INGRESS";
  publisher_user_id: string | null;
  ingress_id: string | null;
  last_status_at: Date;
  version: number;
}

/** Seconds a broadcast must stay unavailable before an automatic PAUSE_AUCTION policy acts. */
export const BROADCAST_POLICY_GRACE_SECONDS = 20;

function unavailable(e: unknown): never {
  if (e instanceof MediaProviderUnavailable) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE", `MEDIA_${e.reason}`, [{ field: "media", issue: e.reason }]);
  throw e;
}

@Injectable()
export class BroadcastService {
  /** Provider-reported viewer counts (measured, per session), refreshed by reconcile(). */
  private readonly viewers = new Map<string, { count: number; at: number }>();
  viewerTokensIssued = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: AuctionEngineService,
    private readonly logger: JsonLogger,
    @Inject(MEDIA_PROVIDER) readonly media: MediaProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  measuredViewers(sessionId: string): number | null {
    if (!this.media.available) return null;
    const v = this.viewers.get(sessionId);
    return v && Date.now() - v.at < 60_000 ? v.count : null;
  }

  private publisherIdentity(userId: string): string {
    return mediaIdentity(PUBLISHER_PREFIX, userId, this.config.authSecret);
  }

  private async active(db: { $queryRaw: Tx["$queryRaw"] }, sessionId: string): Promise<BroadcastRow | null> {
    const rows = await (db as Tx).$queryRaw<BroadcastRow[]>`
      SELECT id, session_id, house_id, room_name, status::text AS status, publisher_mode::text AS publisher_mode, publisher_user_id, ingress_id, last_status_at, version
        FROM broadcast_session WHERE session_id = ${sessionId}::uuid AND status <> 'BROADCAST_ENDED' ORDER BY created_at DESC LIMIT 1`;
    return rows[0] ?? null;
  }

  /** Status transition + public session event (caller holds the session lock). */
  private async setStatus(tx: Tx, s: { id: string; house_id: string }, b: BroadcastRow, next: BroadcastStatusValue, actorUserId: string | null, extra: Record<string, unknown> = {}): Promise<void> {
    if (next === b.status) return;
    await tx.$executeRaw`
      UPDATE broadcast_session SET status = ${next}::broadcast_status, last_status_at = now(), version = version + 1,
             started_at = CASE WHEN ${next} = 'LIVE' AND started_at IS NULL THEN now() ELSE started_at END,
             ended_at = CASE WHEN ${next} = 'BROADCAST_ENDED' THEN now() ELSE ended_at END
       WHERE id = ${b.id}::uuid`;
    await appendLiveEvent(tx, s, "BroadcastStatusChanged", "PUBLIC", actorUserId, { status: next, previous: b.status, ...extra });
  }

  async lifecycle(s: SessionInfo, actor: Actor, action: "START" | "STOP" | "PAUSE" | "RESUME"): Promise<void> {
    if (action === "START") {
      if (!this.media.available) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE", "MEDIA_NOT_CONFIGURED", [{ field: "media", issue: "NOT_CONFIGURED" }]);
      if (s.status === "COMPLETED" || s.status === "CANCELLED") throw conflict("LIVE_SESSION_ENDED");
      const existing = await this.active(this.prisma.client, s.id);
      if (existing) return;
      const n = await this.prisma.client.broadcastSession.count({ where: { sessionId: s.id } });
      // Environment prefix keeps development rooms apart from production rooms on a shared provider.
      const roomName = `${this.config.live.roomPrefix}-${s.id}-${n + 1}`;
      await this.media.createRoom(roomName).catch(unavailable);
      await this.prisma.client.$transaction(async (tx) => {
        await lockSession(tx as Tx, s.id, "UPDATE");
        if (await this.active(tx as Tx, s.id)) return;
        await tx.broadcastSession.create({ data: { id: uuidv7(), sessionId: s.id, houseId: s.houseId, provider: this.media.name, roomName, status: "CONNECTING" } });
        await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "BroadcastStatusChanged", "PUBLIC", actor.userId, { status: "CONNECTING", previous: "OFFLINE" });
      });
      return;
    }
    let room: string | null = null;
    let ingress: string | null = null;
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      const b = await this.active(tx as Tx, s.id);
      if (!b) throw notFound("Broadcast");
      const next: BroadcastStatusValue = action === "STOP" ? "BROADCAST_ENDED" : action === "PAUSE" ? "BROADCAST_PAUSED" : "CONNECTING";
      if (action === "RESUME" && b.status !== "BROADCAST_PAUSED") return;
      await this.setStatus(tx as Tx, { id: s.id, house_id: s.houseId }, b, next, actor.userId);
      if (action === "STOP") {
        room = b.room_name;
        ingress = b.ingress_id;
        await tx.$executeRaw`UPDATE broadcast_recording SET status = 'STOPPED', ended_at = now() WHERE broadcast_id = ${b.id}::uuid AND status IN ('REQUESTED', 'ACTIVE')`;
      }
    });
    if (room) {
      if (ingress) await this.media.deleteIngress(ingress);
      await this.media.closeRoom(room);
    }
    if (action === "RESUME" || action === "PAUSE") void this.reconcileSession(s.id).catch(() => undefined);
  }

  /** Publisher credentials: authorised broadcasting staff only; one publisher at a time. */
  async publisherToken(s: SessionInfo, actor: Actor, takeover: boolean): Promise<MediaTokenDto> {
    if (!this.media.available) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE", "MEDIA_NOT_CONFIGURED");
    const b = await this.active(this.prisma.client, s.id);
    if (!b) throw conflict("BROADCAST_NOT_STARTED");
    if (b.publisher_mode === "INGRESS" && b.ingress_id) throw conflict("INGRESS_PUBLISHER_ACTIVE");
    const identity = this.publisherIdentity(actor.userId);
    if (b.publisher_user_id && b.publisher_user_id !== actor.userId) {
      const state = await this.media.roomState(b.room_name).catch(unavailable);
      const other = this.publisherIdentity(b.publisher_user_id);
      if (state.participants.some((p) => p.identity === other)) {
        if (!takeover) throw conflict("PUBLISHER_ALREADY_CONNECTED");
        await this.media.removeParticipant(b.room_name, other);
      }
    }
    const ttl = this.config.live.publisherTokenTtlSeconds;
    const issued = await this.media.issueToken({ roomName: b.room_name, identity, displayName: "Auctioneer", canPublish: true, ttlSeconds: ttl, metadata: JSON.stringify({ role: "publisher" }) }).catch(unavailable);
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      await tx.broadcastSession.update({ where: { id: b.id }, data: { publisherUserId: actor.userId, publisherMode: "BROWSER" } });
      await tx.broadcastAccessGrant.create({ data: { id: uuidv7(), broadcastId: b.id, houseId: s.houseId, userId: actor.userId, identity, grantRole: "PUBLISHER", canPublish: true, expiresAt: issued.expiresAt } });
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "BroadcastPublisherAuthorized", "STAFF", actor.userId, { mode: "BROWSER" });
    });
    return { url: issued.url, token: issued.token, roomName: b.room_name, identity, canPublish: true, expiresAt: issued.expiresAt.toISOString() };
  }

  /** Subscribe-only credentials. Public viewers get a random identity (no tracking, no personal data). */
  async viewerToken(s: SessionInfo, kind: "PUBLIC" | "STAFF" | "DISPLAY", userId: string | null): Promise<MediaTokenDto> {
    if (!this.media.available) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE", "MEDIA_NOT_CONFIGURED");
    const b = await this.active(this.prisma.client, s.id);
    if (!b || b.status === "BROADCAST_ENDED") throw conflict("BROADCAST_NOT_ACTIVE");
    const identity = kind === "PUBLIC" ? `${VIEWER_PREFIX}${randomBytes(12).toString("hex")}` : mediaIdentity(VIEWER_PREFIX, `${kind}:${userId ?? "display"}:${randomBytes(4).toString("hex")}`, this.config.authSecret);
    const ttl = this.config.live.viewerTokenTtlSeconds;
    const issued = await this.media.issueToken({ roomName: b.room_name, identity, displayName: "viewer", canPublish: false, ttlSeconds: ttl }).catch(unavailable);
    if (kind !== "PUBLIC") {
      await this.prisma.client.broadcastAccessGrant.create({ data: { id: uuidv7(), broadcastId: b.id, houseId: s.houseId, userId, identity, grantRole: kind === "STAFF" ? "STAFF_VIEWER" : "DISPLAY", canPublish: false, expiresAt: issued.expiresAt } });
    }
    this.viewerTokensIssued += 1;
    return { url: issued.url, token: issued.token, roomName: b.room_name, identity, canPublish: false, expiresAt: issued.expiresAt.toISOString() };
  }

  /** Publisher-side reports (CONNECTING / RECONNECTING / PAUSED). Never sets LIVE. */
  async report(s: SessionInfo, actor: Actor, reported: "CONNECTING" | "RECONNECTING" | "BROADCAST_PAUSED"): Promise<void> {
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      const b = await this.active(tx as Tx, s.id);
      if (!b) return;
      const next = broadcastFromClient(b.status, reported);
      if (next) await this.setStatus(tx as Tx, { id: s.id, house_id: s.houseId }, b, next, actor.userId, { reportedBy: "publisher" });
    });
    void this.reconcileSession(s.id).catch(() => undefined);
  }

  /**
   * Reconciles the persisted status with what the provider actually reports; removes any
   * participant publishing without authorisation. Idempotent; safe on every instance.
   */
  async reconcileSession(sessionId: string): Promise<void> {
    if (!this.media.available) return;
    const b = await this.active(this.prisma.client, sessionId);
    if (!b) return;
    let state;
    try {
      state = await this.media.roomState(b.room_name);
    } catch {
      return; // provider unreachable: keep the last known status, health shows the error
    }
    const allowed = new Set<string>();
    if (b.publisher_user_id) allowed.add(this.publisherIdentity(b.publisher_user_id));
    const ingressIdentity = b.ingress_id ? `ingress_${b.session_id}` : null;
    if (ingressIdentity) allowed.add(ingressIdentity);
    for (const p of state.participants) {
      if (p.publishedTracks > 0 && !allowed.has(p.identity)) {
        await this.media.removeParticipant(b.room_name, p.identity);
        this.logger.event("warn", "broadcast_unauthorized_publisher_removed", { sessionId });
      }
    }
    const publisher = state.participants.find((p) => allowed.has(p.identity));
    this.viewers.set(sessionId, { count: state.viewerCount, at: Date.now() });
    await this.sampleUsage(b, state.viewerCount, Boolean(publisher)).catch(() => undefined);
    const next = broadcastFromProvider(b.status, { publisherConnected: Boolean(publisher), publishedTracks: publisher?.publishedTracks ?? 0 });
    if (next === b.status) return;
    await this.prisma.client.$transaction(async (tx) => {
      const row = await lockSession(tx as Tx, sessionId, "UPDATE");
      if (!row) return;
      const fresh = await this.active(tx as Tx, sessionId);
      if (!fresh || fresh.version !== b.version) return; // changed meanwhile; next reconcile decides
      await this.setStatus(tx as Tx, { id: sessionId, house_id: row.house_id }, fresh, next, null, { source: "provider" });
    });
  }

  /**
   * Phase 04.6 usage measurement: at most one sample per broadcast every 30 s (across instances),
   * with the measured provider viewer count and publisher presence. Viewer-minutes are the sum of
   * viewer_count × interval; gaps longer than 2 minutes count as 2 minutes (never extrapolated).
   */
  private async sampleUsage(b: BroadcastRow, viewerCount: number, publisherConnected: boolean): Promise<void> {
    const last = await this.prisma.client.broadcastUsageSample.findFirst({ where: { broadcastId: b.id }, orderBy: { sampledAt: "desc" }, select: { sampledAt: true } });
    const now = Date.now();
    if (last && now - last.sampledAt.getTime() < 30_000) return;
    const interval = last ? Math.min(Math.round((now - last.sampledAt.getTime()) / 1000), 120) : 0;
    await this.prisma.client.broadcastUsageSample.create({ data: { broadcastId: b.id, houseId: b.house_id, intervalSeconds: interval, viewerCount, publisherConnected } });
  }

  async reconcileAll(): Promise<void> {
    const rows = await this.prisma.client.broadcastSession.findMany({ where: { status: { not: "BROADCAST_ENDED" } }, select: { sessionId: true }, take: 500 });
    for (const r of rows) await this.reconcileSession(r.sessionId).catch(() => undefined);
  }

  /** Verified provider webhook → reconcile that room (and recording lifecycle). */
  async webhook(rawBody: string, auth: string | undefined): Promise<boolean> {
    const e = await this.media.verifyWebhook(rawBody, auth);
    if (!e) return false;
    if (e.egressId && e.egressStatus) {
      const done = e.event === "egress_ended";
      await this.prisma.client.broadcastRecording.updateMany({ where: { providerEgressId: e.egressId }, data: done ? { status: e.egressStatus.includes("FAILED") ? "FAILED" : "COMPLETED", endedAt: new Date() } : { status: "ACTIVE" } });
    }
    if (e.roomName) {
      const b = await this.prisma.client.broadcastSession.findUnique({ where: { roomName: e.roomName }, select: { sessionId: true } });
      if (b) await this.reconcileSession(b.sessionId);
    }
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* OBS ingress and recording                                           */
  /* ------------------------------------------------------------------ */

  async createIngress(s: SessionInfo, actor: Actor, input: "RTMP" | "WHIP", confirmSwitch: boolean): Promise<IngressInfoDto> {
    const b = await this.active(this.prisma.client, s.id);
    if (!b) throw conflict("BROADCAST_NOT_STARTED");
    if (!this.media.ingressAvailable) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE", "MEDIA_INGRESS_NOT_CONFIGURED");
    if (b.publisher_mode === "BROWSER" && b.publisher_user_id && !confirmSwitch) throw conflict("SWITCH_CONFIRMATION_REQUIRED");
    if (b.ingress_id) await this.media.deleteIngress(b.ingress_id); // rotation revokes the old key
    const info = await this.media.createIngress(b.room_name, `ingress_${s.id}`, input).catch(unavailable);
    if (b.publisher_user_id) await this.media.removeParticipant(b.room_name, this.publisherIdentity(b.publisher_user_id));
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      await tx.broadcastSession.update({ where: { id: b.id }, data: { ingressId: info.ingressId, publisherMode: "INGRESS", publisherUserId: null } });
      // The audit records that a credential was issued/rotated, never the credential itself.
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, b.ingress_id ? "IngressCredentialRotated" : "IngressCredentialCreated", "STAFF", actor.userId, { inputType: input });
    });
    return { ...info };
  }

  async getIngress(s: SessionInfo): Promise<IngressInfoDto | null> {
    const b = await this.active(this.prisma.client, s.id);
    if (!b?.ingress_id) return null;
    return this.media.getIngress(b.ingress_id).catch(unavailable);
  }

  async revokeIngress(s: SessionInfo, actor: Actor): Promise<void> {
    const b = await this.active(this.prisma.client, s.id);
    if (!b?.ingress_id) throw notFound("Ingress");
    await this.media.deleteIngress(b.ingress_id);
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      await tx.broadcastSession.update({ where: { id: b.id }, data: { ingressId: null, publisherMode: "BROWSER" } });
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "IngressCredentialRevoked", "STAFF", actor.userId);
    });
  }

  async recording(s: SessionInfo, actor: Actor, action: "START" | "STOP"): Promise<{ status: string }> {
    const b = await this.active(this.prisma.client, s.id);
    if (!b) throw conflict("BROADCAST_NOT_STARTED");
    if (action === "START") {
      const { egressId } = await this.media.startRecording(b.room_name, `recordings/${s.houseId}/${b.id}/{time}.mp4`).catch(unavailable);
      await this.prisma.client.broadcastRecording.create({ data: { id: uuidv7(), broadcastId: b.id, houseId: s.houseId, providerEgressId: egressId, status: "REQUESTED", requestedByUserId: actor.userId, startedAt: new Date(), storageRef: null } });
      return { status: "REQUESTED" };
    }
    const r = await this.prisma.client.broadcastRecording.findFirst({ where: { broadcastId: b.id, status: { in: ["REQUESTED", "ACTIVE"] } }, select: { id: true, providerEgressId: true } });
    if (!r) throw notFound("Recording");
    if (r.providerEgressId) await this.media.stopRecording(r.providerEgressId);
    await this.prisma.client.broadcastRecording.update({ where: { id: r.id }, data: { status: "STOPPED", endedAt: new Date() } });
    return { status: "STOPPED" };
  }

  /**
   * Explicit, audited failure policy. Only PAUSE_AUCTION acts automatically, and only after the
   * broadcast has been unavailable for the grace period while the sale runs. Pausing is
   * reversible (RESUME); nothing financially final ever happens because of a media failure.
   */
  async applyFailurePolicies(): Promise<void> {
    const rows = await this.prisma.client.$queryRaw<{ session_id: string; house_id: string; auction_id: string; broadcast_id: string; version: number; actor: string }[]>`
      SELECT s.id AS session_id, s.house_id, s.auction_id, b.id AS broadcast_id, b.version,
             COALESCE(l.holder_user_id, s.created_by_user_id) AS actor
        FROM live_session s
        JOIN broadcast_session b ON b.session_id = s.id AND b.status IN ('RECONNECTING', 'OFFLINE') AND b.started_at IS NOT NULL
        JOIN auction a ON a.id = s.auction_id AND a.run_state = 'OPEN'
        LEFT JOIN live_operator_lease l ON l.session_id = s.id
       WHERE s.broadcast_failure_policy = 'PAUSE_AUCTION'
         AND b.last_status_at < now() - make_interval(secs => ${BROADCAST_POLICY_GRACE_SECONDS})`;
    for (const r of rows) {
      const key = `broadcast-policy-pause:${r.broadcast_id}:${r.version}`;
      const res = await this.engine.auctionCommand({ houseId: r.house_id, auctionId: r.auction_id }, r.actor, "PAUSE", key, "BROADCAST_UNAVAILABLE_POLICY", null, {
        after: async (tx) => {
          await tx.$executeRaw`UPDATE live_session SET paused_at = now() WHERE id = ${r.session_id}::uuid`;
          await appendLiveEvent(tx, { id: r.session_id, house_id: r.house_id }, "SessionPaused", "PUBLIC", null, { reason: "BROADCAST_UNAVAILABLE" });
          await appendLiveEvent(tx, { id: r.session_id, house_id: r.house_id }, "BroadcastPolicyApplied", "STAFF", null, { policy: "PAUSE_AUCTION", graceSeconds: BROADCAST_POLICY_GRACE_SECONDS });
        },
        before: async (tx) => {
          await lockSession(tx, r.session_id, "UPDATE");
        },
      });
      if (res.status === "ACCEPTED" && !res.replayed) this.logger.event("warn", "broadcast_failure_policy_paused_auction", { sessionId: r.session_id });
    }
  }
}
