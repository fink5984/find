import path from "node:path";
import { expect, test } from "@playwright/test";
import { DEV_PASSWORD, expectNoHorizontalOverflow, login, mailLink, NEW_PASSWORD, pathOf } from "./helpers";

/**
 * Package 02 acceptance workflow (fictional data):
 * Super Admin creates an auction house → owner is invited, registers, verifies and accepts →
 * creates an auction → imports a catalogue → uploads and associates images → previews →
 * publishes → the auction is public → a buyer requests participation → the house approves.
 */
test.describe("auction house workflow", () => {
  test.skip(({ isMobile }) => isMobile, "full workflow runs on desktop; responsive checks live in workspace.spec.ts");
  test.setTimeout(300_000);

  test("admin → owner → catalogue → publish → buyer approved", async ({ browser, page, request }) => {
    expect(DEV_PASSWORD, "DEV_SEED_PASSWORD must be set").not.toBe("");
    const run = Date.now().toString(36);
    const houseSlug = `e2e-ofek-${run}`;
    const ownerEmail = `owner.${run}@e2e.example`;
    const buyerEmail = `buyer.${run}@e2e.example`;

    /* 1. Super admin creates the house and invites the owner -------------- */
    await login(page, "admin@find.example");
    await page.goto("/he/management/platform/houses");
    const create = page.getByTestId("create-house");
    await create.locator("#house-name").fill("גלריה אופק (בדיקה)");
    await create.locator("#house-slug").fill(houseSlug);
    await create.getByRole("button", { name: "יצירה" }).click();
    await expect(page).toHaveURL(new RegExp(`/he/management/platform/houses/${houseSlug}$`));
    await page.locator("#owner-email").fill(ownerEmail);
    await page.getByTestId("invite-owner").getByRole("button").click();
    await expect(page.getByText("הזמנת הבעלים נשלחה.")).toBeVisible();

    /* 2. Owner registers from the invitation and accepts -------------------- */
    const ownerCtx = await browser.newContext();
    const owner = await ownerCtx.newPage();
    await owner.goto(pathOf(await mailLink(request, ownerEmail, "invitation")));
    await expect(owner.getByRole("heading", { name: "הזמנה לצוות" })).toBeVisible();
    // The invitation's own register link (it carries the invited e-mail), not the header's.
    await owner.getByRole("main").getByRole("link", { name: "הרשמה" }).first().click();
    await owner.locator("#name").fill("נועה בעלים");
    await expect(owner.locator("#email")).toHaveValue(ownerEmail);
    await owner.locator("#password").fill(NEW_PASSWORD);
    await owner.locator('input[name="terms"]').check();
    await owner.getByTestId("register-form").getByRole("button").click();
    await expect(owner.getByText(`שלחנו קישור אימות אל ${ownerEmail}`)).toBeVisible();
    await owner.goto(pathOf(await mailLink(request, ownerEmail, "verify_email")));
    await owner.getByTestId("accept-invitation").click();
    await expect(owner).toHaveURL(new RegExp(`/he/management/houses/${houseSlug}$`));
    await expect(owner.getByRole("navigation", { name: "סביבת עבודה" })).toBeVisible();

    // Make the house profile public.
    await owner.goto(`/he/management/houses/${houseSlug}/settings`);
    await owner.locator("#publicationStatus").selectOption("PUBLISHED");
    // The settings page has several grouped forms: save the profile form.
    await owner.locator("form", { has: owner.locator("#publicationStatus") }).getByRole("button", { name: "שמירה" }).click();
    await expect(owner.getByText("השינויים נשמרו.")).toBeVisible();

    /* 3. Create the auction ----------------------------------------------- */
    await owner.goto(`/he/management/houses/${houseSlug}/auctions/new`);
    await owner.locator("#title").fill("מבחר אמנות ועיצוב — בדיקת קצה");
    await owner.locator("#auctionNumber").fill("E2E1");
    await owner.locator("#description").fill("מכירה דמיונית לבדיקה אוטומטית.");
    await owner.locator("#startsAt").fill("2027-03-15T19:00");
    await owner.locator("#premium").fill("20");
    await owner.locator("#tax").fill("18");
    await owner.locator("#terms").fill("תנאי מכירה לדוגמה.");
    await owner.getByTestId("save-auction").click();
    await expect(owner).toHaveURL(/\/auctions\/[a-z0-9-]+\/catalog$/);
    const auctionSlug = owner.url().match(/\/auctions\/([a-z0-9-]+)\/catalog$/)![1]!;

    /* 4. Import the catalogue --------------------------------------------- */
    await owner.goto(`/he/management/houses/${houseSlug}/auctions/${auctionSlug}/import`);
    const csv = ["Lot,Title,Description,Starting price,Estimate low,Estimate high", "1,כד קרמיקה E2E,כד בעבודת יד,1200,1500,2000", "2,ציור שמן E2E,נוף גלילי,4000,6000,8000", "3,שעון יד E2E,פלדה,900,1200,1600"].join("\r\n");
    await owner.locator("#import-file").setInputFiles({ name: "catalogue.csv", mimeType: "text/csv", buffer: Buffer.from("﻿" + csv, "utf8") });
    await owner.getByTestId("import-upload").click();
    await expect(owner.getByTestId("mapping")).toBeVisible();
    await owner.getByTestId("import-validate").click();
    await expect(owner.getByTestId("import-preview-summary")).toContainText("3 שורות תקינות");
    await owner.getByTestId("import-commit").click();
    await expect(owner.getByTestId("import-summary")).toContainText("3 נוצרו");

    /* 5. Upload images and match them to lots by filename -------------------- */
    await owner.goto(`/he/management/houses/${houseSlug}/auctions/${auctionSlug}/media`);
    // Playwright runs from apps/web.
    const fixtures = ["1.jpg", "2.jpg", "3.jpg"].map((f) => path.resolve("e2e/fixtures", f));
    await owner.getByTestId("media-input").setInputFiles(fixtures);
    await expect(owner.getByTestId("upload-queue").getByText("מוכן")).toHaveCount(3, { timeout: 30_000 });
    await owner.getByTestId("auto-match").click();
    await expect(owner.getByText("3 תמונות שויכו")).toBeVisible();

    await owner.goto(`/he/management/houses/${houseSlug}/auctions/${auctionSlug}/catalog`);
    await expect(owner.getByTestId("lots-table").locator("tbody tr")).toHaveCount(3);
    await expect(owner.getByTestId("lots-table").locator("tbody img")).toHaveCount(3);

    /* 6. Private preview ------------------------------------------------- */
    await owner.goto(`/he/management/houses/${houseSlug}/auctions/${auctionSlug}/preview`);
    const frame = owner.frameLocator('[data-testid="preview-frame"]');
    await expect(frame.getByTestId("private-preview")).toContainText("ציור שמן E2E");
    await owner.getByTestId("preview-mobile").click();
    await expect(owner.getByTestId("preview-frame")).toHaveClass(/f-preview-frame--mobile/);
    // Not public yet.
    expect((await request.get(`/api/v1/houses/${houseSlug}/auctions/${auctionSlug}`)).status()).toBe(404);

    /* 7. Publish ---------------------------------------------------------- */
    await owner.goto(`/he/management/houses/${houseSlug}/auctions/${auctionSlug}/publish`);
    await owner.getByTestId("publish-now").click();
    await owner.getByTestId("publish-confirm-check").check();
    await owner.getByTestId("publish-confirm").click();
    await expect(owner.getByText("המכירה פורסמה.")).toBeVisible();
    await expect(owner.getByTestId("view-public")).toBeVisible();

    /* 8. Public marketplace ---------------------------------------------- */
    const buyerCtx = await browser.newContext();
    const buyer = await buyerCtx.newPage();
    await buyer.goto(`/he/houses/${houseSlug}/auctions/${auctionSlug}`);
    await expect(buyer.getByRole("heading", { level: 1 })).toHaveText("מבחר אמנות ועיצוב — בדיקת קצה");
    await expect(buyer.getByTestId("lot-grid").getByRole("article")).toHaveCount(3);
    await expect(buyer.getByTestId("lot-grid").locator('img[src*="/media/u/"]').first()).toBeVisible();
    await expectNoHorizontalOverflow(buyer);
    const publicLot = await (await request.get(`/api/v1/houses/${houseSlug}/auctions/${auctionSlug}/lots/2`)).json();
    expect(JSON.stringify(publicLot)).not.toMatch(/reserve|internalNotes/);

    /* 9. Buyer registers and requests participation ----------------------- */
    await buyer.goto("/he/register");
    await buyer.locator("#name").fill("דנה קונה");
    await buyer.locator("#email").fill(buyerEmail);
    await buyer.locator("#password").fill(NEW_PASSWORD);
    await buyer.locator('input[name="terms"]').check();
    await buyer.getByTestId("register-form").getByRole("button").click();
    await expect(buyer.getByText(`שלחנו קישור אימות אל ${buyerEmail}`)).toBeVisible();
    await buyer.goto(pathOf(await mailLink(request, buyerEmail, "verify_email")));
    await expect(buyer).toHaveURL(/\/he\/account/);
    await buyer.goto(`/he/houses/${houseSlug}/auctions/${auctionSlug}`);
    await buyer.locator("#participation-message").fill("אספנית קרמיקה, מבקשת להשתתף.");
    await buyer.getByTestId("request-participation").click();
    await expect(buyer.getByTestId("participation").getByText("ממתינה לבדיקה")).toBeVisible();

    /* 10. The house approves the buyer with a bidding limit ----------------- */
    await owner.goto(`/he/management/houses/${houseSlug}/bidders`);
    await owner.getByTestId(`review-${buyerEmail}`).click();
    await owner.locator("#limit").fill("50000");
    await owner.getByTestId("decision-approve").click();
    await expect(owner.getByRole("dialog").getByText("מאושרת").first()).toBeVisible();

    await buyer.goto("/he/account/registrations");
    await expect(buyer.getByTestId("my-registrations")).toContainText("מאושרת");
    await expect(buyer.getByTestId("my-registrations")).toContainText("50,000");

    /* 11. Package 03: the house opens bidding (staff engine API — the auctioneer UI is package 04)
     *     and the approved buyer bids on the lot page; nothing is shown as accepted before the
     *     server confirms it. */
    const origin = new URL(owner.url()).origin;
    const engine = (p: string, data: Record<string, unknown>) => owner.request.post(`/api/v1/manage/houses/${houseSlug}/auctions/${auctionSlug}${p}`, { data, headers: { origin } });
    expect((await engine("/engine/commands", { command: "START", idempotencyKey: `e2e-start-${run}` })).status()).toBe(200);
    expect((await engine("/lots/1/engine/commands", { command: "OPEN", idempotencyKey: `e2e-open-${run}` })).status()).toBe(200);
    await buyer.goto(`/he/houses/${houseSlug}/auctions/${auctionSlug}/lots/1`);
    await expect(buyer.getByTestId("current-price")).toContainText("1,200");
    await expect(buyer.getByText("עדיין אין הצעות")).toBeVisible();
    await buyer.locator("#bid-1").fill("1,200");
    await buyer.getByTestId("bid-button").click();
    await expect(buyer.getByRole("dialog")).toContainText("1,200");
    await buyer.getByTestId("confirm-bid").click();
    await expect(buyer.getByText("ההצעה התקבלה.")).toBeVisible();
    await expect(buyer.getByText("אתם מובילים")).toBeVisible();
    await expect(buyer.getByText("הצעה אחת")).toBeVisible();
    // The leader cannot bid against itself: the server's localized reason is shown.
    await buyer.locator("#bid-1").fill("1,300");
    await buyer.getByTestId("bid-button").click();
    await buyer.getByTestId("confirm-bid").click();
    await expect(buyer.getByText("אתם כבר מובילים")).toBeVisible();
    await expect(buyer.getByTestId("current-price")).toContainText("1,200");
    await expectNoHorizontalOverflow(buyer);

    /* 12. Package 04: the live studio on a second, live-format auction of the same house.
     *     Four synchronised interfaces: clerk studio, auctioneer view, buyer room, hall display. */
    const h = { origin };
    const mgr = `/api/v1/manage/houses/${houseSlug}`;
    const created = await owner.request.post(`${mgr}/auctions`, { data: { title: "מכירה חיה — בדיקת קצה", format: "LIVE", currency: "ILS", timezone: "Asia/Jerusalem", startsAt: "2027-04-01T17:00:00.000Z", terms: "תנאים." }, headers: h });
    expect(created.status(), await created.text()).toBe(201);
    const live = ((await created.json()) as { slug: string }).slug;
    for (const [n, title] of [["1", "פסל ברונזה E2E"], ["2", "תחריט E2E"]] as const) {
      const lot = await owner.request.post(`${mgr}/auctions/${live}/lots`, { data: { lotNumber: n, title, startingPriceMinor: "100000" }, headers: h });
      expect(lot.status(), await lot.text()).toBe(201);
    }
    const pub = await owner.request.post(`${mgr}/auctions/${live}/publish`, { data: { confirm: true }, headers: h });
    expect(pub.status(), await pub.text()).toBe(200);
    const reg = await buyer.request.post("/api/v1/me/registrations", { data: { houseSlug, auctionSlug: live }, headers: h });
    expect(reg.status(), await reg.text()).toBeLessThan(300);
    const regId = ((await reg.json()) as { id: string }).id;
    expect((await owner.request.post(`${mgr}/registrations/${regId}/decision`, { data: { action: "approve" }, headers: h })).status()).toBe(200);
    const liveApi = `${mgr}/auctions/${live}/live`;
    expect((await owner.request.post(liveApi, { data: {}, headers: h })).status()).toBe(201);
    expect((await owner.request.post(`${liveApi}/ready`, { data: { ready: true }, headers: h })).status()).toBe(200);
    const display = await owner.request.post(`${liveApi}/displays`, { data: { label: "Main hall", mode: "PRICE" }, headers: h });
    const secret = ((await display.json()) as { secret: string }).secret;

    await owner.goto(`/he/management/houses/${houseSlug}/auctions/${live}/live/studio`);
    await owner.getByTestId("acquire-control").click();
    await expect(owner.getByTestId("control-bar")).toHaveAttribute("data-held", "yes");
    await owner.getByTestId("cmd-START").click();
    await expect(owner.getByTestId("staff-session-status")).toHaveText("בשידור חי");

    const auctioneer = await ownerCtx.newPage();
    await auctioneer.goto(`/he/management/houses/${houseSlug}/auctions/${live}/live/auctioneer`);
    await buyer.goto(`/he/houses/${houseSlug}/auctions/${live}/live`);
    await expect(buyer.getByTestId("live-session-status")).toHaveText("בשידור חי");
    const hallCtx = await browser.newContext();
    const hall = await hallCtx.newPage();
    await hall.goto(`/he/hall#token=${secret}`);
    await expect(hall.getByTestId("hall-display")).toHaveAttribute("data-status", "LIVE");
    // The video player is mounted once; without a configured provider it says so (no fake stream).
    const video = buyer.getByTestId("video-player");
    await expect(video).toContainText("שידור וידאו אינו מוגדר במערכת זו.");
    await video.evaluate((el) => el.setAttribute("data-mounted-marker", "first"));

    await owner.getByTestId("cmd-OPEN_NEXT").click();
    for (const p of [buyer, auctioneer]) await expect(p.getByTestId("live-price-block")).toHaveAttribute("data-lot", "1");
    await buyer.locator("#bid-1").fill("1,000");
    await buyer.getByTestId("bid-button").click();
    await buyer.getByTestId("confirm-bid").click();
    await expect(buyer.getByText("ההצעה התקבלה.")).toBeVisible();
    for (const p of [buyer, owner, auctioneer]) await expect(p.getByTestId("live-current-price")).toContainText("1,000");
    await expect(hall.getByTestId("hall-price")).toContainText("1,000");

    await owner.getByTestId("cmd-GOING_ONCE").click();
    for (const p of [buyer, auctioneer]) await expect(p.getByTestId("closing-call")).toHaveText("פעם ראשונה");
    await expect(hall.getByTestId("hall-price")).toContainText("פעם ראשונה");
    await owner.getByTestId("cmd-GOING_TWICE").click();
    await expect(buyer.getByTestId("closing-call")).toHaveText("פעם שנייה");
    await owner.getByTestId("cmd-SELL").click();
    await owner.getByTestId("confirm-action").click();
    for (const p of [buyer, owner, auctioneer]) await expect(p.getByTestId("live-price-block")).toHaveAttribute("data-status", "SOLD");
    await expect(hall.getByTestId("hall-price")).toContainText("נמכר");

    // Next lot: the same video element is still mounted (no reconnect on lot transitions).
    await owner.getByTestId("cmd-OPEN_NEXT").click();
    await expect(buyer.getByTestId("live-price-block")).toHaveAttribute("data-lot", "2");
    await expect(buyer.getByTestId("video-player")).toHaveAttribute("data-mounted-marker", "first");
    await expectNoHorizontalOverflow(buyer);
    await buyer.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalOverflow(buyer);

    await hallCtx.close();
    await ownerCtx.close();
    await buyerCtx.close();
  });
});
