import { expect, type Page, test } from "@playwright/test";
import { DEV_PASSWORD, expectNoHorizontalOverflow } from "./helpers";

/**
 * Phase 04.6 acceptance scenarios (seeded fictional test data, isolated e2e database):
 * return-to-page sign-in, favourites across devices, management in a separate interface opened in
 * a new tab with the same session, server-side permissions, mobile catalogue and finished-sale
 * presentation.
 */
const LOT = "/he/houses/beit-arava/auctions/highlights-2026/lots/1";
const PAST = "/he/houses/northlight-auctions/auctions/prints-maps-autumn";

// These scenarios share demo accounts (favourites of one buyer): run them once, on desktop, in order.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "desktop project only");
});
test.describe.configure({ mode: "serial" });

async function signInHere(page: Page, email: string) {
  await page.getByTestId("sign-in-link").click();
  await expect(page).toHaveURL(/\/he\/login\?next=/);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(DEV_PASSWORD);
  await page.getByTestId("login-form").getByRole("button").click();
}

async function openAccountMenu(page: Page) {
  await expect(async () => {
    await page.getByTestId("account-chip").click();
    await expect(page.getByTestId("account-menu")).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

test.describe("Phase 04.6 — public site and management separation", () => {
  test("scenario 1+6: buyer signs in from a lot, returns to it, favourite syncs to another device", async ({ page, browser }) => {
    await page.goto(LOT);
    await signInHere(page, "buyer@find.example");
    await expect(page).toHaveURL(new RegExp(`${LOT}$`));
    const heart = page.locator(".f-lotactions").getByTestId("favorite-toggle");
    await expect(heart).toBeEnabled();
    if ((await heart.getAttribute("aria-pressed")) === "true") {
      await heart.click();
      await expect(heart).toHaveAttribute("aria-pressed", "false");
    }
    await heart.click();
    await expect(heart).toHaveAttribute("aria-pressed", "true");
    await page.goto("/he/account/favorites");
    await expect(page.getByTestId("lot-grid")).toContainText("1");

    // Second device: a fresh browser context signs in and sees the same favourite.
    const other = await (await browser.newContext()).newPage();
    await other.goto(LOT);
    await signInHere(other, "buyer@find.example");
    await expect(other.locator(".f-lotactions").getByTestId("favorite-toggle")).toHaveAttribute("aria-pressed", "true");
    // Removing it there is visible here after reload.
    await other.locator(".f-lotactions").getByTestId("favorite-toggle").click();
    await expect(other.locator(".f-lotactions").getByTestId("favorite-toggle")).toHaveAttribute("aria-pressed", "false");
    await page.goto(LOT);
    await expect(page.locator(".f-lotactions").getByTestId("favorite-toggle")).toHaveAttribute("aria-pressed", "false");
  });

  test("scenario 2: a manager signs in on the public site, stays there, opens management in a new tab without signing in again", async ({ page, context }) => {
    await page.goto("/he/lots");
    await signInHere(page, "owner@beit-arava.example");
    await expect(page).toHaveURL(/\/he\/lots/); // no automatic redirect into management
    await expect(page.getByRole("search").first()).toBeVisible(); // public functions available
    await openAccountMenu(page);
    const link = page.getByTestId("management-link");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    // Workspaces are chosen inside management, not listed in the public menu.
    await expect(page.getByTestId("account-menu")).not.toContainText("בית ארבה");
    const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
    await tab.waitForLoadState();
    await expect(tab).toHaveURL(/\/he\/management\/houses\/beit-arava/); // single house → opened directly
    await expect(tab.locator(".m-top")).toBeVisible();
    await expect(tab.getByTestId("workspace-switcher")).toContainText("בית ארבה");
    // The public layout is not part of management.
    await expect(tab.locator(".f-footer, footer")).toHaveCount(0);
    await expect(tab.getByRole("search")).toHaveCount(0);
    await expect(tab.getByTestId("back-to-site")).toBeVisible();
    // The original tab is still on the public site.
    await expect(page).toHaveURL(/\/he\/lots/);
  });

  test("scenario 3: permissions are enforced by the server", async ({ browser }) => {
    const as = async (email: string) => {
      const p = await (await browser.newContext()).newPage();
      await p.goto(`/he/login?next=${encodeURIComponent("/he")}`);
      await p.locator("#email").fill(email);
      await p.locator("#password").fill(DEV_PASSWORD);
      await p.getByTestId("login-form").getByRole("button").click();
      await expect(p).toHaveURL(/\/he$/);
      return p;
    };
    const buyer = await as("buyer@find.example");
    expect((await buyer.goto("/he/management"))?.status()).toBe(404);
    expect((await buyer.request.get("/api/v1/manage/houses/beit-arava/dashboard")).status()).toBe(404);
    const shaked = await as("owner@shaked.example");
    expect((await shaked.goto("/he/management/houses/beit-arava"))?.status()).toBe(404);
    expect((await shaked.request.get("/api/v1/manage/houses/beit-arava/auctions")).status()).toBe(404);
    const viewer = await as("viewer@beit-arava.example");
    const edit = await viewer.request.patch("/api/v1/manage/houses/beit-arava/auctions/highlights-2026", { data: { title: "hijack" }, headers: { origin: new URL(viewer.url()).origin } });
    expect(edit.status()).toBe(403);
    const auctioneer = await as("auctioneer@beit-arava.example");
    expect((await auctioneer.goto("/he/management/platform"))?.status()).toBe(404);
    expect((await auctioneer.request.get("/api/v1/admin/overview")).status()).toBe(403);
  });
});

test.describe("Phase 04.6 — catalogue and results", () => {
  test("scenario 4: catalogue at 390px — one column, whole images, filters, item navigation", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/he/houses/beit-arava/auctions/highlights-2026");
    const grid = page.getByTestId("lot-grid");
    await expect(grid).toBeVisible();
    const columns = await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
    expect(columns).toBe(1);
    const fit = await grid.locator("img").first().evaluate((img) => getComputedStyle(img).objectFit);
    expect(fit).toBe("contain");
    await expectNoHorizontalOverflow(page);
    await page.locator("#cat-q").fill("1");
    await page.locator("#cat-q").press("Enter");
    await expect(page).toHaveURL(/q=1/);
    await expect(page.getByTestId("result-count")).toBeVisible();
    await page.goto(LOT);
    await expect(page.getByTestId("next-lot")).toBeVisible();
    await page.getByTestId("next-lot").click();
    await expect(page).toHaveURL(/\/lots\/2$/);
    await expectNoHorizontalOverflow(page);
  });

  test("scenario 5: finished sale — clear results, no opening price as result, no participation or bidding", async ({ page }) => {
    await page.goto(PAST);
    await expect(page.getByTestId("auction-phase")).toHaveAttribute("data-phase", "ENDED");
    await expect(page.getByTestId("participation")).toHaveCount(0);
    await expect(page.getByTestId("countdown")).toHaveCount(0);
    await expect(page.getByTestId("enter-live-room")).toHaveCount(0);
    const cards = page.getByTestId("lot-card");
    const soldNoPrice = cards.filter({ has: page.locator('[data-result="sold"]') }).first();
    await expect(soldNoPrice).toContainText("נמכר");
    await expect(soldNoPrice).toContainText("המחיר לא פורסם");
    await expect(soldNoPrice.locator(".f-result__amount")).toHaveCount(0);
    await expect(cards.filter({ has: page.locator('[data-result="unsold"]') }).first()).toContainText("לא נמכר");
    // Phase 04.7: a finished catalogue shows results only — the opening price and estimate are
    // history on the lot page, never repeated on the cards.
    for (const card of await cards.all()) {
      await expect(card).not.toContainText("מחיר פתיחה");
      await expect(card).not.toContainText("הערכה");
    }
    await page.goto(`${PAST}/lots/3`);
    await expect(page.getByTestId("bid-box")).toHaveAttribute("data-result", "UNSOLD");
    await expect(page.getByTestId("bid-box")).toContainText("לא נמכר");
    await expect(page.getByTestId("bid-button")).toHaveCount(0);
    await expect(page.getByTestId("ask-house")).toHaveCount(0);
    // Result filter is kept in the URL.
    await page.goto(`${PAST}?result=unsold`);
    await expect(page.getByTestId("lot-card")).toHaveCount(1);
  });
});
