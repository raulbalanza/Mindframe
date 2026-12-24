import { expect, test } from "@playwright/test";
import { body } from "./helpers.ts";

test("dark mode is remembered", async ({ page }) => {
  await page.goto("/settings/account");
  await page.getByRole("combobox", { name: "Appearance" }).selectOption("dark");
  await page.goto("/");
  await page.getByRole("link", { name: "Getting started" }).first().click();
  await expect(body(page)).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.querySelector(".sheet")!).backgroundColor)).not.toBe("rgb(255, 255, 255)");
  await page.getByRole("tab", { name: "By status" }).click();
  await page.locator(".board").scrollIntoViewIfNeeded();
  await expect(page.locator(".card").first()).toBeVisible();
  await page.screenshot({ path: "test-results/shots/dark.png" });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  test("the sidebar opens over the page and steps aside", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /Ada/ })).toBeVisible();
    await page.screenshot({ path: "test-results/shots/phone-home.png" });
    await page.getByRole("button", { name: "Open sidebar" }).tap();
    await expect(page.getByRole("link", { name: "Templates" })).toBeInViewport();
    await page.waitForTimeout(300);
    await page.screenshot({ path: "test-results/shots/phone-sidebar.png" });
    await page.locator(".tree").getByRole("link", { name: "Getting started" }).first().tap();
    await expect(body(page)).toBeVisible();
    await expect(page.getByRole("link", { name: "Templates" })).not.toBeInViewport();
    // Nothing may push the page wider than the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: "test-results/shots/phone-page.png" });
  });
});
