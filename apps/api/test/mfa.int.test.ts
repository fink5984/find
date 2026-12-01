import { createHmac } from "node:crypto";
import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { SettingsService } from "../src/modules/settings/settings.service.js";
import { Client, cookieFrom, createTestApp, hasTestDb, makeHouse, makeUser, setHousePublished, TEST_PASSWORD, type TestUser } from "./helpers.js";

/** RFC 4648 base32 → bytes. */
function base32(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of input.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const out: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits) — computed independently of the library under test. */
function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", base32(secret)).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  const code = ((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString();
  return code.padStart(6, "0");
}

/**
 * Phase 04.7 — two-factor authentication: enrolment, sign-in with a code, backup-code recovery,
 * and API-side enforcement for staff when the platform requires it.
 */
describe.skipIf(!hasTestDb)("Phase 04.7: two-factor authentication (PostgreSQL)", () => {
  let app: INestApplication;
  let house: { id: string; slug: string };
  let staff: TestUser;
  let admin: TestUser;
  let secret = "";
  let backupCodes: string[] = [];

  const setRequired = async (value: boolean) => {
    const settings = app.get(SettingsService);
    const entry = (await settings.platformEntries(() => true)).find((e) => e.key === "security.staffMfaRequired")!;
    await settings.update("PLATFORM", null, { changes: value ? [{ key: entry.key, value: true, expectedVersion: entry.version }] : [{ key: entry.key, reset: true, expectedVersion: entry.version }] }, admin.id, null, () => true);
  };

  beforeAll(async () => {
    app = await createTestApp();
    house = await makeHouse(app, "mfa", true);
    staff = await makeUser(app, { tag: "mfa-staff", houseId: house.id, role: "MANAGER" });
    admin = await makeUser(app, { tag: "mfa-admin", superAdmin: true });
  });

  afterAll(async () => {
    if (app) {
      const entry = (await app.get(SettingsService).platformEntries(() => true)).find((e) => e.key === "security.staffMfaRequired");
      if (entry && entry.version > 0) await setRequired(false);
      if (house) await setHousePublished(app, house.id, false);
      await app.close();
    }
  });

  it("enrols with the password and a first valid code; secrets are never returned afterwards", async () => {
    expect((await staff.client.post("/api/auth/two-factor/enable", { password: "wrong-password-123" })).status).not.toBe(200);
    const enable = await staff.client.post("/api/auth/two-factor/enable", { password: TEST_PASSWORD });
    expect(enable.status, JSON.stringify(enable.body)).toBe(200);
    const uri = new URL(enable.body.totpURI as string);
    expect(uri.protocol).toBe("otpauth:");
    secret = uri.searchParams.get("secret")!;
    backupCodes = enable.body.backupCodes as string[];
    expect(backupCodes).toHaveLength(10);
    // Not active until a code is verified.
    const prisma = app.get(PrismaService).client;
    expect((await prisma.user.findUniqueOrThrow({ where: { id: staff.id } })).twoFactorEnabled).toBe(false);
    expect((await staff.client.post("/api/auth/two-factor/verify-totp", { code: "000000" })).status).not.toBe(200);
    const verify = await staff.client.post("/api/auth/two-factor/verify-totp", { code: totp(secret) });
    expect(verify.status, JSON.stringify(verify.body)).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: staff.id } })).twoFactorEnabled).toBe(true);
    // Verifying rotates the session: the browser receives the new cookie with the response.
    const rotated = new Client(app, cookieFrom(verify).length ? cookieFrom(verify) : staff.client.cookie);
    expect((await rotated.get("/api/v1/me")).body.twoFactorEnabled).toBe(true);
    const stored = await prisma.twoFactor.findFirstOrThrow({ where: { userId: staff.id } });
    // Backup codes are stored encrypted, never in clear text.
    for (const code of backupCodes) expect(stored.backupCodes).not.toContain(code);
    expect(JSON.stringify((await rotated.get("/api/v1/me")).body)).not.toContain(secret);
  });

  it("signs in an enrolled account only after a valid code (or a single-use backup code)", async () => {
    const anon = new Client(app);
    const first = await anon.post("/api/auth/sign-in/email", { email: staff.email, password: TEST_PASSWORD });
    expect(first.status).toBe(200);
    expect(first.body.twoFactorRedirect).toBe(true);
    const pending = new Client(app, cookieFrom(first));
    // The password alone does not open a session.
    expect((await pending.get("/api/v1/me")).status).toBe(401);
    expect((await pending.post("/api/auth/two-factor/verify-totp", { code: "123456" })).status).not.toBe(200);
    const ok = await pending.post("/api/auth/two-factor/verify-totp", { code: totp(secret) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const session = new Client(app, cookieFrom(ok));
    expect((await session.get("/api/v1/me")).status).toBe(200);

    // Recovery: a backup code works once.
    const again = await new Client(app).post("/api/auth/sign-in/email", { email: staff.email, password: TEST_PASSWORD });
    const pending2 = new Client(app, cookieFrom(again));
    const backup = await pending2.post("/api/auth/two-factor/verify-backup-code", { code: backupCodes[0] });
    expect(backup.status, JSON.stringify(backup.body)).toBe(200);
    const third = await new Client(app).post("/api/auth/sign-in/email", { email: staff.email, password: TEST_PASSWORD });
    expect((await new Client(app, cookieFrom(third)).post("/api/auth/two-factor/verify-backup-code", { code: backupCodes[0] })).status).not.toBe(200);

    const prisma = app.get(PrismaService).client;
    expect(await prisma.auditEvent.count({ where: { actorUserId: staff.id, action: "auth.two_factor_backup_code_used" } })).toBeGreaterThanOrEqual(1);
  });

  it("refuses management APIs to staff without two-factor when the platform requires it", async () => {
    const plain = await makeUser(app, { tag: "mfa-plain", houseId: house.id, role: "MANAGER" });
    expect((await plain.client.get(`/api/v1/manage/houses/${house.slug}/dashboard`)).status).toBe(200);
    await setRequired(true);
    const refused = await plain.client.get(`/api/v1/manage/houses/${house.slug}/dashboard`);
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toBe("MFA_REQUIRED");
    expect((await plain.client.get("/api/v1/me")).body).toMatchObject({ twoFactorEnabled: false, mfaRequired: true });
    // Platform administration is covered by the same rule.
    expect((await admin.client.get("/api/v1/admin/overview")).status).toBe(403);
    // Buyer-facing endpoints are not affected.
    expect((await plain.client.get("/api/v1/me/favorites")).status).toBe(200);
    // An enrolled staff member keeps access (fresh session after a verified code).
    const s = await new Client(app).post("/api/auth/sign-in/email", { email: staff.email, password: TEST_PASSWORD });
    const ok = await new Client(app, cookieFrom(s)).post("/api/auth/two-factor/verify-totp", { code: totp(secret) });
    expect((await new Client(app, cookieFrom(ok)).get(`/api/v1/manage/houses/${house.slug}/dashboard`)).status).toBe(200);
    await setRequired(false);
    expect((await plain.client.get(`/api/v1/manage/houses/${house.slug}/dashboard`)).status).toBe(200);
  });
});
