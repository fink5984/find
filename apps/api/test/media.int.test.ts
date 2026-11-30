import { type INestApplication } from "@nestjs/common";
import { zipSync } from "fflate";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { lotNumberFromFilename, MediaService } from "../src/modules/media/media.service.js";
import { auctionInput, type Client, createTestApp, hasTestDb, makeHouse, makeUser, ORIGIN, type TestUser } from "./helpers.js";

const jpeg = (w = 640, h = 480, color = "#b59a72") => sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();

describe("filename → lot number (unit)", () => {
  it.each([
    ["24.jpg", "24", 0],
    ["24A_2.jpg", "24A", 2],
    ["lot-24-3.png", "24", 3],
    ["0007.webp", "7", 0],
    ["24 (2).jpeg", "24", 2],
    ["פריט 12.jpg", "12", 0],
  ])("%s", (name, lot, seq) => {
    expect(lotNumberFromFilename(name)).toEqual({ lotNumber: lot, sequence: seq });
  });
  it("ignores camera names", () => {
    expect(lotNumberFromFilename("IMG_1234.jpg")).toBeNull();
    expect(lotNumberFromFilename("DSC-0001-final-final.jpg")).toBeNull();
  });
});

describe.skipIf(!hasTestDb)("media uploads, processing and association (PostgreSQL)", () => {
  let app: INestApplication;
  let house: { id: string; slug: string };
  let other: { id: string; slug: string };
  let owner: TestUser;
  let otherOwner: TestUser;
  let base: string;
  let auctionSlug: string;

  beforeAll(async () => {
    app = await createTestApp();
    house = await makeHouse(app, "media");
    other = await makeHouse(app, "media-other");
    owner = await makeUser(app, { tag: "media-owner", houseId: house.id, role: "OWNER" });
    otherOwner = await makeUser(app, { tag: "media-other", houseId: other.id, role: "OWNER" });
    base = `/api/v1/manage/houses/${house.slug}`;
    auctionSlug = (await owner.client.post(`${base}/auctions`, auctionInput({ title: "Media target" }))).body.slug;
    for (const n of ["24", "24A", "25"]) await owner.client.post(`${base}/auctions/${auctionSlug}/lots`, { lotNumber: n, title: `Lot ${n}`, startingPriceMinor: "1000" });
  });
  afterAll(async () => {
    await app?.close();
  });

  /** Requests a slot and PUTs the bytes to the signed URL (through the API, as the proxy would). */
  const uploadFile = async (client: Client, houseSlug: string, buf: Buffer, filename: string, contentType = "image/jpeg", kind = "image") => {
    const slot = await client.post(`/api/v1/manage/houses/${houseSlug}/media/uploads`, { filename, contentType, byteSize: buf.length, kind });
    expect(slot.status, JSON.stringify(slot.body)).toBe(201);
    const url = new URL(slot.body.upload.url);
    expect(url.origin).toBe(ORIGIN);
    const put = await request(app.getHttpServer()).put(url.pathname + url.search).set("Content-Type", contentType).send(buf);
    expect(put.status).toBe(204);
    return slot.body.asset.id as string;
  };

  it("uploads directly, validates the real bytes and produces public derivatives", async () => {
    const id = await uploadFile(owner.client, house.slug, await jpeg(2400, 1800), "24.jpg");
    const done = await owner.client.post(`${base}/media/${id}/complete`, {});
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: "READY", suggestedLotNumber: "24", width: 1600, height: 1200 });
    const pub = await request(app.getHttpServer()).get(done.body.displayUrl);
    expect(pub.status).toBe(200);
    expect(pub.headers["content-type"]).toContain("image/webp");
    expect((await request(app.getHttpServer()).get(done.body.thumbnailUrl)).status).toBe(200);
    // The private original is never served publicly.
    const prisma = app.get(PrismaService).client;
    const row = await prisma.mediaAsset.findUniqueOrThrow({ where: { id } });
    expect((await request(app.getHttpServer()).get(`/media/${row.originalKey}`)).status).toBe(404);
  });

  it("rejects disguised, oversized and unsigned uploads", async () => {
    const fake = await uploadFile(owner.client, house.slug, Buffer.from("this is not an image at all".repeat(20)), "25.jpg");
    const res = await owner.client.post(`${base}/media/${fake}/complete`, {});
    expect(res.body).toMatchObject({ status: "REJECTED", rejectReason: "NOT_AN_IMAGE", displayUrl: null });
    expect((await owner.client.post(`${base}/media/uploads`, { filename: "x.gif", contentType: "image/gif", byteSize: 10 })).status).toBe(400);
    expect((await owner.client.post(`${base}/media/uploads`, { filename: "x.jpg", contentType: "image/jpeg", byteSize: 999_999_999 })).status).toBe(400);
    const slot = await owner.client.post(`${base}/media/uploads`, { filename: "y.jpg", contentType: "image/jpeg", byteSize: 100 });
    const url = new URL(slot.body.upload.url);
    const tampered = url.pathname + url.search.replace(/sig=[^&]+/, "sig=AAAA");
    expect((await request(app.getHttpServer()).put(tampered).send(Buffer.alloc(50))).status).toBe(403);
    expect((await owner.client.post(`${base}/media/${slot.body.asset.id}/complete`, {})).status).toBe(409); // nothing uploaded
  });

  it("enforces tenant isolation for assets", async () => {
    const id = await uploadFile(otherOwner.client, other.slug, await jpeg(), "1.jpg");
    await otherOwner.client.post(`/api/v1/manage/houses/${other.slug}/media/${id}/complete`, {});
    expect((await owner.client.get(`${base}/media/${id}`)).status).toBe(404);
    expect((await owner.client.post(`${base}/media/${id}/complete`, {})).status).toBe(404);
    const lot = (await owner.client.get(`${base}/auctions/${auctionSlug}/lots`)).body.items[0];
    const attach = await owner.client.post(`${base}/auctions/${auctionSlug}/lots/${lot.id}/images`, { assetId: id });
    expect(attach.status).toBe(400);
    expect(attach.body.error.details[0].issue).toBe("ASSET_NOT_READY");
  });

  it("ingests a ZIP safely and auto-matches images to lots by filename", async () => {
    const img = new Uint8Array(await jpeg(800, 600, "#7d9aa6"));
    const zip = Buffer.from(
      zipSync({
        "photos/24_1.jpg": img,
        "photos/24_2.jpg": img,
        "photos/24A.jpg": img,
        "photos/IMG_0001.jpg": img,
        "photos/99.jpg": img,
        "photos/readme.txt": new TextEncoder().encode("hello"),
        "../escape.jpg": img,
        "__MACOSX/._24_1.jpg": img,
      }),
    );
    const zipId = await uploadFile(owner.client, house.slug, zip, "photos.zip", "application/zip", "zip");
    const extracted = await owner.client.post(`${base}/media/${zipId}/extract`, {});
    expect(extracted.status, JSON.stringify(extracted.body)).toBe(200);
    expect(extracted.body.created).toHaveLength(5);
    expect(extracted.body.created.every((a: { status: string }) => a.status === "READY")).toBe(true);
    const skipped = extracted.body.skipped.map((s: { name: string; reason: string }) => `${s.name}:${s.reason}`);
    expect(skipped).toEqual(expect.arrayContaining(["photos/readme.txt:UNSUPPORTED_TYPE", "../escape.jpg:UNSAFE_PATH"]));

    const match = await owner.client.post(`${base}/auctions/${auctionSlug}/media/auto-match`, { assetIds: extracted.body.created.map((a: { id: string }) => a.id) });
    expect(match.status).toBe(200);
    expect(match.body.matched.map((m: { lotNumber: string }) => m.lotNumber).sort()).toEqual(["24", "24", "24A"]);
    expect(match.body.unmatched.map((u: { reason: string }) => u.reason).sort()).toEqual(["LOT_NOT_FOUND", "NO_LOT_NUMBER_IN_FILENAME"]);

    const lots = (await owner.client.get(`${base}/auctions/${auctionSlug}/lots`)).body.items;
    const lot24 = lots.find((l: { lotNumber: string }) => l.lotNumber === "24");
    expect(lot24.images).toHaveLength(2);
    // Manual correction: make the second image primary, then remove the first.
    const reordered = await owner.client.put(`${base}/auctions/${auctionSlug}/lots/${lot24.id}/images/order`, { ids: [lot24.images[1].id, lot24.images[0].id] });
    expect(reordered.body.images[0].id).toBe(lot24.images[1].id);
    const detached = await owner.client.delete(`${base}/auctions/${auctionSlug}/lots/${lot24.id}/images/${lot24.images[0].id}`);
    expect(detached.body.images).toHaveLength(1);
    expect(detached.body.images[0].position).toBe(0);
    // An asset in use cannot be deleted.
    expect((await owner.client.delete(`${base}/media/${detached.body.images[0].assetId}`)).status).toBe(409);
  });

  it("rejects unsafe storage keys at the database level", async () => {
    const prisma = app.get(PrismaService).client;
    for (const key of ["../escape.jpg", "/abs/path.jpg", "https://evil.example/x.jpg", "originals/a/../../b.jpg"]) {
      await expect(prisma.mediaAsset.create({ data: { houseId: house.id, originalFilename: "x", contentType: "image/jpeg", byteSize: 1, originalKey: key } }), key).rejects.toThrow();
    }
  });

  it("cleans up only unreferenced stale uploads", async () => {
    const prisma = app.get(PrismaService).client;
    const stale = await prisma.mediaAsset.create({ data: { houseId: house.id, originalFilename: "stale.jpg", contentType: "image/jpeg", byteSize: 10, originalKey: `originals/${house.id}/stale/stale.jpg`, createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    const used = await prisma.lotImage.findFirstOrThrow({ where: { houseId: house.id, assetId: { not: null } } });
    await prisma.mediaAsset.update({ where: { id: used.assetId! }, data: { updatedAt: new Date(Date.now() - 90 * 86_400_000) } });
    await app.get(MediaService).cleanup(new Date());
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe("DELETED");
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: used.assetId! } })).status).toBe("READY");
  });
});
