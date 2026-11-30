-- Phase 04.5 fix: the house cover image FK included the house's own primary key in a composite
-- relation, which made Prisma write NULL into auction_house.id on upserts (seed failure). The
-- cover now references media_asset(id) like the logo does; the "same house" rule is enforced by
-- HouseProfileService (asset lookup filtered by house_id and READY status) before every write.
ALTER TABLE "auction_house" DROP CONSTRAINT "auction_house_cover_asset_id_id_fkey";
ALTER TABLE "auction_house" ADD CONSTRAINT "auction_house_cover_asset_id_fkey" FOREIGN KEY ("cover_asset_id") REFERENCES "media_asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
