-- AlterTable
ALTER TABLE "auction_house" ADD COLUMN     "logo_asset_id" UUID;

-- AddForeignKey
ALTER TABLE "auction_house" ADD CONSTRAINT "auction_house_logo_asset_id_id_fkey" FOREIGN KEY ("logo_asset_id", "id") REFERENCES "media_asset"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
