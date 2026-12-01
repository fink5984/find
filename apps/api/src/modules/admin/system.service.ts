/**
 * Integrations, system health and security overview (Phase 04.5).
 *
 * Infrastructure configuration (DATABASE_URL, AUTH_SECRET, SMTP_URL, S3 keys, …) lives in the
 * deployment's environment variables and is NEVER returned here: responses carry only
 * configured/not-configured flags, driver names and measured numbers. Nothing in this service can
 * change infrastructure configuration. All health values are measured on this instance; nothing is
 * fabricated (live sessions and broadcasting do not exist in this build and say so).
 */
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { AdminBroadcastsDto, ComponentStatus, IntegrationDto, IntegrationTestResultDto, SecurityOverviewDto, SystemHealthDto } from "@find/contracts";
import { invalid } from "../../common/errors.js";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { PrismaService } from "../../database/prisma.service.js";
import { EngineMetrics } from "../auction-engine/application/metrics.js";
import { OutboxDispatcher } from "../auction-engine/events/outbox.dispatcher.js";
import { RealtimeHub } from "../auction-engine/events/realtime.hub.js";
import { AuditService } from "../audit/audit.service.js";
import { LOGIN_THROTTLE } from "../identity/auth.service.js";
import { JobsService } from "../jobs/jobs.js";
import { LiveStats } from "../live/application/live-stats.js";
import { mailTemplates, MailService, MAIL_TEMPLATES } from "../mail/mail.service.js";
import { STORAGE, type StorageDriver } from "../media/storage.js";

const OUTBOX_STALE_MS = 5 * 60_000;

