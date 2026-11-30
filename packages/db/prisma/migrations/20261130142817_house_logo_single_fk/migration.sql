-- DropForeignKey
ALTER TABLE "auction_house" DROP CONSTRAINT "auction_house_logo_asset_id_id_fkey";

-- AddForeignKey
ALTER TABLE "auction_house" ADD CONSTRAINT "auction_house_logo_asset_id_fkey" FOREIGN KEY ("logo_asset_id") REFERENCES "media_asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tenant rule Prisma cannot model: a house logo must be a media asset of that same house.
CREATE FUNCTION "auction_house_logo_same_house"() RETURNS trigger AS $$
BEGIN
  IF NEW."logo_asset_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "media_asset" m WHERE m."id" = NEW."logo_asset_id" AND m."house_id" = NEW."id") THEN
    RAISE EXCEPTION 'house logo must belong to the same house';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "auction_house_logo_same_house_trg" BEFORE INSERT OR UPDATE OF "logo_asset_id" ON "auction_house"
FOR EACH ROW EXECUTE FUNCTION "auction_house_logo_same_house"();
