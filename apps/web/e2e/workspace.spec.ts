import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

test.describe("identity and workspace UI", () => {
  test("auth pages work in Hebrew (RTL) and English (LTR) without overflow", async ({ page }) => {
    for (const [locale, dir] of [
      ["he", "rtl"],
      ["en", "ltr"],
    ] as const) {
      for (const p of ["login", "register", "forgot-password"]) {
        await page.goto(`/${locale}/${p}`);
        await expect(page.locator("html")).toHaveAttribute("dir", dir);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expectNoHorizontalOverflow(page);
      }
    }
  });

  test("wrong password shows an error and does not sign in", async ({ page }) => {
    await page.goto("/en/login");
    await page.locator("#email").fill("owner@beit-arava.example");
    await page.locator("#password").fill("definitely-wrong-password");
    await page.getByTestId("login-form").getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Incorrect email or password.")).toBeVisible();
    await expect(page).toHaveURL(/\/en\/login/);
  });

  test("owner workspace: dashboard, catalogue editor and team are usable and responsive", async ({ page }) => {
    await login(page, "owner@beit-arava.example");
    await page.goto("/he/management/houses/beit-arava");
    await expect(page.getByRole("navigation", { name: "סביבת עבודה" })).toBeVisible();
    await expect(page.locator(".f-stat")).toHaveCount(6);
    await expectNoHorizontalOverflow(page);
    await page.goto("/he/management/houses/beit-arava/auctions/highlights-2026/catalog");
    await expect(page.getByTestId("lots-table").locator("tbody tr").first()).toBeVisible();
    await page.goto("/he/management/houses/beit-arava/team");
    await expect(page.getByTestId("team-manager")).toContainText("owner@beit-arava.example");
    await page.goto("/en/management/houses/beit-arava");
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Hello");
    await expectNoHorizontalOverflow(page);
  });

  test("read-only staff see no team or editing controls", async ({ page }) => {
    await login(page, "viewer@beit-arava.example");
    await page.goto("/he/management/houses/beit-arava");
    const nav = page.getByRole("navigation", { name: "סביבת עבודה" });
    await expect(nav.getByRole("link", { name: "צוות" })).toHaveCount(0);
    await expect(page.getByTestId("new-auction")).toHaveCount(0);
    await page.goto("/he/management/houses/beit-arava/auctions/highlights-2026/catalog");
    await expect(page.getByTestId("add-lot")).toHaveCount(0);
  });

  test("non-members and buyers cannot open house workspaces or platform admin", async ({ page }) => {
    await login(page, "buyer@find.example");
    expect((await page.goto("/he/management/houses/beit-arava"))?.status()).toBe(404);
    expect((await page.goto("/he/management/platform"))?.status()).toBe(404);
    // No management role at all: the management system does not exist for this user.
    expect((await page.goto("/he/management"))?.status()).toBe(404);
  });

  test("signed-out visitors are sent to sign in", async ({ page }) => {
    await page.goto("/he/management/houses/beit-arava");
    await expect(page).toHaveURL(/\/he\/login\?next=/);
    await page.goto("/he/account");
    await expect(page).toHaveURL(/\/he\/login\?next=/);
  });
});
