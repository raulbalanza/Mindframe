import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { expect, test } from "@playwright/test";
import { body, newPage, slash } from "./helpers.ts";

test("a public page shows its database, read-only, in every view", async ({ page, browser }) => {
  await newPage(page, "Tour dates");
  await slash(page, "database", "Database");
  const inline = body(page).locator(".inline-database");
  await inline.getByRole("button", { name: "New row" }).click();
  await inline.getByRole("textbox", { name: "Name", exact: true }).fill("Lisbon");
  await page.keyboard.press("Enter");
  for (const view of ["List", "Gallery", "Board"]) {
    await inline.getByRole("button", { name: "Add a view" }).click();
    await page.getByRole("menuitem", { name: view }).click();
    await expect(inline.getByRole("tab", { name: view })).toHaveAttribute("aria-selected", "true");
    await expect(inline).toContainText("Lisbon");
  }
  await page.waitForTimeout(1800);
  await page.getByRole("button", { name: "Share" }).click();
  await page.getByRole("switch", { name: "Public link" }).click();
  await expect(page.getByRole("switch", { name: "Include the pages below it" })).toBeChecked();
  const link = await page.getByRole("textbox", { name: "Public link" }).inputValue();
  const visitor = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  const problems: string[] = [];
  visitor.on("pageerror", (error) => problems.push(String(error)));
  await visitor.goto(link);
  for (const view of ["Table", "List", "Gallery", "Board"]) {
    await visitor.getByRole("tab", { name: view }).click();
    await expect(visitor.locator(".inline-database")).toContainText("Lisbon");
  }
  await expect(visitor.getByRole("button", { name: /New/ })).toHaveCount(0);
  await visitor.getByRole("link", { name: "Lisbon" }).click();
  await expect(visitor.getByRole("heading", { name: "Lisbon" })).toBeVisible();
  await page.getByRole("switch", { name: "Include the pages below it" }).click();
  await expect(page.getByRole("switch", { name: "Include the pages below it" })).not.toBeChecked();
  await expect(async () => {
    await visitor.goto(link);
    await expect(visitor.getByText("This database is not available")).toBeVisible({ timeout: 1000 });
  }).toPass();
  expect(problems).toEqual([]);
});

test("a relation points to rows of another database", async ({ page }) => {
  for (const [title, row] of [["Brooms", "Wide broom"], ["Chores", "Sweep"]] as const) {
    await page.goto("/");
    await page.getByRole("button", { name: "New database" }).click();
    await page.waitForURL(/\/p\//);
    await page.getByRole("textbox", { name: "Title" }).fill(title);
    await page.keyboard.press("Tab");
    await expect(page.locator(".tree").getByRole("link", { name: title })).toBeVisible();
    await page.getByRole("button", { name: "New row" }).click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(row);
    await page.keyboard.press("Enter");
  }
  await page.getByRole("button", { name: "Add a property" }).first().click();
  await page.locator(".menu").getByRole("button", { name: "Relation" }).click();
  await page.locator(".th").getByRole("button", { name: "Relation" }).click();
  await page.getByRole("combobox", { name: "Points to" }).selectOption({ label: "Brooms" });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Relation: edit" }).click();
  await page.locator(".option-editor").getByRole("button", { name: /Wide broom/ }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".related")).toContainText("Wide broom");
});

test("save a template, use it, and drag a block to a new place", async ({ page }) => {
  await newPage(page, "Weekly notes");
  await page.keyboard.type("Alpha\nBeta\nGamma");
  await body(page).getByText("Gamma").hover();
  const handle = page.getByRole("button", { name: "Drag to move, click for options" });
  await expect(handle).toBeVisible();
  const [from, to] = [(await handle.boundingBox())!, (await body(page).getByText("Alpha").boundingBox())!];
  await page.mouse.move(from.x + 6, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + 12, { steps: 8 });
  await page.mouse.move(to.x + 20, to.y + 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await body(page).locator("> p").allInnerTexts()).map((text) => text.trim()).filter(Boolean)).toEqual(["Gamma", "Alpha", "Beta"]);
  await page.waitForTimeout(1800);
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitem", { name: "Save as template" }).click();
  await expect(page.getByText("Saved to the workspace templates")).toBeVisible();
  await page.getByRole("link", { name: "Templates" }).click();
  await page.getByRole("listitem").filter({ hasText: "Weekly notes" }).getByRole("button", { name: "Use" }).click();
  await page.waitForURL(/\/p\//);
  await expect(body(page)).toContainText("Gamma");
});

