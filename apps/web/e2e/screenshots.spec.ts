import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { DEV_PASSWORD } from "./helpers";

/**
 * Real screenshots of the implementation on the isolated test stack (seeded fictional test data),
 * saved to docs/screenshots/<SCREENSHOTS_DIR> (default phase-04-7). Runs only on demand:
 *   SCREENSHOTS=1 pnpm --filter @find/web test:e2e e2e/screenshots.spec.ts --project desktop
 * Screens with real catalogue content (historical sales and their images) are captured separately
 * from the development data with scripts/visual-qa.mjs.
 */
const OUT = path.resolve("../../docs/screenshots", process.env.SCREENSHOTS_DIR ?? "phase-04-7");
test.skip(!process.env.SCREENSHOTS, "screenshots are taken on demand (SCREENSHOTS=1)");
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "desktop project drives both viewports");
});
test.describe.configure({ mode: "serial" });

async function shot(page: Page, name: string, fullPage = false) {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });
}

async function signIn(page: Page, email: string, next = "/he") {
  await page.goto(`/he/login?next=${encodeURIComponent(next)}`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(DEV_PASSWORD);
  await page.getByTestId("login-form").getByRole("button").click();
  await expect(page).toHaveURL(new RegExp(next.replace(/[/?]/g, (c) => `\\${c}`)));
}

const desktop = { viewport: { width: 1440, height: 900 } };
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

test("public: upcoming catalogue, filters sheet, search", async ({ browser }) => {
  const desk = await (await browser.newContext(desktop)).newPage();
  await desk.goto("/he/houses/beit-arava/auctions/highlights-2026");
  await shot(desk, "t01-upcoming-catalogue-desktop");
  await desk.goto("/he/lots?q=%D7%9B%D7%93");
  await shot(desk, "t02-search-results-desktop");
  const mob = await (await browser.newContext(phone)).newPage();
  await mob.goto("/he/houses/beit-arava/auctions/highlights-2026");
  await mob.getByTestId("lot-grid").scrollIntoViewIfNeeded();
  await shot(mob, "t03-upcoming-catalogue-mobile");
  await mob.getByTestId("filters-toggle").click();
  await shot(mob, "t04-filter-sheet-mobile");
});

test("buyer: account, favourites, notifications", async ({ browser }) => {
  const page = await (await browser.newContext(desktop)).newPage();
  await signIn(page, "buyer@find.example", "/he/account");
  await shot(page, "t05-personal-account");
  await page.goto("/he/account/favorites");
  await shot(page, "t06-favourites");
  await page.goto("/he/account/notifications");
  await shot(page, "t07-notification-centre");
  await page.goto("/he/account/settings");
  await page.getByTestId("mfa-panel").scrollIntoViewIfNeeded();
  await shot(page, "t08-account-security-mfa");
});

test("management: house workspace, catalogue editor, lot editor, sale actions, reports", async ({ browser }) => {
  const page = await (await browser.newContext(desktop)).newPage();
  await signIn(page, "owner@beit-arava.example", "/he/lots");
  await page.goto("/he/management/houses/beit-arava");
  await shot(page, "t09-management-dashboard");
  await page.goto("/he/management/houses/beit-arava/auctions/highlights-2026/catalog");
  await shot(page, "t10-catalogue-management");
  // The lot title in the table opens the editor.
  await page.getByTestId("lots-table").locator("tbody tr").first().locator("button.f-textbtn").first().click();
  await page.getByTestId("lot-editor").waitFor();
  await shot(page, "t11-lot-editor");
  await page.goto("/he/management/houses/beit-arava/auctions/highlights-2026");
  await page.getByTestId("duplicate-auction").click();
  await shot(page, "t12-duplicate-sale-dialog");
  await page.goto("/he/management/houses/beit-arava/reports");
  await shot(page, "t13-reports-export");
});

test("super admin, live room, control room, broadcast studio", async ({ browser }) => {
  const admin = await (await browser.newContext(desktop)).newPage();
  await signIn(admin, "admin@find.example", "/he/management/platform");
  await shot(admin, "t14-super-admin");
  await admin.goto("/he/management/platform/settings");
  await shot(admin, "t15-super-admin-settings");

  const staff = await (await browser.newContext(desktop)).newPage();
  await signIn(staff, "owner@beit-arava.example", "/he/lots");
  await staff.goto("/he/management/houses/beit-arava/auctions/highlights-2026/live/auctioneer");
  await shot(staff, "t16-live-control-room");
  await staff.goto("/he/management/houses/beit-arava/auctions/highlights-2026/live/broadcast");
  await shot(staff, "t17-broadcast-studio");

  const room = await (await browser.newContext(desktop)).newPage();
  await room.goto("/he/houses/beit-arava/auctions/highlights-2026/live");
  await shot(room, "t18-live-room");
  const roomMobile = await (await browser.newContext(phone)).newPage();
  await roomMobile.goto("/he/houses/beit-arava/auctions/highlights-2026/live");
  await shot(roomMobile, "t19-live-room-mobile");
});
