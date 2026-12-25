import { expect, test, type Page } from "@playwright/test";
import { body, join, newPage } from "./helpers.ts";

const tree = (page: Page) => page.getByRole("navigation", { name: "Pages inside" });
const choose = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
/** Adds a page inside the one in the sidebar, and leads to it. */
async function inside(page: Page, parent: string, title: string) {
  const before = page.url();
  const row = page.locator(".tree-section", { hasText: "Workspace" }).locator(".tree-row").filter({ hasText: parent });
  await row.hover();
  await row.getByRole("button", { name: "New page inside" }).click();
  await page.waitForURL((url) => url.href !== before);
  await page.getByRole("textbox", { name: "Title" }).fill(title);
  await expect(page.locator(".crumbs")).toContainText(title);
}

test("turn a page into an index page and back", async ({ page, browser }) => {
  const url = await newPage(page, "Field guide", "Workspace");
  await inside(page, "Field guide", "Wading birds");
  await inside(page, "Wading birds", "Curlew");
  await inside(page, "Field guide", "Seaweed");
  const ivy = await join(page, browser, "Ivy");
  await ivy.goto(url);
  await expect(body(ivy)).toHaveAttribute("contenteditable", "true");
  await page.goto(url);
  await body(page).locator("> p").last().click();
  await page.keyboard.type("An introduction to the coast");
  await expect(body(ivy)).toContainText("An introduction to the coast");

  // Nothing happens without a yes.
  await choose(page, "Turn into index page");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Its text is removed");
  await page.waitForTimeout(250);
  await page.screenshot({ path: "test-results/shots/index-confirm.png" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(body(page)).toContainText("An introduction to the coast");

  // Somebody is still writing at that moment.
  await body(ivy).locator("> p").last().click();
  await ivy.keyboard.type(", last words");
  await expect(body(page)).toContainText("last words");
  await choose(page, "Turn into index page");
  await dialog.getByRole("button", { name: "Turn into index page" }).click();
  for (const who of [page, ivy]) {
    await expect(tree(who).getByRole("link")).toHaveText(["Wading birds", "Curlew", "Seaweed"]);
    await expect(body(who)).toHaveCount(0);
  }
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/shots/index-page.png" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: "test-results/shots/index-page-dark.png" });
  await page.emulateMedia({ colorScheme: "light" });

  // Folding, following and adding pages, which others see at once.
  await tree(page).getByRole("button", { name: "Collapse Wading birds" }).click();
  await expect(tree(page).getByRole("link")).toHaveText(["Wading birds", "Seaweed"]);
  await tree(page).getByRole("button", { name: "Expand Wading birds" }).click();
  await tree(page).getByRole("link", { name: "Curlew" }).click();
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Curlew");
  await page.goBack();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await page.waitForURL((next) => next.href !== url);
  await page.getByRole("textbox", { name: "Title" }).fill("Driftwood");
  await expect(tree(ivy).getByRole("link")).toHaveText(["Wading birds", "Curlew", "Seaweed", "Driftwood"]);

  // On a public link too.
  await page.goto(url);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("switch", { name: "Public link" }).click();
  const visitor = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await visitor.goto(await page.getByRole("textbox", { name: "Public link" }).inputValue());
  await tree(visitor).getByRole("link", { name: "Curlew" }).click();
  await expect(visitor.getByRole("heading", { name: "Curlew" })).toBeVisible();
  await page.keyboard.press("Escape");

  // The version from before has all of the text, and brings the page back.
  await choose(page, "Version history");
  await page.getByRole("dialog").getByRole("button", { name: "Restore this version" }).click();
  for (const who of [page, ivy]) await expect(body(who)).toContainText("An introduction to the coast, last words");
  await body(page).locator("> p").last().click();
  await page.keyboard.type(" again");
  await expect(body(ivy)).toContainText("last words again");

  // Or start over with an empty page.
  await choose(page, "Turn into index page");
  await dialog.getByRole("button", { name: "Turn into index page" }).click();
  await expect(tree(page)).toBeVisible();
  await choose(page, "Turn into normal page");
  await expect(body(page)).toHaveText("");
  await expect(body(page)).toHaveAttribute("contenteditable", "true");
});
