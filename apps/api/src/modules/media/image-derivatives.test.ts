import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { IMPORT_IMAGE_FORMATS, renderDerivatives } from "./image-derivatives.js";

/** Two 200x120 frames stacked vertically, encoded as an animated GIF (pageHeight = frame height). */
async function animatedGif(): Promise<Buffer> {
  const frame = (r: number) => sharp({ create: { width: 200, height: 120, channels: 3, background: { r, g: 40, b: 90 } } }).raw().toBuffer();
  const frames = Buffer.concat([await frame(200), await frame(20)]);
  return sharp(frames, { raw: { width: 200, height: 240, channels: 3, pageHeight: 120 } }).gif({ loop: 0 }).toBuffer();
}

describe("image derivatives", () => {
  it("rejects GIF for staff uploads (unchanged rule)", async () => {
    const gif = await sharp({ create: { width: 120, height: 90, channels: 3, background: "#336699" } }).gif().toBuffer();
    expect(await renderDerivatives(gif)).toMatchObject({ ok: false, reason: "UNSUPPORTED_TYPE" });
  });

  it("accepts GIF from authorized imports and renders static WebP derivatives", async () => {
    const gif = await animatedGif();
    expect((await sharp(gif).metadata()).pages).toBe(2);
    const r = await renderDerivatives(gif, IMPORT_IMAGE_FORMATS);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.format).toBe("gif");
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    const display = await sharp(r.display.data).metadata();
    expect(display.format).toBe("webp");
    expect(display.pages ?? 1).toBe(1);
  });

  it("still rejects non-images and tiny images on import", async () => {
    expect(await renderDerivatives(Buffer.from("<?xml version='1.0'?><Error>AccessDenied</Error>"), IMPORT_IMAGE_FORMATS)).toMatchObject({ ok: false, reason: "NOT_AN_IMAGE" });
    const tiny = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#000" } }).gif().toBuffer();
    expect(await renderDerivatives(tiny, IMPORT_IMAGE_FORMATS)).toMatchObject({ ok: false, reason: "IMAGE_TOO_SMALL" });
  });
});
