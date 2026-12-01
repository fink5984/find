/**
 * Visual QA capture (Phase 04.7): screenshots of real pages at several viewport widths.
 *
 *   node scripts/visual-qa.mjs <baseUrl> <outDir> [pages.json]
 *
 * pages.json: [{ "name": "home", "path": "/he", "widths": [390, 1440], "full": false,
 *                "login": "buyer@find.example", "scrollTo": "[data-testid=lot-grid]" }]
 * Read-only: only navigates and screenshots (sign-in uses the development password of seeded
 * fictional accounts, never real credentials).
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const [base = "http://localhost:3000", out = "visual-qa", pagesFile] = process.argv.slice(2);
const pages = pagesFile ? JSON.parse(readFileSync(pagesFile, "utf8")) : [{ name: "home", path: "/he", widths: [390, 1440] }];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const contexts = new Map();

async function contextFor(width, login) {
  const key = `${width}:${login ?? ""}`;
  if (contexts.has(key)) return contexts.get(key);
  const mobile = width < 768;
  const ctx = await browser.newContext({ viewport: { width, height: mobile ? 844 : width >= 1900 ? 1080 : 900 }, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
  if (login) {
    const p = await ctx.newPage();
    await p.goto(`${base}/he/login?next=%2Fhe`);
    await p.locator("#email").fill(login);
    await p.locator("#password").fill(process.env.QA_PASSWORD ?? "");
    await p.getByTestId("login-form").getByRole("button").click();
    await p.waitForURL(/\/he$/, { timeout: 20_000 }).catch(() => undefined);
    await p.close();
  }
  contexts.set(key, ctx);
  return ctx;
}

for (const pg of pages) {
  for (const width of pg.widths ?? [390, 1440]) {
    const ctx = await contextFor(width, pg.login);
    const page = await ctx.newPage();
    try {
      await page.goto(`${base}${pg.path}`, { waitUntil: "networkidle", timeout: 45_000 });
      if (pg.click) await page.locator(pg.click).first().click();
      if (pg.scrollTo) await page.locator(pg.scrollTo).first().scrollIntoViewIfNeeded();
      if (pg.scrollY) await page.evaluate((y) => window.scrollBy(0, y), pg.scrollY);
      await page.waitForTimeout(400);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const file = path.join(out, `${pg.name}-${width}.png`);
      await page.screenshot({ path: file, fullPage: !!pg.full });
      console.log(`${file}${overflow > 0 ? `  OVERFLOW ${overflow}px` : ""}`);
    } catch (e) {
      console.log(`FAILED ${pg.name}-${width}: ${e.message.split("\n")[0]}`);
    } finally {
      await page.close();
    }
  }
}
await browser.close();
