import { expect, test } from "@playwright/test";
import { EXPORT, inParts } from "../test/notion-export.ts";
import { body } from "./helpers.ts";

// The server does one import at a time.
test.describe.configure({ mode: "serial" });

test("import a backup from Outline", async ({ page }) => {
  await page.goto("/");
  await page.locator(".workspace-button").click();
  await page.getByRole("menuitem", { name: "Workspace settings" }).click();
  await page.getByRole("link", { name: "Import", exact: true }).click();
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
  await page.screenshot({ path: "test-results/shots/import-methods.png" });
  await page.getByRole("link", { name: "Outline" }).click();
  await expect(page.getByRole("heading", { name: "Import from Outline" })).toBeVisible();
  const input = page.locator('input[type="file"]');
  await input.setInputFiles({ name: "notes.zip", mimeType: "application/zip", buffer: Buffer.from("nothing") });
  await expect(page.getByRole("alert")).toContainText("not a zip file");
  await expect(page.locator(".toast")).toHaveCount(0);
  await input.setInputFiles("test/fixtures/outline-export.zip");
  await expect(page.getByRole("heading", { name: "Imported 9 pages and 4 files" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".notes")).toContainText("demo.mp4");
  await page.screenshot({ path: "test-results/shots/outline-import.png", fullPage: true });

  await page.locator(".imported").getByRole("link", { name: "Handbook" }).click();
  await expect(body(page)).toContainText("Welcome to the handbook.");
  await body(page).getByRole("link", { name: "Kitchen sink" }).click();
  const image = body(page).locator(".block-image img").first();
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(10);
  await expect(body(page).locator(".mention.page").first()).toContainText("Travel policy");
  // The page layout has a class of the same name.
  await expect(body(page).locator(".mention.page").first()).toHaveCSS("padding-left", "0px");
  await page.setViewportSize({ width: 1360, height: 1200 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/shots/outline-page.png" });
  await page.locator(".tree").getByRole("link", { name: "Policies" }).first().click();
  await body(page).getByRole("link", { name: "Hand made" }).click();
  await expect(body(page).locator("table")).toContainText("Wide");
  await page.setViewportSize({ width: 1360, height: 1300 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/shots/outline-handmade.png" });
});

test("open private collections to the workspace while importing", async ({ page }) => {
  await page.goto("/settings/import?from=outline");
  await expect(page.getByRole("radio", { name: "Keep them private" })).toBeChecked();
  await page.screenshot({ path: "test-results/shots/import-choice.png", fullPage: true });
  await page.getByRole("radio", { name: "Open them to the workspace" }).check();
  await page.locator('input[type="file"]').setInputFiles("test/fixtures/outline-export.zip");
  const secret = page.locator(".imported li", { hasText: "Board / secret" });
  await expect(secret).toBeVisible();
  await expect(secret).not.toContainText("private");
  await expect(page.locator(".tree-section", { hasText: "Workspace" }).first().getByRole("link", { name: "Board / secret" })).toBeVisible();
});

test("import an export from Notion", async ({ page }) => {
  await page.goto("/settings/import");
  await page.getByRole("link", { name: "Notion" }).click();
  await expect(page.getByRole("heading", { name: "Import from Notion" })).toBeVisible();
  // What another import brought is not shown here.
  await expect(page.getByRole("heading", { name: /^Imported/ })).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Where do you want to import from?" })).toBeVisible();
  await page.getByRole("link", { name: "Markdown or CSV files" }).click();
  await expect(page.getByRole("button", { name: "Choose files" })).toBeVisible();
  await page.getByRole("link", { name: "All ways to import" }).click();
  await page.getByRole("link", { name: "Notion" }).click();
  await expect(page.getByRole("group", { name: "Private pages" })).toBeVisible();
  await page.screenshot({ path: "test-results/shots/notion-options.png", fullPage: true });

  const input = page.locator('input[type="file"]');
  await input.setInputFiles("test/fixtures/outline-export.zip");
  await expect(page.getByRole("alert")).toContainText("no pages from Notion");
  await input.setInputFiles({ name: "Export.zip", mimeType: "application/zip", buffer: Buffer.from(inParts(EXPORT)) });
  await expect(page.getByRole("heading", { name: "Imported 12 pages and 4 files" })).toBeVisible();
  await expect(page.locator(".imported li", { hasText: "Private & Shared" })).toContainText("private");
  await expect(page.locator(".notes")).toContainText("missing.zip");
  await page.screenshot({ path: "test-results/shots/notion-import.png", fullPage: true });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("link", { name: "All ways to import" }).click();
  await expect(page.getByRole("heading", { name: "Imported 12 pages and 4 files" })).toBeVisible();
  await page.screenshot({ path: "test-results/shots/import-methods-dark.png", fullPage: true });
  await page.emulateMedia({ colorScheme: "light" });

  await page.setViewportSize({ width: 1360, height: 2600 });
  await page.locator(".imported").getByRole("link", { name: "Handbook" }).click();
  await expect(body(page).locator(".mention.page", { hasText: "Write the plan" })).toBeVisible();
  await expect(body(page).getByRole("row", { name: /Kim/ })).toBeVisible();
  await expect(body(page).locator(".block-image img").first()).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/shots/notion-page.png" });
  await page.setViewportSize({ width: 1500, height: 800 });
  await page.locator(".mention.page", { hasText: "Write the plan" }).click();
  await expect(body(page)).toContainText("Start early.");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/shots/notion-row.png" });
  await page.locator(".crumbs").getByRole("link", { name: "Tasks" }).click();
  await expect(page.getByText("In progress").first()).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/shots/notion-database.png" });
});
