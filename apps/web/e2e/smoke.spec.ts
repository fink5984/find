import { expect, test, type Page } from "@playwright/test";

/** Fails if the page is wider than the viewport (horizontal scrolling). */
async function expectNoHorizontalOverflow(page: Page) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, `scrollWidth ${scrollWidth} > clientWidth ${clientWidth}`).toBeLessThanOrEqual(clientWidth);
}

test.describe("public marketplace smoke", () => {
  test("home → auction catalogue → lot", async ({ page }) => {
    await page.goto("/he");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("דברים מיוחדים מוצאים כאן.");
    await expectNoHorizontalOverflow(page);

    // Upcoming auctions section → first auction.
    const upcoming = page.locator("section", { has: page.getByRole("heading", { name: "מכירות קרובות" }) });
    const firstAuction = upcoming.getByRole("link").filter({ hasNotText: "כל המכירות" }).first();
    const auctionTitle = (await firstAuction.textContent())?.trim() ?? "";
    await firstAuction.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(auctionTitle);
    await expect(page.getByTestId("lot-grid")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Catalogue → first lot.
    const firstLot = page.getByTestId("lot-grid").getByRole("link").first();
    const lotTitle = (await firstLot.textContent())?.trim() ?? "";
    await firstLot.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(lotTitle);
    await expect(page.getByTestId("bid-box")).toContainText("₪");
    // The seed sales have no initialised bidding: the button is disabled and explained
    // (package 03 shows the live bid panel only where the house opened bidding).
    await expect(page.getByTestId("bid-button")).toBeDisabled();
    await expect(page.getByText("הגשת הצעות עדיין לא נפתחה")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("search from the header", async ({ page }) => {
    await page.goto("/he");
    const search = page.getByRole("search").first().getByRole("searchbox");
    await search.fill("קרמיקה");
    await search.press("Enter");
    await expect(page).toHaveURL(/\/he\/lots\?q=/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("קרמיקה");
    const cards = page.getByTestId("lot-grid").getByRole("article");
    await expect(cards.first()).toBeVisible();
    expect(await cards.count()).toBeGreaterThan(0);
    await expectNoHorizontalOverflow(page);
  });

  test("search with no results shows the empty state", async ({ page }) => {
    await page.goto("/he/lots?q=zzzz-no-such-lot");
    await expect(page.getByText("לא נמצאו פריטים מתאימים")).toBeVisible();
  });

  test("pagination via query params", async ({ page }) => {
    await page.goto("/he/lots?when=all");
    await expect(page.getByTestId("results-count")).toContainText("33");
    const pager = page.getByRole("navigation", { name: "עמודים" });
    await expect(pager.getByRole("link", { name: "עמוד 1" })).toHaveAttribute("aria-current", "page");
    await pager.getByRole("link", { name: "הבא" }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(page).toHaveURL(/when=all/);
    await expect(pager.getByRole("link", { name: "עמוד 2" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("lot-grid").getByRole("article")).toHaveCount(9);
    await expectNoHorizontalOverflow(page);
  });

  test("lots page defaults to upcoming auctions", async ({ page }) => {
    await page.goto("/he/lots");
    await expect(page.getByTestId("results-count")).toContainText("29");
    await expect(page.getByText("נמכר", { exact: true })).toHaveCount(0);
  });

  test("category filter and sort are reflected in the URL", async ({ page }) => {
    await page.goto("/en/lots?category=watches-jewelry");
    // Scoped to <main>: while streaming, React can briefly keep a hidden copy outside it.
    await expect(page.locator("#main").getByTestId("results-count")).toContainText("6 lots");
    await page.getByLabel("Sort").selectOption("price_desc");
    await expect(page).toHaveURL(/sort=price_desc/);
    await expect(page).toHaveURL(/category=watches-jewelry/);
  });

  test("language switch keeps the page and flips direction", async ({ page }) => {
    await page.goto("/he/houses/beit-arava/auctions/highlights-2026/lots/4A");
    await expect(page.getByTestId("bid-box")).toContainText("מחיר פתיחה");
    await page.getByTestId("locale-switch").click();
    await expect(page).toHaveURL(/\/en\/houses\/beit-arava\/auctions\/highlights-2026\/lots\/4A$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(page.getByTestId("bid-box")).toContainText("Opening price");
    await expectNoHorizontalOverflow(page);
  });

  test("draft and mismatched URLs are real 404s", async ({ page }) => {
    for (const url of [
      "/he/houses/beit-arava/auctions/highlights-2026/lots/9", // draft lot
      "/he/houses/beit-arava/auctions/spring-2027-preview", // draft auction
      "/he/houses/draft-house-preview", // draft house
      "/he/houses/northlight-auctions/auctions/highlights-2026/lots/4A", // lot of another house's auction
      "/he/houses/beit-arava/auctions/judaica-december/lots/4A", // lot of another auction
    ]) {
      const response = await page.goto(url);
      expect(response?.status(), url).toBe(404);
      await expect(page.getByTestId("not-found")).toBeVisible();
    }
  });

  test("drafts never appear in listings", async ({ page }) => {
    await page.goto("/he/lots?pageSize=60&house=beit-arava");
    await expect(page.getByText("פריט בהכנה — טרם פורסם")).toHaveCount(0);
    await page.goto("/he/auctions");
    await expect(page.getByText("מכירת אביב 2027 (טיוטה)")).toHaveCount(0);
    await page.goto("/he/houses");
    await expect(page.getByText("בית מכירות בהקמה (טיוטה)")).toHaveCount(0);
  });

  test("keyboard: skip link moves focus to main content", async ({ page, isMobile }) => {
    test.skip(isMobile, "keyboard navigation is checked on desktop");
    await page.goto("/he");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "דלגו לתוכן הראשי" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main")).toBeFocused();
  });

  test("no horizontal overflow on index pages", async ({ page }) => {
    for (const url of ["/he/auctions", "/he/houses", "/he/houses/beit-arava", "/en/lots", "/en"]) {
      await page.goto(url);
      await expectNoHorizontalOverflow(page);
    }
  });
});
