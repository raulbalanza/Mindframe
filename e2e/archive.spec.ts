import { expect, test, type Page } from "@playwright/test";
import { body, join, newPage } from "./helpers.ts";

const section = (page: Page, name: string) => page.locator(".tree-section").filter({ has: page.getByRole("button", { name, exact: true }) });
const row = (page: Page, list: string, title: string) => section(page, list).locator(".tree-row", { hasText: title });
const entry = (page: Page, title: string) => page.locator(".archive-row", { hasText: title });

test("archive a nested page, browse the archive, and restore", async ({ page, browser }) => {
  const parent = await newPage(page, "Garden", "Workspace");
  await row(page, "Workspace", "Garden").hover();
  await row(page, "Workspace", "Garden").getByRole("button", { name: "New page inside" }).click();
  await page.waitForURL((url) => url.href !== parent);
  await page.getByRole("textbox", { name: "Title" }).fill("Tomatoes");
  await expect(row(page, "Workspace", "Tomatoes")).toBeVisible();
  await body(page).click();
  await page.keyboard.type("Water them daily");
  const nested = page.url();
  const bob = await join(page, browser, "Archie");
  await bob.goto(nested);
  await expect(body(bob)).toContainText("Water them daily");
  await expect(body(bob)).toHaveAttribute("contenteditable", "true");

  await page.goto(nested);
  await page.getByRole("button", { name: "Page options" }).click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: "test-results/shots/archive-menu.png" });
  await page.getByRole("menuitem", { name: "Archive" }).click();
  // Everybody who has it open can go on reading, but not writing.
  for (const who of [page, bob]) {
    await expect(who.locator(".banner")).toContainText("Archived just now by Ada Moreno");
    await expect(body(who)).toContainText("Water them daily");
    await expect(body(who)).toHaveAttribute("contenteditable", "false");
    await expect(row(who, "Workspace", "Tomatoes")).toHaveCount(0);
    await expect(who.getByRole("button", { name: "Share", exact: true })).toHaveCount(0);
  }
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/shots/archive-page.png" });

  // The way up leads to the empty copy of the parent, not to the parent itself.
  await page.locator(".crumbs").getByRole("link", { name: "Garden" }).click();
  await expect(page).toHaveURL(/\/archive\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { name: "Garden" })).toBeVisible();
  await expect(page.locator("[contenteditable=true]")).toHaveCount(0);
  await page.screenshot({ path: "test-results/shots/archive-copy.png" });
  await page.getByRole("link", { name: "Open the page" }).click();
  await expect(page).toHaveURL(parent);
  await expect(body(page).locator(".block-subpage")).toContainText("archived");

  const links = await page.locator(".sidebar > .nav-item").allTextContents();
  expect(links.indexOf("Archive")).toBe(links.indexOf("Trash") - 1);
  await page.getByRole("link", { name: "Archive", exact: true }).click();
  await expect(entry(page, "Garden")).toContainText("not archived");
  await expect(entry(page, "Garden").getByRole("button", { name: /Restore/ })).toHaveCount(0);
  await page.screenshot({ path: "test-results/shots/archive.png" });
  // Pages fold like in the sidebar, and stay that way.
  await expect(entry(page, "Tomatoes").getByRole("button", { name: /Collapse|Expand/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Collapse Garden" }).click();
  await expect(entry(page, "Tomatoes")).toHaveCount(0);
  await page.reload();
  await expect(entry(page, "Garden")).toBeVisible();
  await expect(entry(page, "Tomatoes")).toHaveCount(0);
  await page.screenshot({ path: "test-results/shots/archive-folded.png" });
  await page.getByRole("button", { name: "Expand Garden" }).click();
  await expect(entry(page, "Tomatoes")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("textbox", { name: "Search pages" }).fill("tomatoes");
  await expect(page.getByRole("option", { name: /Tomatoes/ })).toContainText("Archived");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Restore Tomatoes" }).click();
  await expect(entry(page, "Tomatoes")).toHaveCount(0);
  await expect(entry(page, "Garden")).toHaveCount(0);
  await expect(row(page, "Workspace", "Tomatoes")).toBeVisible();
  // Bob never left the page, and can write again.
  await expect(bob.locator(".banner")).toHaveCount(0);
  await expect(body(bob)).toHaveAttribute("contenteditable", "true");
  await body(bob).locator("p", { hasText: "Water them daily" }).click();
  await bob.keyboard.press("End");
  await bob.keyboard.type(", said Archie");
  await page.goto(nested);
  await expect(body(page)).toContainText("Water them daily, said Archie");
});

test("archive by dragging, and undo", async ({ page }) => {
  await newPage(page, "Compost");
  await row(page, "Private", "Compost").dragTo(page.getByRole("link", { name: "Archive", exact: true }));
  await expect(page.locator(".toast")).toContainText("Archived “Compost”");
  await expect(row(page, "Private", "Compost")).toHaveCount(0);
  await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "Private", "Compost")).toBeVisible();
});
