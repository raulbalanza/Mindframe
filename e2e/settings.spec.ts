import { expect, test } from "@playwright/test";
import { join, newPage } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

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
    await expect(gus.locator(".profile-button")).toHaveText(/Gustav/);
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

test("unfold favorites, unless the workspace turns that off", async ({ page }) => {
  await newPage(page, "Field guide");
  await page.getByRole("button", { name: "Add to favorites" }).click();
  const favorites = page.locator(".tree-section").filter({ has: page.getByRole("button", { name: "Favorites", exact: true }) });
  const mine = page.locator(".tree-section").filter({ has: page.getByRole("button", { name: "Private", exact: true }) });
  const row = (section: typeof favorites, title: string) => section.locator(".tree-row", { hasText: title });
  await expect(row(favorites, "Field guide")).toBeVisible();
  // Nothing inside yet, so nothing to unfold.
  await expect(row(favorites, "Field guide").getByRole("button", { name: "Expand" })).toHaveCount(0);

  const add = async (parent: string, title: string) => {
    const before = page.url();
    await row(mine, parent).hover();
    await row(mine, parent).getByRole("button", { name: "New page inside" }).click();
    await page.waitForURL((url) => url.href !== before);
    await page.getByRole("textbox", { name: "Title" }).fill(title);
    await expect(row(mine, title)).toBeVisible();
  };
  await add("Field guide", "Birds");
  await add("Birds", "Herons");
  await row(mine, "Field guide").getByRole("button", { name: "Collapse" }).click();
  await expect(row(mine, "Birds")).toHaveCount(0);

  // Favorites have a state of their own, and it survives a reload.
  await row(favorites, "Field guide").getByRole("button", { name: "Expand" }).click();
  await row(favorites, "Birds").getByRole("button", { name: "Expand" }).click();
  await expect(row(favorites, "Herons")).toBeVisible();
  await expect(row(mine, "Birds")).toHaveCount(0);
  await page.reload();
  await row(favorites, "Herons").getByRole("link").click();
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveText("Herons");
  await expect(row(favorites, "Herons")).toHaveClass(/active/);
  // The rows work as they do in the other lists.
  await row(favorites, "Birds").hover();
  await row(favorites, "Birds").getByRole("button", { name: "Options for Birds" }).click();
  await expect(page.getByRole("menuitem", { name: "New page inside" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.screenshot({ path: "test-results/shots/favorites-unfolded.png" });

  await page.goto("/settings/workspace");
  const setting = page.getByRole("switch", { name: "Subpages in favorites" });
  await expect(setting).toBeChecked();
  await setting.click();
  try {
    await expect(row(favorites, "Field guide")).toBeVisible();
    await expect(row(favorites, "Birds")).toHaveCount(0);
    await expect(row(favorites, "Field guide").getByRole("button", { name: /Expand|Collapse/ })).toHaveCount(0);
    await page.screenshot({ path: "test-results/shots/favorites-setting.png" });
  } finally {
    if (!(await setting.isChecked())) await setting.click();
    await expect(setting).toBeChecked();
  }
  await expect(row(favorites, "Herons")).toBeVisible();

  // Trashing the open page from here leaves it, and the page above has nothing to unfold any more.
  await row(favorites, "Herons").getByRole("link").click();
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveText("Herons");
  await row(favorites, "Herons").hover();
  await row(favorites, "Herons").getByRole("button", { name: "Options for Herons" }).click();
  await page.getByRole("menuitem", { name: "Move to trash" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await expect(row(favorites, "Herons")).toHaveCount(0);
});

test("list archived pages without their parents", async ({ page }) => {
  const parent = await newPage(page, "Atlas");
  const row = (title: string) => page.locator(".tree-row", { hasText: title });
  await row("Atlas").hover();
  await row("Atlas").getByRole("button", { name: "New page inside" }).click();
  await page.waitForURL((url) => url.href !== parent);
  await page.getByRole("textbox", { name: "Title" }).fill("Old map");
  await expect(row("Old map")).toBeVisible();
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(page.locator(".crumbs")).toContainText("Archive/Atlas/Old map");
  const child = page.url();

  const change = async () => {
    await page.goto("/settings/workspace");
    await page.getByRole("switch", { name: "Page hierarchy in the archive" }).click();
  };
  await change();
  try {
    await expect(page.getByRole("switch", { name: "Page hierarchy in the archive" })).not.toBeChecked();
    await page.screenshot({ path: "test-results/shots/archive-setting.png" });
    await page.goto("/archive");
    await expect(page.locator(".archive-row", { hasText: "Old map" })).toBeVisible();
    await expect(page.locator(".archive-row", { hasText: "Atlas" })).toHaveCount(0);
    await page.goto(child);
    await expect(page.locator(".crumbs")).toHaveText("Archive/Old map");
    await page.goto(parent.replace("/p/", "/archive/"));
    await expect(page).toHaveURL(/\/archive$/);
  } finally {
    await change();
    await expect(page.getByRole("switch", { name: "Page hierarchy in the archive" })).toBeChecked();
  }
  await page.goto("/archive");
  await expect(page.locator(".archive-row", { hasText: "Atlas" })).toBeVisible();
});

test("divide the sidebar into sections, and import into one", async ({ page, browser }) => {
  const bob = await join(page, browser, "Sectio");
  const section = (who: typeof page, name: string) => who.locator(".tree-section").filter({ has: who.getByRole("button", { name, exact: true }) });
  await page.goto("/settings/workspace");
  const name = page.getByRole("textbox", { name: "Name of the new section" });
  for (const title of ["Engineering", "People"]) {
    await name.fill(title);
    await page.getByRole("button", { name: "Add section" }).click();
    await expect(name).toHaveValue("");
    // Everybody sees it at once.
    await expect(section(bob, title)).toContainText("Pages here are open to everyone.");
  }
  await name.fill("people");
  await page.getByRole("button", { name: "Add section" }).click();
  await expect(page.getByRole("alert")).toContainText("already a section called “people”");
  await name.fill("");
  await page.getByRole("button", { name: "Move People up" }).click();
  const heads = bob.locator(".tree-section .tree-head .name");
  await expect.poll(async () => (await heads.allTextContents()).filter((text) => !/Favorites|Shared/.test(text))).toEqual(["Workspace", "People", "Engineering", "Private"]);
  const field = page.getByRole("textbox", { name: "Name of the section People" });
  await field.fill("Workspace");
  await field.press("Enter");
  await expect(page.locator(".toast")).toContainText("already a section");
  await expect(field).toHaveValue("People");
  await field.fill("Team");
  await field.press("Enter");
  await expect(section(bob, "Team")).toBeVisible();
  await page.screenshot({ path: "test-results/shots/sections-settings.png", fullPage: true });

  // Bob adds a page to one, drags it to another, and moves it back with the dialog.
  await section(bob, "Engineering").locator(".tree-head").hover();
  await bob.getByRole("button", { name: "New page in Engineering" }).click();
  await bob.waitForURL(/\/p\//);
  await bob.getByRole("textbox", { name: "Title" }).fill("Runbook");
  const link = (who: typeof page, list: string) => section(who, list).getByRole("link", { name: "Runbook", exact: true });
  await expect(link(page, "Engineering")).toBeVisible();
  await section(bob, "Engineering").locator(".tree-row", { hasText: "Runbook" }).dragTo(section(bob, "Team").locator(".tree-head"));
  await expect(link(page, "Team")).toBeVisible();
  await expect(link(page, "Engineering")).toHaveCount(0);
  await bob.getByRole("button", { name: "Page options" }).click();
  await bob.getByRole("menuitem", { name: "Move to…" }).click();
  await expect(bob.getByRole("option", { name: /^Team/ })).toHaveCount(0);
  await bob.getByRole("option", { name: /^Engineering/ }).click();
  await expect(link(page, "Engineering")).toBeVisible();
  await bob.screenshot({ path: "test-results/shots/sections-sidebar.png" });

  // From the start page and from the settings.
  await bob.goto("/");
  await bob.getByRole("button", { name: "Import", exact: true }).click();
  await bob.screenshot({ path: "test-results/shots/sections-home-import.png" });
  const [chooser] = await Promise.all([bob.waitForEvent("filechooser"), bob.getByRole("menuitem", { name: "Team", exact: true }).click()]);
  await chooser.setFiles({ name: "Holidays.md", mimeType: "text/markdown", buffer: Buffer.from("Take some.") });
  await expect(section(page, "Team").getByRole("link", { name: "Holidays" })).toBeVisible();
  await page.goto("/settings/import");
  const target = page.getByRole("combobox", { name: "Import into the section" });
  await expect(target.first().locator("option:checked")).toHaveText("Workspace");
  await expect(target.last().locator("option:checked")).toHaveText("Private (only you)");
  await target.first().selectOption({ label: "Private (only you)" });
  await expect(page.getByRole("radio", { name: "Open them to the workspace" })).toHaveCount(0);
  await target.first().selectOption({ label: "Engineering" });
  await page.screenshot({ path: "test-results/shots/sections-import.png", fullPage: true });
  await page.locator('input[type="file"]').setInputFiles("test/fixtures/outline-export.zip");
  await expect(page.getByRole("heading", { name: "Imported 9 pages and 4 files" })).toBeVisible();
  await expect(section(bob, "Engineering").getByRole("link", { name: "Handbook" })).toBeVisible();

  // Deleting one keeps its pages.
  await page.goto("/settings/workspace");
  await page.getByRole("button", { name: "Delete Engineering" }).click();
  await page.getByRole("combobox", { name: "Move its pages to" }).selectOption({ label: "Team" });
  await page.screenshot({ path: "test-results/shots/sections-delete.png" });
  await page.getByRole("button", { name: "Delete section" }).click();
  await expect(section(bob, "Engineering")).toHaveCount(0);
  await expect(link(bob, "Team")).toBeVisible();
  await expect(section(bob, "Team").getByRole("link", { name: "Handbook" })).toBeVisible();
});

test("use a picture as the icon of the workspace", async ({ page, browser }) => {
  const bob = await join(page, browser, "Ikona");
  const icon = (who: typeof page) => who.locator(".workspace-button .workspace-icon");
  const change = page.getByRole("button", { name: "Change icon" });
  await page.goto("/settings/workspace");
  for (const file of ["logo.png", "web/public/icon.svg"]) {
    const before = await icon(bob).getAttribute("src", { timeout: 200 }).catch(() => null);
    await change.click();
    await expect(page.locator(".emoji-picker .set button").first()).toBeVisible();
    if (!before) await page.screenshot({ path: "test-results/shots/icon-picker.png" });
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByText("Upload image", { exact: true }).click()]);
    await chooser.setFiles(file);
    // Everybody gets it at once, and it really loads.
    await expect(icon(bob)).toHaveAttribute("src", /\/files\//);
    if (before) await expect(icon(bob)).not.toHaveAttribute("src", before);
    for (const who of [page, bob]) await expect.poll(() => icon(who).evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(page.getByPlaceholder("Search emoji")).toHaveCount(0);
  }
  await page.screenshot({ path: "test-results/shots/icon-picture.png" });
  await change.click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByText("Upload image", { exact: true }).click()]);
  await chooser.setFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await expect(page.locator(".toast")).toContainText("Choose a PNG");

  await change.click();
  await page.getByPlaceholder("Search emoji").fill("evergreen");
  await page.getByRole("button", { name: /evergreen/i }).first().click();
  await expect(icon(bob)).toHaveText("🌲");
  await page.screenshot({ path: "test-results/shots/icon-emoji.png" });
  await change.click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(icon(bob)).toHaveCount(0);
});
