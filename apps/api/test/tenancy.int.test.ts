import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { auctionInput, Client, createTestApp, hasTestDb, lastMail, linkIn, makeHouse, makeUser, ORIGIN, setHousePublished, uniqueEmail, uniqueSlug, type TestUser } from "./helpers.js";

describe.skipIf(!hasTestDb)("multi-tenancy, roles and platform admin (PostgreSQL)", () => {
  let app: INestApplication;
  let houseA: { id: string; slug: string };
  let houseB: { id: string; slug: string };
  let ownerA: TestUser;
  let ownerB: TestUser;
  let managerA: TestUser;
  let editorA: TestUser;
  let viewerA: TestUser;
  let admin: TestUser;
  let lotB: { id: string; auctionSlug: string };

  beforeAll(async () => {
    app = await createTestApp();
    houseA = await makeHouse(app, "tenant-a");
    houseB = await makeHouse(app, "tenant-b");
    ownerA = await makeUser(app, { tag: "ownerA", houseId: houseA.id, role: "OWNER" });
    ownerB = await makeUser(app, { tag: "ownerB", houseId: houseB.id, role: "OWNER" });
    managerA = await makeUser(app, { tag: "managerA", houseId: houseA.id, role: "MANAGER" });
    editorA = await makeUser(app, { tag: "editorA", houseId: houseA.id, role: "CATALOG_EDITOR" });
    viewerA = await makeUser(app, { tag: "viewerA", houseId: houseA.id, role: "READ_ONLY" });
    admin = await makeUser(app, { tag: "admin", superAdmin: true });

    const a = await ownerB.client.post(`/api/v1/manage/houses/${houseB.slug}/auctions`, auctionInput({ title: "House B private sale" }));
    expect(a.status).toBe(201);
    const l = await ownerB.client.post(`/api/v1/manage/houses/${houseB.slug}/auctions/${a.body.slug}/lots`, { lotNumber: "1", title: "B secret lot", startingPriceMinor: "100000", reservePriceMinor: "900000", internalNotes: "B internal" });
    expect(l.status).toBe(201);
    lotB = { id: l.body.id, auctionSlug: a.body.slug };
  });
  afterAll(async () => {
    await app?.close();
  });

  /* ------------------------- isolation ------------------------- */

  it("hides other houses' workspaces (404, existence not disclosed)", async () => {
    for (const path of ["dashboard", "auctions", "team", "registrations", "media", `auctions/${lotB.auctionSlug}`, `auctions/${lotB.auctionSlug}/lots`]) {
      const res = await ownerA.client.get(`/api/v1/manage/houses/${houseB.slug}/${path}`);
      expect(res.status, path).toBe(404);
    }
    expect((await ownerA.client.get(`/api/v1/manage/houses/no-such-house/dashboard`)).status).toBe(404);
  });

  it("cannot reach another tenant's lot by id through its own house URL", async () => {
    const a = await ownerA.client.post(`/api/v1/manage/houses/${houseA.slug}/auctions`, auctionInput({ title: "House A sale" }));
    const own = a.body.slug as string;
    // Foreign lot id under the attacker's own (valid) house + auction.
    expect((await ownerA.client.get(`/api/v1/manage/houses/${houseA.slug}/auctions/${own}/lots/${lotB.id}`)).status).toBe(404);
    expect((await ownerA.client.patch(`/api/v1/manage/houses/${houseA.slug}/auctions/${own}/lots/${lotB.id}`, { title: "pwned" })).status).toBe(404);
    expect((await ownerA.client.delete(`/api/v1/manage/houses/${houseA.slug}/auctions/${own}/lots/${lotB.id}`)).status).toBe(404);
    const bulk = await ownerA.client.post(`/api/v1/manage/houses/${houseA.slug}/auctions/${own}/lots/bulk`, { lotIds: [lotB.id], action: "set_category", categorySlug: "art-design" });
    expect(bulk.body.updated).toBe(0);
    expect(bulk.body.skipped[0].reason).toBe("NOT_FOUND");
    const prisma = app.get(PrismaService).client;
    const untouched = await prisma.lot.findUniqueOrThrow({ where: { id: lotB.id } });
    expect(untouched.title).toBe("B secret lot");
    expect(untouched.categoryId).toBeNull();
  });

  it("does not let a super admin into house workspaces (no impersonation)", async () => {
    expect((await admin.client.get(`/api/v1/manage/houses/${houseA.slug}/dashboard`)).status).toBe(404);
  });

  it("requires authentication and the platform role for admin endpoints", async () => {
    expect((await new Client(app).get("/api/v1/admin/houses")).status).toBe(401);
    expect((await ownerA.client.get("/api/v1/admin/houses")).status).toBe(403);
    expect((await admin.client.get("/api/v1/admin/houses")).status).toBe(200);
  });

  /* ------------------------- permissions ------------------------- */

  it("enforces role permissions server-side", async () => {
    const base = `/api/v1/manage/houses/${houseA.slug}`;
    expect((await viewerA.client.get(`${base}/dashboard`)).status).toBe(200);
    expect((await viewerA.client.post(`${base}/auctions`, auctionInput())).status).toBe(403);
    expect((await viewerA.client.get(`${base}/team`)).status).toBe(403);
    expect((await editorA.client.post(`${base}/auctions`, auctionInput({ title: "Editor draft" }))).status).toBe(201);
    const a = await editorA.client.get(`${base}/auctions`);
    const slug = a.body.items[0].slug;
    expect((await editorA.client.post(`${base}/auctions/${slug}/publish`, { confirm: true })).status).toBe(403);
    expect((await editorA.client.patch(`${base}/settings`, { name: "Hijacked" })).status).toBe(403);
    expect((await editorA.client.get(`${base}/audit`)).status).toBe(403);
  });

  /* ------------------------- escalation ------------------------- */

  it("blocks role escalation attempts", async () => {
    const base = `/api/v1/manage/houses/${houseA.slug}/team`;
    // Nobody can grant OWNER inside a house; managers cannot grant MANAGER; editors cannot invite.
    expect((await ownerA.client.post(`${base}/invitations`, { email: uniqueEmail("x"), role: "OWNER" })).status).toBe(403);
    expect((await managerA.client.post(`${base}/invitations`, { email: uniqueEmail("x"), role: "MANAGER" })).status).toBe(403);
    expect((await editorA.client.post(`${base}/invitations`, { email: uniqueEmail("x"), role: "READ_ONLY" })).status).toBe(403);
    expect((await managerA.client.post(`${base}/invitations`, { email: uniqueEmail("x"), role: "CATALOG_EDITOR" })).status).toBe(201);

    const team = await managerA.client.get(base);
    const self = team.body.members.find((m: { isSelf: boolean }) => m.isSelf);
    const owner = team.body.members.find((m: { role: string }) => m.role === "OWNER");
    const editor = team.body.members.find((m: { user: { email: string } }) => m.user.email === editorA.email);
    // Self-promotion and acting on a higher role are refused.
    expect((await managerA.client.patch(`${base}/members/${self.id}`, { role: "OWNER" })).status).toBe(403);
    expect((await managerA.client.patch(`${base}/members/${owner.id}`, { role: "READ_ONLY" })).status).toBe(403);
    expect((await managerA.client.delete(`${base}/members/${owner.id}`)).status).toBe(403);
    expect((await managerA.client.patch(`${base}/members/${editor.id}`, { role: "MANAGER" })).status).toBe(403);
    // Allowed: manager demotes an editor to read-only.
    expect((await managerA.client.patch(`${base}/members/${editor.id}`, { role: "READ_ONLY" })).status).toBe(204);
    expect((await managerA.client.patch(`${base}/members/${editor.id}`, { role: "CATALOG_EDITOR" })).status).toBe(204);
    // A forged membership id from another house is not found.
    const prisma = app.get(PrismaService).client;
    const bMember = await prisma.houseMembership.findFirstOrThrow({ where: { houseId: houseB.id } });
    expect((await ownerA.client.patch(`${base}/members/${bMember.id}`, { role: "READ_ONLY" })).status).toBe(404);
  });

  /* --------------------- admin + invitations --------------------- */

  it("platform admin creates a house and invites the initial owner, who accepts", async () => {
    const slug = uniqueSlug("admin-made");
    const created = await admin.client.post("/api/v1/admin/houses", { slug, name: "Admin-made House", timezone: "Asia/Jerusalem", countryCode: "IL" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ slug, status: "ACTIVE", publicationStatus: "DRAFT", memberCount: 0 });
    const ownerEmail = uniqueEmail("invited-owner");
    expect((await admin.client.post(`/api/v1/admin/houses/${slug}/owner-invitations`, { email: ownerEmail })).status).toBe(201);
    const link = linkIn(await lastMail(app, ownerEmail, "invitation"));
    const token = link.split("/invite/")[1]!;

    const preview = await new Client(app).get(`/api/v1/invitations/${token}`);
    expect(preview.body).toMatchObject({ role: "OWNER", status: "PENDING", house: { slug } });

    // Someone else signed in cannot accept it.
    expect((await ownerA.client.post(`/api/v1/invitations/${token}/accept`, {})).status).toBe(403);

    // The invitee registers (not yet verified) and accepts — the token proves inbox ownership.
    const signUp = await new Client(app).post("/api/auth/sign-up/email", { email: ownerEmail, password: "Owner-Pass-123", name: "Invited Owner" });
    expect(signUp.status).toBe(200);
    const verifyLink = linkIn(await lastMail(app, ownerEmail, "verify_email"));
    const verified = await new Client(app).get(verifyLink.replace(ORIGIN, ""));
    const owner = new Client(app, (verified.headers["set-cookie"] as unknown as string[]).map((c) => c.split(";")[0]).join("; "));
    const accept = await owner.post(`/api/v1/invitations/${token}/accept`, {});
    expect(accept.status).toBe(200);
    expect(accept.body).toEqual({ houseSlug: slug, role: "OWNER" });
    expect((await owner.post(`/api/v1/invitations/${token}/accept`, {})).status).toBe(409);
    expect((await owner.get(`/api/v1/manage/houses/${slug}/dashboard`)).status).toBe(200);
    const me = await owner.get("/api/v1/me");
    expect(me.body.memberships[0]).toMatchObject({ role: "OWNER", house: { slug } });

    const members = await admin.client.get(`/api/v1/admin/houses/${slug}/members`);
    expect(members.body.members).toHaveLength(1);
    const audit = await admin.client.get(`/api/v1/admin/audit?house=${slug}`);
    expect(audit.body.items.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(["admin.house_created", "team.invited", "team.invitation_accepted"]));
  });

  it("suspending a house hides it publicly and makes the workspace read-only", async () => {
    const house = await makeHouse(app, "suspend", true);
    const owner = await makeUser(app, { tag: "suspend-owner", houseId: house.id, role: "OWNER" });
    expect((await new Client(app).get(`/api/v1/houses/${house.slug}`)).status).toBe(200);
    expect((await admin.client.post(`/api/v1/admin/houses/${house.slug}/suspend`, { reason: "Compliance review" })).status).toBe(200);
    expect((await new Client(app).get(`/api/v1/houses/${house.slug}`)).status).toBe(404);
    expect((await owner.client.get(`/api/v1/manage/houses/${house.slug}/dashboard`)).status).toBe(200);
    const blocked = await owner.client.post(`/api/v1/manage/houses/${house.slug}/auctions`, auctionInput());
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.message).toBe("HOUSE_SUSPENDED");
    expect((await admin.client.post(`/api/v1/admin/houses/${house.slug}/activate`, {})).status).toBe(200);
    expect((await owner.client.post(`/api/v1/manage/houses/${house.slug}/auctions`, auctionInput())).status).toBe(201);
    await setHousePublished(app, house.id, false);
  });

  it("records audit events for sensitive house actions", async () => {
    const audit = await ownerA.client.get(`/api/v1/manage/houses/${houseA.slug}/audit`);
    expect(audit.status).toBe(200);
    const actions = audit.body.items.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["auction.created", "team.invited", "team.role_changed"]));
    // House audit is tenant-scoped: house B's events never appear.
    expect(audit.body.items.every((e: { house: { slug: string } | null }) => !e.house || e.house.slug === houseA.slug)).toBe(true);
  });
});
