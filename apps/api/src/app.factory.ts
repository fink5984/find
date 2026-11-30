import "reflect-metadata";
import { pipeline } from "node:stream/promises";
import { type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { type NestExpressApplication } from "@nestjs/platform-express";
import { MEDIA_LIMITS } from "@find/contracts";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { AppModule } from "./app.module.js";
import { AllExceptionsFilter } from "./common/http-exception.filter.js";
import { JsonLogger } from "./common/logger.js";
import { requestContextMiddleware } from "./common/request-context.js";
import { createValidationPipe } from "./common/validation.js";
import { type AppConfig } from "./config/app-config.js";
import { AuthService } from "./modules/identity/auth.service.js";
import { assertSafeKey, LocalStorageDriver, S3StorageDriver, STORAGE, type StorageDriver } from "./modules/media/storage.js";
import { setupOpenApi } from "./openapi/setup.js";

export const API_PREFIX = "api/v1";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence for cookie-authenticated mutations: state-changing requests must carry an
 * Origin (or Referer) from the allowed web origins. Combined with SameSite=Lax session cookies
 * and JSON-only bodies, cross-site form posts cannot reach the API. The signed local-upload
 * route is authorised by its URL signature instead.
 */
export function originCheck(allowed: string[]) {
  const origins = new Set(allowed);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (SAFE_METHODS.has(req.method) || req.path.startsWith(`/${API_PREFIX}/media/local-upload/`)) return next();
    // Media provider webhooks are server-to-server and authorised by their signed JWT instead.
    if (req.path === `/${API_PREFIX}/live/webhooks/livekit`) return next();
    const origin = req.header("origin") ?? (req.header("referer") ? safeOrigin(req.header("referer")!) : null);
    if (origin && origins.has(origin)) return next();
    res.status(403).json({ error: { code: "FORBIDDEN", message: "CSRF_ORIGIN_REJECTED", requestId: (req as Request & { requestId?: string }).requestId } });
  };
}

function safeOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Builds the fully configured application. Shared by main.ts, integration tests and the
 * OpenAPI export so all three exercise exactly the same pipeline.
 */
export async function createApp(config: AppConfig, logger = new JsonLogger(config.logLevel)): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(config, logger), {
    logger,
    bufferLogs: false,
    // Body parsing is configured below: the auth handler must receive the raw stream.
    bodyParser: false,
  });

  app.disable("x-powered-by");
  // The API runs behind the web app's same-origin proxy (loopback in development);
  // X-Forwarded-For from that hop gives the real client IP for rate limiting.
  app.set("trust proxy", "loopback");
  app.set("etag", "strong");
  app.use(requestContextMiddleware(logger));
  // JSON API: CSP is not meaningful for JSON responses and would block Swagger UI's inline
  // bootstrap; all other helmet protections stay on. The web app sets its own headers.
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false, crossOriginResourcePolicy: { policy: "same-site" } }));
  app.enableCors({ origin: config.webOrigins, methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"], credentials: true, maxAge: 600 });

  // 1) Identity endpoints (Better Auth) — raw stream, own origin/CSRF checks and rate limits.
  const auth = app.get(AuthService);
  const server = app.getHttpAdapter().getInstance() as express.Express;
  // Our origin check also guards the auth endpoints (e.g. a cross-site POST to sign-out).
  server.use("/api/auth", originCheck(config.webOrigins));
  server.all("/api/auth/{*path}", (req, res) => void auth.handler(req, res));

  // 2) Signed direct uploads for the local storage driver: raw body with a hard size cap.
  server.use(`/${API_PREFIX}/media/local-upload`, express.raw({ type: () => true, limit: MEDIA_LIMITS.maxZipBytes }));

  // 2b) Media provider webhooks: raw body (the signature covers the exact bytes).
  server.use(`/${API_PREFIX}/live/webhooks/livekit`, express.raw({ type: () => true, limit: "256kb" }));

  // 3) JSON for everything else (multipart is handled per-route by multer).
  server.use(express.json({ limit: "2mb" }));
  server.use(express.urlencoded({ extended: false, limit: "100kb" }));
  server.use(originCheck(config.webOrigins));

  // 4) Public media (validated derivatives + seed placeholders), only keys under "u/".
  //    Served with a sandbox CSP so an SVG can never run script on our origin.
  const storage = app.get<StorageDriver>(STORAGE);
  server.use("/media/u", (_req, res, next) => {
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });
  if (storage instanceof LocalStorageDriver) {
    server.use("/media/u", express.static(`${storage.dir("public")}/u`, { immutable: true, maxAge: "365d", index: false, dotfiles: "deny", fallthrough: false }));
  } else if (storage instanceof S3StorageDriver) {
    // The bucket stays private; objects are streamed from it (a CDN can replace this route later).
    server.get("/media/u/{*path}", (req, res) => {
      const segments = (req.params as { path?: string[] }).path ?? [];
      const key = `u/${segments.join("/")}`;
      const ifNoneMatch = typeof req.headers["if-none-match"] === "string" ? req.headers["if-none-match"] : undefined;
      void (async () => {
        try {
          assertSafeKey(key);
        } catch {
          res.status(404).end();
          return;
        }
        try {
          const object = await storage.openPublic(key, ifNoneMatch);
          if (!object) {
            res.status(404).end();
            return;
          }
          if ("notModified" in object) {
            res.status(304).end();
            return;
          }
          res.setHeader("Content-Type", object.contentType);
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          if (object.contentLength !== null) res.setHeader("Content-Length", String(object.contentLength));
          if (object.etag) res.setHeader("ETag", object.etag);
          if (object.lastModified) res.setHeader("Last-Modified", object.lastModified.toUTCString());
          await pipeline(object.body, res);
        } catch (error) {
          logger.error(JSON.stringify({ msg: "media_stream_failed", key, error: (error as Error).name }));
          if (!res.headersSent) res.status(502).end();
          else res.destroy();
        }
      })();
    });
  }

  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new AllExceptionsFilter(logger));
  app.enableShutdownHooks();

  if (config.docsEnabled) setupOpenApi(app);
  return app;
}
