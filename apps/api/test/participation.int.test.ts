import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { ParticipationService } from "../src/modules/participation/participation.service.js";
import { auctionInput, createTestApp, hasTestDb, lastMail, makeHouse, makeUser, setHousePublished, type TestUser } from "./helpers.js";

describe.skipIf(!hasTestDb)("bidder registration and approvals (PostgreSQL)", () => {
  let app: INestApplication;
  let house: { id: string; slug: string };
  let owner: TestUser;
  let support: TestUser;
  let viewer: TestUser;
  let buyer: TestUser;
  let auctionSlug: string;
  let auctionId: string;
  let base: string;

  beforeAll(async () => {
    app = await createTestApp();
    house = await makeHouse(app, "bidders", true);
    owner = await makeUser(app, { tag: "bid-owner", houseId: house.id, role: "OWNER" });
    support = await makeUser(app, { tag: "bid-support", houseId: house.id, role: "SUPPORT" });
    viewer = await makeUser(app, { tag: "bid-viewer", houseId: house.id, role: "READ_ONLY" });
    buyer = await makeUser(app, { tag: "buyer" });
    base = `/api/v1/manage/houses/${house.slug}`;
    const a = await owner.client.post(`${base}/auctions`, auctionInput({ title: "Registration sale" }));
    auctionSlug = a.body.slug;
    auctionId = a.body.id;
    await owner.client.post(`${base}/auctions/${auctionSlug}/lots`, { lotNumber: "1", title: "Lot", startingPriceMinor: "1000" });
  });
  afterAll(async () => {
    if (house) await setHousePublished(app, house.id, false);
    await app?.close();
  });

  const request = (u: TestUser, message?: string) => u.client.post("/api/v1/me/registrations", { houseSlug: house.slug, auctionSlug, message });

  it("only allows registration for published auctions by verified users", async () => {
    expect((await request(buyer)).status).toBe(404); // still a draft
    await owner.client.post(`${base}/auctions/${auctionSlug}/publish`, { confirm: true });
    const unverified = await makeUser(app, { tag: "unverified", verified: false });
    expect(unverified.client.cookie).toBeNull();
    const prisma = app.get(PrismaService).client;
    // A verified user whose verification was later revoked (edge case) is refused too.
    const flipped = await makeUser(app, { tag: "flipped" });
    await prisma.user.update({ where: { id: flipped.id }, data: { emailVerified: false } });
    const res = await request(flipped);
    expect(res.status).toBe(403);
    expect(res.body.error.message).toBe("EMAIL_NOT_VERIFIED");
  });

  it("runs the full review lifecycle with history, limits and notifications", async () => {
    const created = await request(buyer, "Collector since 2010");
    expect(created.status).toBe(201);
    expect(created.body.status).toBe("PENDING");
    expect((await request(buyer)).status).toBe(409);
    const lookup = await buyer.client.get(`/api/v1/me/registrations/lookup?house=${house.slug}&auction=${auctionSlug}`);
    expect(lookup.body.registration.status).toBe("PENDING");

    const list = await support.client.get(`${base}/registrations?status=PENDING`);
    expect(list.body.items).toHaveLength(1);
    const id = list.body.items[0].id;
    expect(list.body.items[0].bidder.email).toBe(buyer.email);

    // Read-only staff can see but not decide.
    expect((await viewer.client.post(`${base}/registrations/${id}/decision`, { action: "approve" })).status).toBe(403);
    expect((await support.client.post(`${base}/registrations/${id}/decision`, { action: "request_info" })).status).toBe(400);
    const info = await support.client.post(`${base}/registrations/${id}/decision`, { action: "request_info", staffMessage: "Please send ID", internalNote: "first-time bidder" });
    expect(info.body.status).toBe("INFO_REQUESTED");
    expect(await lastMail(app, buyer.email, "registration_update")).toContain("Please send ID");

    const mine = (await buyer.client.get("/api/v1/me/registrations")).body;
    expect(mine[0]).toMatchObject({ status: "INFO_REQUESTED", staffMessage: "Please send ID" });
    expect(JSON.stringify(mine)).not.toContain("first-time bidder"); // internal note never shown to the buyer

    expect((await buyer.client.post(`/api/v1/me/registrations/${id}/respond`, { message: "ID sent by email" })).body.status).toBe("PENDING");
    const approved = await owner.client.post(`${base}/registrations/${id}/decision`, { action: "approve", biddingLimitMinor: "5000000" });
    expect(approved.body).toMatchObject({ status: "APPROVED", biddingLimit: { amountMinor: "5000000", currency: "ILS" }, decidedBy: { name: "Test bid-owner" } });
    expect((await owner.client.post(`${base}/registrations/${id}/decision`, { action: "decline" })).status).toBe(409);

    const elig = await app.get(ParticipationService).getEligibility(buyer.id, auctionId);
    expect(elig).toEqual({ eligible: true, status: "APPROVED", biddingLimit: { amountMinor: "5000000", currency: "ILS" } });

    await owner.client.post(`${base}/registrations/${id}/decision`, { action: "set_limit", biddingLimitMinor: "1000000" });
    await owner.client.post(`${base}/registrations/${id}/decision`, { action: "suspend", staffMessage: "Payment issue" });
    expect((await app.get(ParticipationService).getEligibility(buyer.id, auctionId)).eligible).toBe(false);
    await owner.client.post(`${base}/registrations/${id}/decision`, { action: "reinstate" });
    const revoked = await owner.client.post(`${base}/registrations/${id}/decision`, { action: "revoke" });
    expect(revoked.body.status).toBe("REVOKED");
    const history = revoked.body.history.map((h: { toStatus: string }) => h.toStatus).reverse();
    expect(history).toEqual(["PENDING", "INFO_REQUESTED", "PENDING", "APPROVED", "APPROVED", "SUSPENDED", "APPROVED", "REVOKED"]);
    expect(revoked.body.history.every((h: { occurredAt: string }) => h.occurredAt)).toBe(true);
  });

  it("isolates registrations between houses and blocks self-review", async () => {
    const otherHouse = await makeHouse(app, "bidders-other");
    const otherOwner = await makeUser(app, { tag: "other-owner", houseId: otherHouse.id, role: "OWNER" });
    const reg = (await owner.client.get(`${base}/registrations`)).body.items[0];
    expect((await otherOwner.client.get(`/api/v1/manage/houses/${otherHouse.slug}/registrations/${reg.id}`)).status).toBe(404);
    expect((await otherOwner.client.post(`/api/v1/manage/houses/${otherHouse.slug}/registrations/${reg.id}/decision`, { action: "approve" })).status).toBe(404);

    // Staff applying to their own house's auction cannot approve themselves.
    const self = await request(support);
    expect(self.status).toBe(201);
    const res = await support.client.post(`${base}/registrations/${self.body.id}/decision`, { action: "approve" });
    expect(res.status).toBe(403);
  });

  it("lets buyers withdraw and re-apply", async () => {
    const b2 = await makeUser(app, { tag: "buyer2" });
    const r = await request(b2);
    expect((await b2.client.post(`/api/v1/me/registrations/${r.body.id}/withdraw`, {})).body.status).toBe("WITHDRAWN");
    expect((await request(b2)).body.status).toBe("PENDING");
    expect((await buyer.client.post(`/api/v1/me/registrations/${r.body.id}/withdraw`, {})).status).toBe(404); // not theirs
  });
});
