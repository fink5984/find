import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { Client, cookieFrom, createTestApp, hasTestDb, lastMail, linkIn, makeUser, ORIGIN, signIn, TEST_PASSWORD, uniqueEmail } from "./helpers.js";

describe.skipIf(!hasTestDb)("identity & sessions (PostgreSQL)", () => {
  let app: INestApplication;
  let anon: Client;

  beforeAll(async () => {
    app = await createTestApp();
    anon = new Client(app);
  });
  afterAll(async () => {
    await app?.close();
  });

  const verify = async (email: string) => {
    const link = linkIn(await lastMail(app, email, "verify_email"));
    return new Client(app).get(link.replace(ORIGIN, ""));
  };

  it("registers a buyer, requires email verification, then signs in", async () => {
    const email = uniqueEmail("signup");
    const res = await anon.post("/api/auth/sign-up/email", { email, password: TEST_PASSWORD, name: "New Buyer", callbackURL: "/he/account" });
    expect(res.status).toBe(200);
    expect(res.body.user.emailVerified).toBe(false);
    expect(cookieFrom(res)).not.toContain("session_token");

    const blocked = await anon.post("/api/auth/sign-in/email", { email, password: TEST_PASSWORD });
    expect(blocked.status).toBe(403);

    const verified = await verify(email);
    expect(verified.status).toBe(302);
    const client = new Client(app, cookieFrom(verified));
    const me = await client.get("/api/v1/me");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ email, emailVerified: true, platformRole: "USER", memberships: [] });
  });

  it("stores no plaintext password and cannot be given privileges at sign-up", async () => {
    const email = uniqueEmail("escalate");
    const res = await anon.post("/api/auth/sign-up/email", { email, password: TEST_PASSWORD, name: "Mallory", platformRole: "SUPER_ADMIN", emailVerified: true });
    expect([200, 400]).toContain(res.status);
    const prisma = app.get(PrismaService).client;
    const user = await prisma.user.findUnique({ where: { email }, include: { accounts: true } });
    if (user) {
      expect(user.platformRole).toBe("USER");
      expect(user.emailVerified).toBe(false);
      expect(user.accounts[0]?.password).toBeTruthy();
      expect(user.accounts[0]?.password).not.toContain(TEST_PASSWORD);
    }
  });

  it("rejects weak passwords", async () => {
    const res = await anon.post("/api/auth/sign-up/email", { email: uniqueEmail("weak"), password: "short", name: "Weak" });
    expect(res.status).toBe(400);
  });

  it("resets the password through the emailed link and revokes existing sessions", async () => {
    const user = await makeUser(app, { tag: "reset" });
    expect((await user.client.get("/api/v1/me")).status).toBe(200);
    const req = await anon.post("/api/auth/request-password-reset", { email: user.email, redirectTo: "/he/reset-password" });
    expect(req.status).toBe(200);
    const link = linkIn(await lastMail(app, user.email, "reset_password"));
    const follow = await anon.get(link.replace(ORIGIN, ""));
    expect(follow.status).toBe(302);
    const token = new URL(follow.headers.location as string, ORIGIN).searchParams.get("token");
    expect(token).toBeTruthy();
    const reset = await anon.post("/api/auth/reset-password", { token, newPassword: "Brand-New-Pass-77" });
    expect(reset.status).toBe(200);
    expect((await user.client.get("/api/v1/me")).status).toBe(401); // old session revoked
    expect((await anon.post("/api/auth/sign-in/email", { email: user.email, password: TEST_PASSWORD })).status).toBe(401);
    await signIn(app, user.email, "Brand-New-Pass-77");
  });

  it("lists and revokes sessions; sign-out ends the session", async () => {
    const user = await makeUser(app, { tag: "sessions" });
    const second = await signIn(app, user.email);
    const list = await user.client.get("/api/auth/list-sessions");
    expect(list.status).toBe(200);
    expect(list.body.length).toBeGreaterThanOrEqual(2);
    const revoke = await user.client.post("/api/auth/revoke-other-sessions", {});
    expect(revoke.status).toBe(200);
    expect((await second.get("/api/v1/me")).status).toBe(401);
    expect((await user.client.post("/api/auth/sign-out", {})).status).toBe(200);
    expect((await user.client.get("/api/v1/me")).status).toBe(401);
  });

  it("locks an account after repeated failures regardless of IP, and audits it", async () => {
    const user = await makeUser(app, { tag: "lockout" });
    let last = 0;
    for (let i = 0; i < 8; i++) last = (await anon.post("/api/auth/sign-in/email", { email: user.email, password: "Wrong-Password-1" })).status;
    expect(last).toBe(401);
    const locked = await anon.post("/api/auth/sign-in/email", { email: user.email, password: TEST_PASSWORD });
    expect(locked.status).toBe(429);
    const prisma = app.get(PrismaService).client;
    expect(await prisma.auditEvent.count({ where: { action: "auth.account_locked" } })).toBeGreaterThan(0);
  });

  it("updates the profile but never the email or role", async () => {
    const user = await makeUser(app, { tag: "profile" });
    const res = await user.client.patch("/api/v1/me", { name: "Renamed", preferredLocale: "en" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: "Renamed", preferredLocale: "en", platformRole: "USER" });
    expect((await user.client.patch("/api/v1/me", { platformRole: "SUPER_ADMIN" })).status).toBe(400);
    expect((await user.client.patch("/api/v1/me", { email: "x@y.example" })).status).toBe(400);
  });

  it("deactivates an account (password required) and blocks further sign-in", async () => {
    const user = await makeUser(app, { tag: "deactivate" });
    expect((await user.client.post("/api/v1/me/deactivate", { password: "nope-nope-nope" })).status).toBe(400);
    expect((await user.client.post("/api/v1/me/deactivate", { password: TEST_PASSWORD })).status).toBe(200);
    expect((await user.client.get("/api/v1/me")).status).toBe(401);
    const again = await anon.post("/api/auth/sign-in/email", { email: user.email, password: TEST_PASSWORD });
    expect(again.status).toBe(403);
  });

  it("requires a trusted Origin for cookie-authenticated mutations (CSRF)", async () => {
    const user = await makeUser(app, { tag: "csrf" });
    const http = (await import("supertest")).default(app.getHttpServer());
    const noOrigin = await http.patch("/api/v1/me").set("Cookie", user.client.cookie!).send({ name: "x" });
    expect(noOrigin.status).toBe(403);
    expect(noOrigin.body.error.message).toBe("CSRF_ORIGIN_REJECTED");
    const evil = await http.patch("/api/v1/me").set("Cookie", user.client.cookie!).set("Origin", "https://evil.example").send({ name: "x" });
    expect(evil.status).toBe(403);
    const authEvil = await http.post("/api/auth/sign-out").set("Cookie", user.client.cookie!).set("Origin", "https://evil.example").send({});
    expect(authEvil.status).toBe(403);
  });

  it("rejects unauthenticated access to account endpoints", async () => {
    expect((await anon.get("/api/v1/me")).status).toBe(401);
    expect((await anon.get("/api/v1/me/registrations")).status).toBe(401);
  });
});

describe.skipIf(!hasTestDb)("auth rate limiting (PostgreSQL)", () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await createTestApp({ RATE_LIMIT_ENABLED: "true" });
  });
  afterAll(async () => {
    await app?.close();
  });

  it("throttles sign-up floods per client IP", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 14; i++) {
      const res = await new Client(app).post("/api/auth/sign-up/email", { email: uniqueEmail("flood"), password: TEST_PASSWORD, name: "Flood" }).set("X-Forwarded-For", "203.0.113.77");
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });
});
