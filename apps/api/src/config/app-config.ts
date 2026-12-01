/**
 * Typed, validated runtime configuration. Read once at bootstrap; never logged in full
 * (DATABASE_URL, AUTH_SECRET, SMTP_URL and S3 keys are secrets).
 */

export const APP_CONFIG = Symbol("APP_CONFIG");

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface S3Config {
  endpoint: string | null;
  region: string;
  privateBucket: string;
  publicBucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  databaseUrl: string;
  /** Allowed browser origins (CORS + CSRF origin checks + auth trusted origins). */
  webOrigins: string[];
  /** Public URL of the web app (links in emails; auth base URL behind the same-origin proxy). */
  publicWebUrl: string;
  /** Parent domain for the session cookie when site and management use sibling sub-domains (Phase 04.6). */
  authCookieDomain: string | null;
  /** Base for public image URLs, without trailing slash. "/media" or "https://cdn.example.com". */
  mediaBaseUrl: string;
  logLevel: LogLevel;
  docsEnabled: boolean;
  /** Secret used by the auth library (cookie signing) and for signing local upload URLs. */
  authSecret: string;
  rateLimitEnabled: boolean;
  /** Requests per minute per client IP for /api/v1 (auth endpoints have their own limits). */
  apiRateLimitPerMinute: number;
  /** Background jobs (scheduled publication, media cleanup, invitation expiry). */
  jobsEnabled: boolean;
  jobsIntervalMs: number;
  mail: { transport: "capture" | "smtp"; smtpUrl: string | null; from: string };
  storage: { driver: "local"; localDir: string } | { driver: "s3"; s3: S3Config };
  /** Development helpers (captured mailbox endpoint). Never enabled in production. */
  devToolsEnabled: boolean;
  /** Maximum PostgreSQL connections of this process (pg pool). */
  databasePoolMax: number;
  /** Package 03 auction engine. */
  engine: EngineConfig;
  /** Package 04 live studio and media streaming. */
  live: LiveConfig;
}

export interface LiveConfig {
  /** "livekit" when LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET are all set; otherwise "disabled". */
  provider: "livekit" | "disabled";
  /** Server API URL of the media server (http(s)://). Never sent to browsers. */
  livekitUrl: string | null;
  /** WebSocket URL browsers connect to (ws(s)://); defaults to livekitUrl with the ws scheme. */
  livekitPublicUrl: string | null;
  livekitApiKey: string | null;
  /** Secret: only the API uses it (token signing, webhook verification). Never logged. */
  livekitApiSecret: string | null;
  /** Environment prefix of media room names, so development rooms never mix with production. */
  roomPrefix: string;
  leaseTtlSeconds: number;
  viewerTokenTtlSeconds: number;
  publisherTokenTtlSeconds: number;
  /** OBS ingress needs the provider's ingress service (LiveKit Cloud or a self-hosted livekit/ingress). */
  ingressEnabled: boolean;
  /** Recording needs the provider's egress service and configured storage. */
  recordingEnabled: boolean;
}