test("import Markdown and CSV, then export", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("menuitem", { name: "Private", exact: true }).click()]);
  await chooser.setFiles([
    { name: "Recipe.md", mimeType: "text/markdown", buffer: Buffer.from("# Bread\n\n- [x] flour\n- [ ] salt\n\n| a | b |\n|---|---|\n| 1 | 2 |\n") },
    { name: "Stock.csv", mimeType: "text/csv", buffer: Buffer.from("Name,Amount\nFlour,3\nSalt,1\n") },
  ]);
  await page.waitForURL(/\/p\//);
  await expect(body(page).locator('ul[data-type="taskList"] li')).toHaveCount(2);
  await expect(body(page).locator("table")).toBeVisible();
  await page.getByRole("button", { name: "Page options" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Export" }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.zip$/);
  expect((await readFile(await download.path())).subarray(0, 2).toString()).toBe("PK");
  await page.locator(".tree").getByRole("link", { name: "Stock" }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true }).first()).toHaveValue("Flour");
});

test("text written while disconnected arrives after reconnecting", async ({ page, browser }) => {
  let down = false;
  const cut: (() => void)[] = [];
  await page.routeWebSocket(/\/live\/doc/, (socket) => {
    if (down) return void socket.close();
    const server = socket.connectToServer();
    cut.push(() => {
      void server.close();
      void socket.close();
    });
  });
  const url = await newPage(page, "Train notes");
  await page.keyboard.type("Before the tunnel.");
  await page.waitForTimeout(500);
  down = true;
  cut.forEach((close) => close());
  await expect(page.getByText(/^Offline/)).toBeVisible();
  await page.keyboard.type(" Inside the tunnel.");
  const other = await (await browser.newContext({ storageState: "test-results/.auth/admin.json" })).newPage();
  await other.goto(url);
  await expect(body(other)).toContainText("Before the tunnel.");
  await expect(body(other)).not.toContainText("Inside");
  down = false;
  await expect(body(other)).toContainText("Before the tunnel. Inside the tunnel.", { timeout: 15_000 });
  await expect(page.getByText(/^Offline/)).toHaveCount(0);
});

test("drag a table row to a new place", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New database" }).click();
  await page.waitForURL(/\/p\//);
  const names = page.getByRole("textbox", { name: "Name", exact: true });
  for (const [index, name] of ["One", "Two", "Three"].entries()) {
    await page.getByRole("button", { name: "New row" }).click();
    await expect(names).toHaveCount(index + 1);
    await names.nth(index).fill(name);
    await names.nth(index).press("Enter");
  }
  await page.getByRole("button", { name: "Options for One" }).dragTo(page.locator(".tr").nth(3));
  await expect.poll(() => names.evaluateAll((all) => all.map((element) => (element as HTMLInputElement).value))).toEqual(["Two", "Three", "One"]);
  await page.getByRole("button", { name: "Options for One" }).click();
  await page.getByRole("menuitem", { name: "Move up" }).click();
  await expect.poll(() => names.evaluateAll((all) => all.map((element) => (element as HTMLInputElement).value))).toEqual(["Two", "One", "Three"]);
});

test("import Markdown from the workspace settings", async ({ page }) => {
  await page.goto("/settings/import?from=files");
  await expect(page.getByRole("heading", { name: "Import Markdown or CSV" })).toBeVisible();
  await page.screenshot({ path: "test-results/shots/import-files.png" });
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Choose files" }).click()]);
  await chooser.setFiles({ name: "Tea.md", mimeType: "text/markdown", buffer: Buffer.from("# Tea\n\nThree minutes.\n") });
  await page.waitForURL(/\/p\//);
  await expect(body(page)).toContainText("Three minutes.");
});

test("export the workspace for other software", async ({ page }) => {
  await newPage(page, "Packing list");
  await page.goto("/settings/workspace");
  await page.getByRole("link", { name: "Export", exact: true }).click();
  const names = async () => {
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export workspace" }).click()]);
    expect(download.suggestedFilename()).toMatch(/^Northwind Studio \d{4}-\d\d-\d\d\.zip$/);
    const zip = unzipSync(await readFile(await download.path()));
    expect(Object.keys(zip)).toContain("FORMAT.md");
    return (JSON.parse(strFromU8(zip["mindframe.json"]!)) as { pages: { title: string }[] }).pages.map(({ title }) => title);
  };
  // Pages of the starting content, but not the private one.
  const open = await names();
  expect(open).toContain("Getting started");
  expect(open).not.toContain("Packing list");
  await page.getByRole("switch", { name: "Include private pages" }).click();
  await page.screenshot({ path: "test-results/shots/export.png" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: "test-results/shots/export-dark.png" });
  expect(await names()).toContain("Packing list");
});
