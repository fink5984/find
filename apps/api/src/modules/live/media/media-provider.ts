/**
 * Streaming provider abstraction (package 04). The application is coupled to this interface,
 * not to a vendor: LiveKit (WebRTC SFU, self-hosted or LiveKit Cloud) is the first implementation;
 * `DisabledMediaProvider` is used when no provider is configured and never pretends a stream exists.
 *
 * Secrets (API secret, stream keys) stay inside the API: tokens are signed here and returned only
 * to authorised callers; nothing here is logged.
 */
import { createHash } from "node:crypto";
import { AccessToken, EgressClient, EncodedFileOutput, EncodedFileType, IngressClient, IngressInput, RoomServiceClient, TrackSource, WebhookReceiver } from "livekit-server-sdk";
import type { LiveConfig } from "../../../config/app-config.js";

export interface MediaGrant {
  roomName: string;
  /** Stable, non-personal participant identity (never an e-mail). */
  identity: string;
  displayName: string;
  canPublish: boolean;
  ttlSeconds: number;
  /** Optional JSON metadata visible to other participants (no personal data). */
  metadata?: string;
}

export interface IssuedToken {
  token: string;
  url: string;
  expiresAt: Date;
}

export interface ParticipantState {
  identity: string;
  isPublisher: boolean;
  publishedTracks: number;
  audioTracks: number;
  videoTracks: number;
}

export interface RoomState {
  exists: boolean;
  participants: ParticipantState[];
  /** Subscribers (non-publishers) reported by the provider. */
  viewerCount: number;
}

export interface IngressInfoResult {
  ingressId: string;
  url: string;
  streamKey: string;
  inputType: "RTMP" | "WHIP";
  status: string;
}

export interface ProviderWebhook {
  event: string;
  roomName: string | null;
  participantIdentity: string | null;
  trackKind: "audio" | "video" | null;
  ingressId: string | null;
  egressId: string | null;
  egressStatus: string | null;
  createdAt: number | null;
}

export class MediaProviderUnavailable extends Error {
  constructor(readonly reason: "NOT_CONFIGURED" | "INGRESS_NOT_CONFIGURED" | "RECORDING_NOT_CONFIGURED" | "PROVIDER_ERROR") {
    super(reason);
    this.name = "MediaProviderUnavailable";
  }
}

export interface MediaProvider {
  readonly name: "livekit" | "disabled";
  readonly available: boolean;
  readonly ingressAvailable: boolean;
  readonly recordingAvailable: boolean;
  /** Create (or ensure) a broadcast room. */
  createRoom(roomName: string): Promise<void>;
  /** Close the room and disconnect everyone. */
  closeRoom(roomName: string): Promise<void>;
  issueToken(grant: MediaGrant): Promise<IssuedToken>;
  roomState(roomName: string): Promise<RoomState>;
  /** Disconnect a participant (unauthorised publisher, revoked access). */
  removeParticipant(roomName: string, identity: string): Promise<void>;
  createIngress(roomName: string, identity: string, input: "RTMP" | "WHIP"): Promise<IngressInfoResult>;
  getIngress(ingressId: string): Promise<IngressInfoResult | null>;
  deleteIngress(ingressId: string): Promise<void>;
  startRecording(roomName: string, filepath: string): Promise<{ egressId: string }>;
  stopRecording(egressId: string): Promise<void>;
  /** Verifies a provider webhook signature and normalises the event; null when invalid. */
  verifyWebhook(rawBody: string, authHeader: string | undefined): Promise<ProviderWebhook | null>;
}

/** Media identity prefixes: the role is part of the identity, so a viewer can never pose as a publisher. */
export const PUBLISHER_PREFIX = "pub_";
export const VIEWER_PREFIX = "view_";

/** A deterministic, non-reversible identity for a user (no e-mail, no internal id in the clear). */
export function mediaIdentity(prefix: string, subject: string, salt: string): string {
  return prefix + createHash("sha256").update(`${salt}:${subject}`).digest("hex").slice(0, 24);
}