export interface EngineConfig {
  /** Concurrent engine transactions per instance (keep below databasePoolMax). */
  maxConcurrentCommands: number;
  /** Commands allowed to wait for a slot; beyond that → TEMPORARY_FAILURE (503). */
  maxQueuedCommands: number;
  queueTimeoutMs: number;
  lockTimeoutMs: number;
  statementTimeoutMs: number;
  transactionTimeoutMs: number;
  /** Per-actor bid command budget (per instance, per minute). */
  bidCommandsPerMinute: number;
  /** Run the outbox dispatcher in this process. */
  outboxEnabled: boolean;
  outboxIntervalMs: number;
  /** Listen for committed events (PostgreSQL LISTEN/NOTIFY) and fan them out to SSE clients. */
  realtimeEnabled: boolean;
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join("\n- ")}`);
    this.name = "ConfigError";
  }
}

const bool = (v: string | undefined, fallback: boolean): boolean => (v === undefined || v === "" ? fallback : v === "true" || v === "1");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const problems: string[] = [];

  const nodeEnvRaw = env.NODE_ENV ?? "development";
  const nodeEnv = (["development", "test", "production"] as const).find((v) => v === nodeEnvRaw);
  if (!nodeEnv) problems.push(`NODE_ENV must be development|test|production (got "${nodeEnvRaw}")`);
  const production = nodeEnv === "production";

  const port = Number(env.API_PORT ?? env.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push("API_PORT must be an integer 1-65535");

  const databaseUrl = env.DATABASE_URL ?? "";
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) problems.push("DATABASE_URL must be a postgresql:// URL");

  const webOrigins = (env.WEB_ORIGIN ?? "http://localhost:3000")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const origin of webOrigins) {
    if (!/^https?:\/\/[^/\s]+$/.test(origin)) problems.push(`WEB_ORIGIN entry is not an origin: "${origin}"`);
  }
  const publicWebUrl = (env.PUBLIC_WEB_URL ?? webOrigins[0] ?? "http://localhost:3000").replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s]+$/.test(publicWebUrl)) problems.push("PUBLIC_WEB_URL must be an http(s) URL");
  if (production && !publicWebUrl.startsWith("https://")) problems.push("PUBLIC_WEB_URL must use https in production");

  const mediaBaseUrl = (env.MEDIA_BASE_URL ?? "/media").replace(/\/+$/, "");
  if (!/^(\/[A-Za-z0-9._~\-/]*|https:\/\/[^\s]+|http:\/\/localhost(:\d+)?(\/[^\s]*)?)$/.test(mediaBaseUrl)) {
    problems.push("MEDIA_BASE_URL must be a root-relative path or an https:// URL");
  }

  const logLevelRaw = env.LOG_LEVEL ?? "info";
  const logLevel = LOG_LEVELS.find((l) => l === logLevelRaw);
  if (!logLevel) problems.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join("|")}`);

  const docsEnabled = bool(env.API_DOCS_ENABLED, !production);

  const authSecret = env.AUTH_SECRET ?? "";
  const authCookieDomain = env.AUTH_COOKIE_DOMAIN?.trim() || null;
  if (authCookieDomain && !/^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(authCookieDomain)) problems.push("AUTH_COOKIE_DOMAIN must be a domain name such as find.example.com");
  if (authSecret.length < 32) problems.push("AUTH_SECRET must be set to a random value of at least 32 characters");

  const apiRateLimitPerMinute = Number(env.API_RATE_LIMIT_PER_MINUTE ?? 600);
  if (!Number.isInteger(apiRateLimitPerMinute) || apiRateLimitPerMinute < 1) problems.push("API_RATE_LIMIT_PER_MINUTE must be a positive integer");

  const jobsIntervalMs = Number(env.JOBS_INTERVAL_MS ?? 30_000);
  if (!Number.isInteger(jobsIntervalMs) || jobsIntervalMs < 1000) problems.push("JOBS_INTERVAL_MS must be an integer ≥ 1000");

  const mailTransport = env.MAIL_TRANSPORT ?? (production ? "smtp" : "capture");
  if (mailTransport !== "capture" && mailTransport !== "smtp") problems.push("MAIL_TRANSPORT must be capture|smtp");
  const smtpUrl = env.SMTP_URL || null;
  if (mailTransport === "smtp" && !smtpUrl) problems.push("SMTP_URL is required when MAIL_TRANSPORT=smtp");
  if (production && mailTransport === "capture") problems.push("MAIL_TRANSPORT=capture is not allowed in production");

  const driver = env.STORAGE_DRIVER ?? "local";
  let storage: AppConfig["storage"] = { driver: "local", localDir: env.LOCAL_STORAGE_DIR ?? "../../.local/storage" };
  if (driver === "s3") {
    const s3 = {
      endpoint: env.S3_ENDPOINT || null,
      region: env.S3_REGION ?? "auto",
      privateBucket: env.S3_PRIVATE_BUCKET ?? "",
      publicBucket: env.S3_PUBLIC_BUCKET ?? "",
      accessKeyId: env.S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? "",
      forcePathStyle: bool(env.S3_FORCE_PATH_STYLE, false),
    };
    for (const k of ["privateBucket", "publicBucket", "accessKeyId", "secretAccessKey"] as const) {
      if (!s3[k]) problems.push(`S3 setting missing for ${k} (STORAGE_DRIVER=s3)`);
    }
    storage = { driver: "s3", s3 };
  } else if (driver !== "local") {
    problems.push("STORAGE_DRIVER must be local|s3");
  } else if (production) {
    problems.push("STORAGE_DRIVER=local is not allowed in production");
  }

  const devToolsEnabled = !production && bool(env.DEV_TOOLS_ENABLED, true);

  const int = (name: string, fallback: number, min: number, max: number): number => {
    const v = Number(env[name] ?? fallback);
    if (!Number.isInteger(v) || v < min || v > max) problems.push(`${name} must be an integer ${min}-${max}`);
    return v;
  };
  const databasePoolMax = int("DATABASE_POOL_MAX", 10, 2, 200);
  const engine: EngineConfig = {
    maxConcurrentCommands: int("ENGINE_MAX_CONCURRENT_COMMANDS", Math.max(1, databasePoolMax - 2), 1, 200),
    maxQueuedCommands: int("ENGINE_MAX_QUEUED_COMMANDS", 2000, 0, 100_000),
    queueTimeoutMs: int("ENGINE_QUEUE_TIMEOUT_MS", 15_000, 100, 120_000),
    lockTimeoutMs: int("ENGINE_LOCK_TIMEOUT_MS", 5_000, 50, 60_000),
    statementTimeoutMs: int("ENGINE_STATEMENT_TIMEOUT_MS", 10_000, 100, 120_000),
    transactionTimeoutMs: int("ENGINE_TRANSACTION_TIMEOUT_MS", 20_000, 500, 120_000),
    bidCommandsPerMinute: int("ENGINE_BID_COMMANDS_PER_MINUTE", 120, 1, 100_000),
    outboxEnabled: bool(env.ENGINE_OUTBOX_ENABLED, true),
    outboxIntervalMs: int("ENGINE_OUTBOX_INTERVAL_MS", 1_000, 50, 60_000),
    realtimeEnabled: bool(env.ENGINE_REALTIME_ENABLED, true),
  };

  const lkUrl = env.LIVEKIT_URL?.trim() || null;
  const lkKey = env.LIVEKIT_API_KEY?.trim() || null;
  const lkSecret = env.LIVEKIT_API_SECRET?.trim() || null;
  const lkAny = Boolean(lkUrl || lkKey || lkSecret);
  if (lkAny && !(lkUrl && lkKey && lkSecret)) problems.push("LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET must be set together");
  if (lkUrl && !/^https?:\/\//.test(lkUrl)) problems.push("LIVEKIT_URL must be an http(s) URL (the server API)");
  if (lkSecret && lkSecret.length < 32) problems.push("LIVEKIT_API_SECRET must be at least 32 characters");
  const lkPublic = env.LIVEKIT_PUBLIC_URL?.trim() || (lkUrl ? lkUrl.replace(/^http/, "ws") : null);
  if (lkPublic && !/^wss?:\/\//.test(lkPublic)) problems.push("LIVEKIT_PUBLIC_URL must be a ws(s) URL");
  if (production && lkPublic && !lkPublic.startsWith("wss://")) problems.push("LIVEKIT_PUBLIC_URL must use wss:// in production");
  const roomPrefix = env.LIVE_ROOM_PREFIX?.trim() || (production ? "prod" : nodeEnv === "test" ? "test" : "dev");
  if (!/^[a-z0-9-]{1,20}$/.test(roomPrefix)) problems.push("LIVE_ROOM_PREFIX must match ^[a-z0-9-]{1,20}$");
  const live: LiveConfig = {
    provider: lkUrl && lkKey && lkSecret ? "livekit" : "disabled",
    livekitUrl: lkUrl,
    livekitPublicUrl: lkPublic,
    livekitApiKey: lkKey,
    livekitApiSecret: lkSecret,
    roomPrefix,
    leaseTtlSeconds: int("LIVE_LEASE_TTL_SECONDS", 30, 5, 600),
    viewerTokenTtlSeconds: int("LIVE_VIEWER_TOKEN_TTL_SECONDS", 600, 60, 86_400),
    publisherTokenTtlSeconds: int("LIVE_PUBLISHER_TOKEN_TTL_SECONDS", 900, 60, 86_400),
    ingressEnabled: bool(env.LIVEKIT_INGRESS_ENABLED, false),
    recordingEnabled: bool(env.LIVEKIT_RECORDING_ENABLED, false),
  };

  if (problems.length > 0 || !nodeEnv || !logLevel) throw new ConfigError(problems);

  return {
    nodeEnv,
    port,
    databaseUrl,
    webOrigins,
    publicWebUrl,
    authCookieDomain,
    mediaBaseUrl,
    logLevel,
    docsEnabled,
    authSecret,
    rateLimitEnabled: bool(env.RATE_LIMIT_ENABLED, true),
    apiRateLimitPerMinute,
    jobsEnabled: bool(env.JOBS_ENABLED, true),
    jobsIntervalMs,
    mail: { transport: mailTransport as "capture" | "smtp", smtpUrl, from: env.MAIL_FROM ?? "FIND <no-reply@find.local>" },
    storage,
    devToolsEnabled,
    databasePoolMax,
    engine,
    live,
  };
}
