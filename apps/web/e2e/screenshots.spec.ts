import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { DEV_PASSWORD } from "./helpers";

/**
 * Real screenshots of the Phase 04.6 implementation (seeded fictional test data), saved to
 * docs/screenshots/phase-04-6. Runs only on demand: SCREENSHOTS=1 pnpm --filter @find/web test:e2e e2e/screenshots.spec.ts
 */
const OUT = path.resolve("../../docs/screenshots/phase-04-6");
test.skip(!process.env.SCREENSHOTS, "screenshots are taken on demand (SCREENSHOTS=1)");
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "desktop project drives both viewports");
});
test.describe.configure({ mode: "serial" });

async function shot(page: Page, name: string) {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false });
}

async function signIn(page: Page, email: string, next = "/he") {
  await page.goto(`/he/login?next=${encodeURIComponent(next)}`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(DEV_PASSWORD);
  await page.getByTestId("login-form").getByRole("button").click();
  await expect(page).toHaveURL(new RegExp(next.replace(/[/?]/g, (c) => `\\${c}`)));
}

test("public site, catalogue, results and account", async ({ browser }) => {
  const desk = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await desk.goto("/he");
  await shot(desk, "01-public-home-desktop");
  const mob = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })).newPage();
  await mob.goto("/he");
  await shot(mob, "02-public-home-mobile");
  await mob.goto("/he/houses/beit-arava/auctions/highlights-2026");
  await mob.getByTestId("lot-grid").scrollIntoViewIfNeeded();
  await shot(mob, "03-catalogue-mobile");
  await desk.goto("/he/houses/northlight-auctions/auctions/prints-maps-autumn");
  await desk.getByTestId("lot-grid").scrollIntoViewIfNeeded();
  await shot(desk, "04-finished-sale-results");
  await desk.goto("/he/houses/northlight-auctions/auctions/prints-maps-autumn/lots/1");
  await shot(desk, "05-lot-sold");
  await desk.goto("/he/houses/northlight-auctions/auctions/prints-maps-autumn/lots/3");
  await shot(desk, "06-lot-unsold");

  await signIn(desk, "buyer@find.example", "/he/account");
  await shot(desk, "07-personal-account");
  await desk.getByTestId("notification-bell").click();
  await shot(desk, "08-notification-centre");
});

test("management entry, management system, super admin, house workspace, live", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signIn(page, "owner@beit-arava.example", "/he/lots");
  await page.getByTestId("account-chip").click();
  await expect(page.getByTestId("account-menu")).toBeVisible();
  await shot(page, "09-account-menu-management-entry");
  await page.goto("/he/management/houses/beit-arava");
  await shot(page, "10-management-system");
  await page.goto("/he/management/houses/beit-arava/auctions/highlights-2026/live/broadcast");
  await shot(page, "12-broadcast-studio");
  await page.goto("/he/management/houses/beit-arava/inquiries");
  await shot(page, "13-house-buyer-questions");

  const admin = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signIn(admin, "admin@find.example", "/he/management/platform");
  await shot(admin, "11-super-admin");
  await admin.goto("/he/management/platform/broadcasts");
  await shot(admin, "14-super-admin-broadcasting");

  const room = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await room.goto("/he/live");
  await shot(room, "15-live-auctions");
});