@Injectable()
export class SystemService {
  private readonly startedAt = new Date();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly metrics: EngineMetrics,
    private readonly outbox: OutboxDispatcher,
    private readonly hub: RealtimeHub,
    private readonly jobs: JobsService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly live: LiveStats,
    @Inject(STORAGE) private readonly storage: StorageDriver,
  ) {}

  private async dbLatency(): Promise<number | null> {
    const t = performance.now();
    try {
      await this.prisma.client.$queryRaw`SELECT 1`;
      return Math.round(performance.now() - t);
    } catch {
      return null;
    }
  }

  private async emailCounts(): Promise<{ sent: number; captured: number; failed: number; queued: number }> {
    const rows = await this.prisma.client.outboundEmail.groupBy({ by: ["status"], where: { createdAt: { gt: new Date(Date.now() - 86_400_000) } }, _count: { _all: true } });
    const n = (s: string) => rows.find((r) => r.status === s)?._count._all ?? 0;
    return { sent: n("SENT"), captured: n("CAPTURED"), failed: n("FAILED"), queued: n("QUEUED") };
  }

  private jobsStatus(): ComponentStatus {
    if (!this.config.jobsEnabled) return "DISABLED";
    const s = this.jobs.status;
    if (s.lastError) return "DEGRADED";
    if (!s.lastTickAt) return "UP"; // first tick not yet due after start
    return Date.now() - s.lastTickAt.getTime() > this.config.jobsIntervalMs * 3 ? "DEGRADED" : "UP";
  }

  async health(): Promise<SystemHealthDto> {
    const [latency, outbox, email, sessions, broadcasts] = await Promise.all([this.dbLatency(), this.outbox.health(), this.emailCounts(), this.live.sessions(false), this.live.broadcasts()]);
    const snapshot = this.metrics.snapshot();
    const failures = Object.values(snapshot.failures).reduce((x, y) => x + (y as number), 0);
    const outboxStatus: ComponentStatus = !this.config.engine.outboxEnabled ? "DISABLED" : outbox.failed > 0 || (outbox.oldestPendingAgeMs ?? 0) > OUTBOX_STALE_MS ? "DEGRADED" : "UP";
    const realtimeStatus: ComponentStatus = !this.config.engine.realtimeEnabled ? "DISABLED" : this.hub.connected ? "UP" : "DOWN";
    return {
      generatedAt: new Date().toISOString(),
      instance: { startedAt: this.startedAt.toISOString(), uptimeSeconds: Math.round(process.uptime()), nodeEnv: this.config.nodeEnv },
      database: { status: latency === null ? "DOWN" : "UP", latencyMs: latency },
      engine: { status: latency === null ? "DOWN" : failures > 0 ? "DEGRADED" : "UP", metrics: snapshot as unknown as Record<string, unknown>, unexpectedFailures: failures },
      realtime: { status: realtimeStatus, enabled: this.config.engine.realtimeEnabled, listenerConnected: this.hub.connected },
      outbox: { status: outboxStatus, enabled: this.config.engine.outboxEnabled, ...outbox },
      jobs: { status: this.jobsStatus(), enabled: this.config.jobsEnabled, intervalMs: this.config.jobsIntervalMs, lastTickAt: this.jobs.status.lastTickAt?.toISOString() ?? null, lastSuccessAt: this.jobs.status.lastSuccessAt?.toISOString() ?? null, lastError: this.jobs.status.lastError },
      email: { status: this.config.mail.transport === "capture" ? "DEGRADED" : email.failed > 0 ? "DEGRADED" : "UP", transport: this.config.mail.transport, last24h: email },
      liveSessions: { status: !this.config.engine.realtimeEnabled ? "DISABLED" : this.live.listenerConnected ? "UP" : "DOWN", live: sessions.LIVE, paused: sessions.PAUSED, listenerConnected: this.live.listenerConnected },
      broadcast: { status: this.live.media.available ? (broadcasts.reconnecting > 0 ? "DEGRADED" : "UP") : "NOT_CONFIGURED", provider: this.live.media.name, ...broadcasts },
    };
  }

  /** Phase 04.6 broadcast service administration (measured data only). */
  broadcasts(test: boolean): Promise<AdminBroadcastsDto> {
    return this.live.broadcastAdmin(test);
  }

  async integrations(): Promise<IntegrationDto[]> {
    const h = await this.health();
    const s3 = this.config.storage.driver === "s3" ? this.config.storage.s3 : null;
    const yes = (b: boolean) => (b ? "yes" : "no");
    return [
      {
        id: "database",
        status: h.database.status,
        configured: true,
        details: [
          { label: "engine", value: "PostgreSQL" },
          { label: "poolMax", value: String(this.config.databasePoolMax) },
          { label: "latencyMs", value: h.database.latencyMs === null ? "—" : String(h.database.latencyMs) },
        ],
        testable: true,
        configuredVia: ["DATABASE_URL", "DATABASE_POOL_MAX"],
      },
      {
        id: "storage",
        status: "UP",
        configured: true,
        details: s3
          ? [
              { label: "driver", value: "s3" },
              { label: "region", value: s3.region },
              { label: "customEndpoint", value: yes(Boolean(s3.endpoint)) },
              { label: "credentials", value: yes(Boolean(s3.accessKeyId && s3.secretAccessKey)) },
              { label: "separatePublicBucket", value: yes(s3.privateBucket !== s3.publicBucket) },
            ]
          : [{ label: "driver", value: "local" }],
        testable: true,
        configuredVia: s3 ? ["STORAGE_DRIVER", "S3_ENDPOINT", "S3_REGION", "S3_PRIVATE_BUCKET", "S3_PUBLIC_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] : ["STORAGE_DRIVER", "LOCAL_STORAGE_DIR"],
      },
      {
        id: "email",
        status: h.email.status,
        configured: this.config.mail.transport === "smtp" ? Boolean(this.config.mail.smtpUrl) : true,
        details: [
          { label: "transport", value: this.config.mail.transport },
          { label: "smtpConfigured", value: yes(Boolean(this.config.mail.smtpUrl)) },
          { label: "sent24h", value: String(h.email.last24h.sent) },
          { label: "captured24h", value: String(h.email.last24h.captured) },
          { label: "failed24h", value: String(h.email.last24h.failed) },
        ],
        testable: true,
        configuredVia: ["MAIL_TRANSPORT", "SMTP_URL", "MAIL_FROM"],
      },
      {
        id: "streaming",
        status: h.broadcast.status,
        configured: this.live.media.available,
        details: [
          { label: "provider", value: this.live.media.name },
          // Host only: never the API key or secret.
          { label: "publicHost", value: this.config.live.livekitPublicUrl ? new URL(this.config.live.livekitPublicUrl).host : "—" },
          { label: "roomPrefix", value: this.config.live.roomPrefix },
          { label: "ingress", value: yes(this.config.live.ingressEnabled) },
          { label: "recording", value: yes(this.config.live.recordingEnabled) },
          { label: "activeBroadcasts", value: String(h.broadcast.active) },
        ],
        testable: this.live.media.available,
        configuredVia: ["LIVEKIT_URL", "LIVEKIT_PUBLIC_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "LIVEKIT_INGRESS_ENABLED", "LIVEKIT_RECORDING_ENABLED", "LIVE_ROOM_PREFIX"],
      },
      {
        id: "realtime",
        status: h.realtime.status,
        configured: true,
        details: [
          { label: "enabled", value: yes(h.realtime.enabled) },
          { label: "listenerConnected", value: yes(h.realtime.listenerConnected) },
          { label: "mechanism", value: "PostgreSQL LISTEN/NOTIFY → SSE" },
        ],
        testable: false,
        configuredVia: ["ENGINE_REALTIME_ENABLED"],
      },
      {
        id: "jobs",
        status: h.jobs.status,
        configured: true,
        details: [
          { label: "enabled", value: yes(h.jobs.enabled) },
          { label: "intervalMs", value: String(h.jobs.intervalMs) },
          { label: "lastSuccessAt", value: h.jobs.lastSuccessAt ?? "—" },
        ],
        testable: false,
        configuredVia: ["JOBS_ENABLED", "JOBS_INTERVAL_MS"],
      },
      {
        id: "outbox",
        status: h.outbox.status,
        configured: true,
        details: [
          { label: "enabled", value: yes(h.outbox.enabled) },
          { label: "pending", value: String(h.outbox.pending) },
          { label: "failed", value: String(h.outbox.failed) },
        ],
        testable: false,
        configuredVia: ["ENGINE_OUTBOX_ENABLED", "ENGINE_OUTBOX_INTERVAL_MS"],
      },
    ];
  }

  /** Safe connection tests. Results carry a stable code, never provider error text with hosts or keys. */
  async test(actor: { userId: string; email: string }, id: string, requestId: string | null): Promise<IntegrationTestResultDto> {
    const t = performance.now();
    let ok: boolean;
    let code: string;
    if (id === "database") {
      ok = (await this.dbLatency()) !== null;
      code = ok ? "OK" : "DATABASE_UNREACHABLE";
    } else if (id === "storage") {
      // Write, size-check and delete a tiny private probe object (never public).
      const key = `healthchecks/${randomUUID()}.txt`;
      try {
        await this.storage.write(key, "private", Buffer.from("find-healthcheck"), "text/plain");
        ok = (await this.storage.size(key, "private")) === 16;
        await this.storage.remove(key, "private");
        code = ok ? "OK" : "STORAGE_READBACK_FAILED";
      } catch {
        ok = false;
        code = "STORAGE_UNREACHABLE";
      }
    } else if (id === "email") {
      // Sends the test template to the acting administrator only.
      try {
        await this.mail.send({ to: actor.email, ...mailTemplates.adminTest() });
        ok = true;
        code = this.config.mail.transport === "capture" ? "CAPTURED_NOT_SENT" : "SENT";
      } catch {
        ok = false;
        code = "EMAIL_SEND_FAILED";
      }
    } else if (id === "streaming") {
      const r = await this.live.testProvider();
      ok = r.ok;
      code = r.code;
    } else {
      throw invalid("id", "NOT_TESTABLE");
    }
    const result: IntegrationTestResultDto = { id: id as IntegrationTestResultDto["id"], ok, latencyMs: Math.round(performance.now() - t), code, testedAt: new Date().toISOString() };
    await this.audit.record({ actorUserId: actor.userId, action: "system.integration_tested", targetType: "integration", targetId: id, requestId, metadata: { ok, code } });
    return result;
  }

  mailTemplates() {
    return MAIL_TEMPLATES;
  }

  async security(): Promise<SecurityOverviewDto> {
    const since = new Date(Date.now() - 86_400_000);
    const count = (action: string) => this.prisma.client.auditEvent.count({ where: { action, occurredAt: { gt: since } } });
    const [admins, signIns, failed, lockouts, resets, sessions, suspended] = await Promise.all([
      this.prisma.client.user.findMany({ where: { platformRole: "SUPER_ADMIN", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, email: true, createdAt: true } }),
      count("auth.sign_in"),
      count("auth.sign_in_failed"),
      count("auth.account_locked"),
      count("auth.password_reset"),
      this.prisma.client.session.count({ where: { expiresAt: { gt: new Date() } } }),
      this.prisma.client.user.count({ where: { status: "SUSPENDED" } }),
    ]);
    return {
      superAdmins: admins.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() })),
      last24h: { signIns, failedSignIns: failed, lockouts, passwordResets: resets },
      activeSessions: sessions,
      suspendedUsers: suspended,
      policies: [
        { label: "passwordMinLength", value: "10" },
        { label: "emailVerificationRequired", value: "yes" },
        { label: "sessionLifetimeDays", value: "7" },
        { label: "accountLockout", value: `${LOGIN_THROTTLE.maxFailures} failures / ${LOGIN_THROTTLE.windowMs / 60_000} min → ${LOGIN_THROTTLE.lockMs / 60_000} min lock` },
        { label: "apiRateLimitPerMinute", value: this.config.rateLimitEnabled ? String(this.config.apiRateLimitPerMinute) : "disabled" },
        { label: "superAdminProvisioning", value: "CLI only (pnpm admin:access)" },
      ],
    };
  }
}
