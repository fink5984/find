/**
 * `pnpm media:set` — attaches a manually supplied image to an auction (cover) or a house (logo).
 *
 *   pnpm media:set --house <slug> --logo <file>
 *   pnpm media:set --house <slug> --auction <auction-slug> --cover <file>
 *
 * The file goes through the normal media pipeline (validation, private original, public WebP
 * display + thumb derivatives). Idempotent per house and content hash. Prints keys/ids only.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { createPrismaClient } from "@find/db";
import { loadConfig } from "../config/app-config.js";
import { CONTENT_TYPE_BY_FORMAT, displayKeyFor, EXTENSION_BY_FORMAT, renderDerivatives, thumbKeyFor } from "../modules/media/image-derivatives.js";
import { createStorage } from "../modules/media/storage.js";

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { house: { type: "string" }, auction: { type: "string" }, logo: { type: "string" }, cover: { type: "string" } } });
  const file = values.logo ?? values.cover;
  if (!values.house || !file || (values.logo ? values.auction || values.cover : !values.auction)) {
    throw new Error("usage: --house <slug> --logo <file>  |  --house <slug> --auction <slug> --cover <file>");
  }
  const config = loadConfig({ ...process.env, JOBS_ENABLED: "false" });
  const prisma = createPrismaClient({ connectionString: config.databaseUrl });
  const storage = createStorage(config);
  try {
    const house = await prisma.auctionHouse.findUnique({ where: { slug: values.house }, select: { id: true } });
    if (!house) throw new Error(`house not found: ${values.house}`);
    const original = await readFile(file);
    const rendered = await renderDerivatives(original);
    if (!rendered.ok) throw new Error(`image rejected: ${rendered.reason}`);

    let asset = await prisma.mediaAsset.findFirst({ where: { houseId: house.id, sha256: rendered.sha256, status: "READY" }, select: { id: true } });
    if (!asset) {
      const assetId = randomUUID();
      const contentType = CONTENT_TYPE_BY_FORMAT[rendered.format]!;
      const originalKey = `originals/${house.id}/${assetId}/original.${EXTENSION_BY_FORMAT[rendered.format]!}`;
      const displayKey = displayKeyFor(house.id, assetId);
      const thumbKey = thumbKeyFor(house.id, assetId);
      await storage.write(originalKey, "private", original, contentType);
      await storage.write(displayKey, "public", rendered.display.data, "image/webp");
      await storage.write(thumbKey, "public", rendered.thumb, "image/webp");
      asset = await prisma.mediaAsset.create({
        data: {
          id: assetId,
          houseId: house.id,
          status: "READY",
          originalFilename: path.basename(file).replace(/[^\w.-]+/g, "_").slice(0, 255),
          contentType,
          byteSize: original.length,
          sha256: rendered.sha256,
          originalKey,
          displayKey,
          thumbKey,
          width: rendered.display.width,
          height: rendered.display.height,
          processedAt: new Date(),
        },
        select: { id: true },
      });
    }

    if (values.logo) {
      await prisma.auctionHouse.update({ where: { id: house.id }, data: { logoAssetId: asset.id } });
      console.warn(`[media:set] logo of ${values.house} → asset ${asset.id}`);
    } else {
      const result = await prisma.auction.updateMany({ where: { houseId: house.id, slug: values.auction! }, data: { coverAssetId: asset.id } });
      if (result.count !== 1) throw new Error(`auction not found: ${values.auction}`);
      console.warn(`[media:set] cover of ${values.house}/${values.auction} → asset ${asset.id}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(`[media:set] failed: ${(error as Error).message}`);
  process.exit(1);
});
