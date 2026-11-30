-- Fix: the package-02 storage-key CHECK constraints lost their regex escapes when generated
-- ("..", i.e. any two characters, instead of a literal "\.\."), which rejected every key.
-- Re-create them with the intended pattern: no leading "/", no "..", no URL scheme.
-- Forward-only fix; the original migration is left untouched (already applied).

ALTER TABLE "lot_image" DROP CONSTRAINT "lot_image_thumb_key_chk";
ALTER TABLE "lot_image" ADD CONSTRAINT "lot_image_thumb_key_chk" CHECK ("thumb_key" IS NULL OR "thumb_key" !~ '(^/|\.\.|://)');

ALTER TABLE "media_asset" DROP CONSTRAINT "media_asset_keys_chk";
ALTER TABLE "media_asset" ADD CONSTRAINT "media_asset_keys_chk" CHECK (
  "original_key" !~ '(^/|\.\.|://)'
  AND ("display_key" IS NULL OR "display_key" !~ '(^/|\.\.|://)')
  AND ("thumb_key" IS NULL OR "thumb_key" !~ '(^/|\.\.|://)')
);
