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

  if (problems.length > 0 || !nodeEnv || !logLevel) throw new ConfigError(problems);

  return {
    nodeEnv,
    port,
    databaseUrl,
    webOrigins,
    publicWebUrl,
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
  };
}
