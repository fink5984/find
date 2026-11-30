import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./app-config.js";

const base = { DATABASE_URL: "postgresql://u:supersecret@localhost:5432/db", AUTH_SECRET: "x".repeat(40) };

describe("loadConfig", () => {
  it("applies defaults", () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({ port: 4000, mediaBaseUrl: "/media", logLevel: "info", docsEnabled: true, webOrigins: ["http://localhost:3000"] });
  });

  it("disables docs by default in production", () => {
    const production = {
      ...base,
      NODE_ENV: "production",
      PUBLIC_WEB_URL: "https://find.example",
      MAIL_TRANSPORT: "smtp",
      SMTP_URL: "smtps://u:p@smtp.example.com:465",
      STORAGE_DRIVER: "s3",
      S3_PRIVATE_BUCKET: "p",
      S3_PUBLIC_BUCKET: "q",
      S3_ACCESS_KEY_ID: "k",
      S3_SECRET_ACCESS_KEY: "s",
    };
    const config = loadConfig(production);
    expect(config.docsEnabled).toBe(false);
    expect(config.devToolsEnabled).toBe(false);
    expect(loadConfig({ ...production, DEV_TOOLS_ENABLED: "true" }).devToolsEnabled).toBe(false);
  });

  it("strips trailing slashes from MEDIA_BASE_URL", () => {
    expect(loadConfig({ ...base, MEDIA_BASE_URL: "https://cdn.example.com/media/" }).mediaBaseUrl).toBe("https://cdn.example.com/media");
  });

  it("collects all problems and never echoes the database URL", () => {
    try {
      loadConfig({ DATABASE_URL: "mysql://u:supersecret@x/db", API_PORT: "99999", LOG_LEVEL: "loud", WEB_ORIGIN: "not an origin", AUTH_SECRET: "x".repeat(40) });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const problems = (error as ConfigError).problems;
      // Port, database URL, log level, web origin (+ the public URL derived from it).
      expect(problems.length).toBeGreaterThanOrEqual(4);
      expect(problems.join(" ")).not.toContain("supersecret");
    }
  });

  it("requires a strong AUTH_SECRET and forbids dev-only drivers in production", () => {
    expect(() => loadConfig({ DATABASE_URL: base.DATABASE_URL })).toThrow(ConfigError);
    try {
      loadConfig({ ...base, NODE_ENV: "production", PUBLIC_WEB_URL: "https://find.example" });
      expect.unreachable();
    } catch (error) {
      const text = (error as ConfigError).problems.join(" ");
      expect(text).toMatch(/SMTP_URL/);
      expect(text).toMatch(/STORAGE_DRIVER=local/);
    }
    expect(loadConfig({ ...base, NODE_ENV: "development" }).devToolsEnabled).toBe(true);
  });

  it("rejects non-https remote media URLs", () => {
    expect(() => loadConfig({ ...base, MEDIA_BASE_URL: "http://cdn.example.com" })).toThrow(ConfigError);
  });
});