export class DisabledMediaProvider implements MediaProvider {
  readonly name = "disabled" as const;
  readonly available = false;
  readonly ingressAvailable = false;
  readonly recordingAvailable = false;
  createRoom(): Promise<void> {
    return Promise.reject(new MediaProviderUnavailable("NOT_CONFIGURED"));
  }
  closeRoom(): Promise<void> {
    return Promise.resolve();
  }
  issueToken(): Promise<IssuedToken> {
    return Promise.reject(new MediaProviderUnavailable("NOT_CONFIGURED"));
  }
  roomState(): Promise<RoomState> {
    return Promise.resolve({ exists: false, participants: [], viewerCount: 0 });
  }
  removeParticipant(): Promise<void> {
    return Promise.resolve();
  }
  createIngress(): Promise<IngressInfoResult> {
    return Promise.reject(new MediaProviderUnavailable("NOT_CONFIGURED"));
  }
  getIngress(): Promise<IngressInfoResult | null> {
    return Promise.resolve(null);
  }
  deleteIngress(): Promise<void> {
    return Promise.resolve();
  }
  startRecording(): Promise<{ egressId: string }> {
    return Promise.reject(new MediaProviderUnavailable("NOT_CONFIGURED"));
  }
  stopRecording(): Promise<void> {
    return Promise.resolve();
  }
  verifyWebhook(): Promise<ProviderWebhook | null> {
    return Promise.resolve(null);
  }
}

export class LiveKitMediaProvider implements MediaProvider {
  readonly name = "livekit" as const;
  readonly available = true;
  private readonly rooms: RoomServiceClient;
  private readonly ingress: IngressClient;
  private readonly egress: EgressClient;
  private readonly webhooks: WebhookReceiver;

  constructor(private readonly cfg: Pick<LiveConfig, "livekitUrl" | "livekitPublicUrl" | "livekitApiKey" | "livekitApiSecret" | "ingressEnabled" | "recordingEnabled">) {
    const url = cfg.livekitUrl!;
    this.rooms = new RoomServiceClient(url, cfg.livekitApiKey!, cfg.livekitApiSecret!);
    this.ingress = new IngressClient(url, cfg.livekitApiKey!, cfg.livekitApiSecret!);
    this.egress = new EgressClient(url, cfg.livekitApiKey!, cfg.livekitApiSecret!);
    this.webhooks = new WebhookReceiver(cfg.livekitApiKey!, cfg.livekitApiSecret!);
  }

  get ingressAvailable(): boolean {
    return this.cfg.ingressEnabled;
  }

  get recordingAvailable(): boolean {
    return this.cfg.recordingEnabled;
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch {
      // Provider errors may contain request details: never propagate their text.
      throw new MediaProviderUnavailable("PROVIDER_ERROR");
    }
  }

  async createRoom(roomName: string): Promise<void> {
    // Rooms are closed shortly after the last participant leaves; the broadcast session keeps
    // the authoritative lifecycle, so re-creating an emptied room is harmless.
    await this.call(() => this.rooms.createRoom({ name: roomName, emptyTimeout: 600, departureTimeout: 60, maxParticipants: 0 }));
  }

  async closeRoom(roomName: string): Promise<void> {
    await this.rooms.deleteRoom(roomName).catch(() => undefined);
  }

  async issueToken(grant: MediaGrant): Promise<IssuedToken> {
    const at = new AccessToken(this.cfg.livekitApiKey!, this.cfg.livekitApiSecret!, { identity: grant.identity, name: grant.displayName, ttl: grant.ttlSeconds, metadata: grant.metadata });
    at.addGrant({
      room: grant.roomName,
      roomJoin: true,
      canSubscribe: true,
      canPublish: grant.canPublish,
      // Viewers can neither publish media nor data; publishers only camera + microphone.
      canPublishData: false,
      canPublishSources: grant.canPublish ? [TrackSource.CAMERA, TrackSource.MICROPHONE] : [],
      canUpdateOwnMetadata: false,
      roomAdmin: false,
      roomCreate: false,
      roomRecord: false,
      hidden: !grant.canPublish,
    });
    const token = await at.toJwt();
    return { token, url: this.cfg.livekitPublicUrl!, expiresAt: new Date(Date.now() + grant.ttlSeconds * 1000) };
  }

