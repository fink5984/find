import { expect, type Page, test } from "@playwright/test";
import { login } from "./helpers";

/**
 * Phase 04.5: every administration and workspace navigation destination renders real data
 * (no error boundary, no 404), permissions hide what users cannot use, and the 390px layout
 * does not overflow. Read-only: no settings are changed here.
 */
async function visitAll(page: Page, paths: string[]) {
  const overflowing: string[] = [];
  for (const p of paths) {
    const res = await page.goto(p);
    expect(res?.status(), p).toBe(200);
    await expect(page.locator("h1").first(), p).toBeVisible();
    await expect(page.getByText("משהו השתבש"), p).toHaveCount(0);
    const w = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    if (w[0]! > w[1]!) overflowing.push(`${p} (${w[0]} > ${w[1]})`);
  }
  expect(overflowing, "pages wider than the viewport").toEqual([]);
}

test.describe("platform administration and workspace navigation", () => {
  // Each test crawls many server-rendered pages.
  test.setTimeout(150_000);
  test("super admin: every admin destination opens with real data", async ({ page }) => {
    await login(page, "admin@find.example");
    // Retry until the client component has hydrated and the menu opens.
    await expect(async () => {
      await page.getByTestId("account-chip").click();
      await expect(page.getByTestId("account-menu")).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByTestId("management-link")).toHaveAttribute("target", "_blank");
    const base = "/he/management/platform";
    await visitAll(page, [base, `${base}/houses`, `${base}/users`, `${base}/auctions`, `${base}/live`, `${base}/categories`, `${base}/pricing`, `${base}/content`, `${base}/integrations`, `${base}/broadcasts`, `${base}/health`, `${base}/audit`, `${base}/security`, `${base}/settings`, `${base}/houses/beit-arava`]);
    await page.goto(base);
    await expect(page.getByTestId("admin-overview")).toContainText("תוצאות היסטוריות מיובאות");
    await page.goto(`${base}/settings`);
    await expect(page.getByTestId("settings-editor").locator('[data-key="registration.open"]')).toBeVisible();
    await page.goto(`${base}/integrations`);
    // Safe metadata only: never a connection string or secret.
    await expect(page.getByTestId("admin-integrations")).not.toContainText("postgresql://");
    await page.goto("/en/management/platform");
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  });

  test("house owner: workspace destinations and settings groups", async ({ page }) => {
    await login(page, "owner@beit-arava.example");
    const ws = "/he/management/houses/beit-arava";
    await visitAll(page, [ws, `${ws}/auctions`, `${ws}/live`, `${ws}/results`, `${ws}/reports`, `${ws}/settings`, `${ws}/team`, `${ws}/activity`, `${ws}/inquiries`, `${ws}/auctions/highlights-2026/bidding`]);
    await page.goto(`${ws}/settings`);
    await expect(page.getByTestId("settings-editor").locator('[data-group="liveDefaults"]')).toBeVisible();
    await expect(page.getByTestId("settings-editor").locator('[data-group="limits"]')).toBeVisible();
    await expect(page.getByTestId("schedule-editor")).toBeVisible();
    // Super-admin-only areas stay closed to house owners.
    expect((await page.goto("/he/management/platform"))?.status()).toBe(404);
  });
});
