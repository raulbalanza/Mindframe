import { expect, test } from "@playwright/test";
import { join, newPage } from "./helpers.ts";

test("turn private pages off and on", async ({ page, browser }) => {
  const bob = await join(page, browser, "Priva");
  const section = (name: string) => bob.locator(".tree-head", { hasText: name });
  await expect(section("Private")).toBeVisible();
  const gus = await join(page, browser, "Gustav", "Guest");
  await newPage(page, "Kept secret");

  await page.goto("/settings/workspace");
  const setting = page.getByRole("switch", { name: "Private pages" });
  await expect(setting).toBeChecked();
  await setting.click();
  try {
    await expect(setting).not.toBeChecked();
    await page.screenshot({ path: "test-results/shots/private-setting.png", fullPage: true });
    // Somebody without private pages loses the section at once, without a reload.
    await expect(section("Private")).toHaveCount(0);
    await bob.getByRole("button", { name: "New page", exact: true }).first().click();
    await bob.waitForURL(/\/p\//);
    await expect(section("Workspace")).toBeVisible();
    await bob.getByRole("button", { name: "Share", exact: true }).click();
    const access = bob.getByRole("combobox", { name: "Who can open this page" });
    await expect(access).toHaveValue("workspace");
    await expect(access.locator("option", { hasText: "Only people below" })).toHaveCount(0);
    await bob.screenshot({ path: "test-results/shots/private-off.png" });
    // Pages that were there already stay within reach, but none can be added.
    await expect(page.getByRole("link", { name: "Kept secret" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New page in Private" })).toHaveCount(0);
    // A guest has no place for new pages.
    await gus.goto("/");
    await expect(gus.getByRole("heading", { name: /Gustav/ })).toBeVisible();
    await expect(gus.getByRole("button", { name: "New page" })).toHaveCount(0);
    await page.goto("/settings/import");
    await expect(page.getByRole("radio", { name: "Leave them out" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "Keep them private" })).toHaveCount(0);
  } finally {
    await page.goto("/settings/workspace");
    if (!(await setting.isChecked())) await setting.click();
    await expect(setting).toBeChecked();
  }
  await expect(section("Private")).toBeVisible();
});