  async roomState(roomName: string): Promise<RoomState> {
    const list = await this.call(() => this.rooms.listRooms([roomName]));
    if (!list.length) return { exists: false, participants: [], viewerCount: 0 };
    const participants = await this.call(() => this.rooms.listParticipants(roomName));
    const mapped = participants.map((p): ParticipantState => {
      const tracks = p.tracks ?? [];
      // TrackType: AUDIO = 0, VIDEO = 1 (protobuf enum values).
      const audio = tracks.filter((t) => Number(t.type) === 0).length;
      const video = tracks.filter((t) => Number(t.type) === 1).length;
      return { identity: p.identity, isPublisher: p.identity.startsWith(PUBLISHER_PREFIX) || p.identity.startsWith("ingress_"), publishedTracks: tracks.length, audioTracks: audio, videoTracks: video };
    });
    return { exists: true, participants: mapped, viewerCount: mapped.filter((p) => !p.isPublisher).length };
  }

  async removeParticipant(roomName: string, identity: string): Promise<void> {
    await this.rooms.removeParticipant(roomName, identity).catch(() => undefined);
  }

  async createIngress(roomName: string, identity: string, input: "RTMP" | "WHIP"): Promise<IngressInfoResult> {
    if (!this.cfg.ingressEnabled) throw new MediaProviderUnavailable("INGRESS_NOT_CONFIGURED");
    const info = await this.call(() => this.ingress.createIngress(input === "RTMP" ? IngressInput.RTMP_INPUT : IngressInput.WHIP_INPUT, { name: roomName, roomName, participantIdentity: identity, participantName: "Broadcast (OBS)" }));
    return { ingressId: info.ingressId, url: info.url, streamKey: info.streamKey, inputType: input, status: String(info.state?.status ?? "UNKNOWN") };
  }

  async getIngress(ingressId: string): Promise<IngressInfoResult | null> {
    if (!this.cfg.ingressEnabled) return null;
    const list = await this.call(() => this.ingress.listIngress({ ingressId }));
    const info = list[0];
    if (!info) return null;
    return { ingressId: info.ingressId, url: info.url, streamKey: info.streamKey, inputType: Number(info.inputType) === IngressInput.WHIP_INPUT ? "WHIP" : "RTMP", status: String(info.state?.status ?? "UNKNOWN") };
  }

  async deleteIngress(ingressId: string): Promise<void> {
    if (!this.cfg.ingressEnabled) return;
    await this.ingress.deleteIngress(ingressId).catch(() => undefined);
  }

  async startRecording(roomName: string, filepath: string): Promise<{ egressId: string }> {
    if (!this.cfg.recordingEnabled) throw new MediaProviderUnavailable("RECORDING_NOT_CONFIGURED");
    const info = await this.call(() => this.egress.startRoomCompositeEgress(roomName, { file: new EncodedFileOutput({ fileType: EncodedFileType.MP4, filepath }) }, { layout: "speaker" }));
    return { egressId: info.egressId };
  }

  async stopRecording(egressId: string): Promise<void> {
    if (!this.cfg.recordingEnabled) return;
    await this.egress.stopEgress(egressId).catch(() => undefined);
  }

  async verifyWebhook(rawBody: string, authHeader: string | undefined): Promise<ProviderWebhook | null> {
    if (!authHeader) return null;
    try {
      const e = await this.webhooks.receive(rawBody, authHeader);
      const kind = e.track ? (Number(e.track.type) === 0 ? "audio" : Number(e.track.type) === 1 ? "video" : null) : null;
      return {
        event: e.event,
        roomName: e.room?.name ?? null,
        participantIdentity: e.participant?.identity ?? null,
        trackKind: kind,
        ingressId: e.ingressInfo?.ingressId ?? null,
        egressId: e.egressInfo?.egressId ?? null,
        egressStatus: e.egressInfo ? String(e.egressInfo.status) : null,
        createdAt: e.createdAt ? Number(e.createdAt) : null,
      };
    } catch {
      return null;
    }
  }
}

export const MEDIA_PROVIDER = Symbol("MEDIA_PROVIDER");

export function createMediaProvider(cfg: LiveConfig): MediaProvider {
  return cfg.provider === "livekit" ? new LiveKitMediaProvider(cfg) : new DisabledMediaProvider();
}
