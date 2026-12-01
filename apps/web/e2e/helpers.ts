import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const DEV_PASSWORD = process.env.DEV_SEED_PASSWORD ?? "";
export const NEW_PASSWORD = "E2e-Strong-Pass-2027";

/** Sign in through the real login form. */
export async function login(page: Page, email: string, password = DEV_PASSWORD, locale = "he"): Promise<void> {
  // Phase 04.6: sign-in returns to the page it started from; these flows start from the account.
  await page.goto(`/${locale}/login?next=${encodeURIComponent(`/${locale}/account`)}`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByTestId("login-form").getByRole("button", { name: locale === "he" ? "כניסה" : "Sign in" }).click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/account`));
}

/** Latest captured email link for an address (development capture transport via the API). */
export async function mailLink(request: APIRequestContext, to: string, template: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const res = await request.get(`/api/v1/dev/mailbox?to=${encodeURIComponent(to)}`);
        const mails = (await res.json()) as { template: string; bodyText: string | null }[];
        link = mails.find((m) => m.template === template)?.bodyText?.match(/https?:\/\/\S+/)?.[0];
        return Boolean(link);
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return link!;
}

/** Relative path of an absolute link (the e2e web origin is the Playwright baseURL). */
export const pathOf = (url: string) => {
  const u = new URL(url);
  return u.pathname + u.search;
};

export async function expectNoHorizontalOverflow(page: Page) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
  expect(scrollWidth, `scrollWidth ${scrollWidth} > clientWidth ${clientWidth}`).toBeLessThanOrEqual(clientWidth);
}
