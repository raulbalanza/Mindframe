import { expect, test, type Page } from "@playwright/test";
import { body, newPage, slash } from "./helpers.ts";

const field = (page: Page) => page.getByRole("textbox", { name: "Find in page" });
const count = (page: Page) => page.getByRole("search", { name: "Find in page" }).getByRole("status");
/** What the browser paints. */
const painted = (page: Page) => page.evaluate(() => ["found-now", "found"].map((name) => [...(CSS.highlights.get(name) ?? [])].map((range) => {
  const live = document.createRange();
  live.setStart(range.startContainer, range.startOffset);
  live.setEnd(range.endContainer, range.endOffset);
  return live.toString();
})));

test("find words in a page, and go on writing there", async ({ page }) => {
  await newPage(page, "Orchard log");
  const keys = page.keyboard;
  await keys.type("An orchard in **Orch**");
  await keys.type("ards, and a café.");
  await keys.press("Enter");
  await slash(page, "toggle", "Toggle");
  await keys.type("Kept inside");
  const fold = body(page).locator('[data-type="details"] > button');
  await fold.click();
  await body(page).locator('[data-type="detailsContent"] p').click();
  await keys.type("The hidden orchard");
  await fold.click();
  await expect(body(page).getByText("The hidden orchard")).toBeHidden();

  await keys.press("ControlOrMeta+f");
  await expect(field(page)).toBeFocused();
  await keys.type("ORCHARD");
  // The title, two in the first line, and one in the toggle.
  await expect(count(page)).toHaveText("1 of 4");
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveAttribute("data-found", "now");
  await keys.press("Enter");
  await expect(count(page)).toHaveText("2 of 4");
  expect(await painted(page)).toEqual([["orchard"], ["Orchard", "orchard"]]);
  await page.screenshot({ path: "test-results/shots/find.png" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: "test-results/shots/find-dark.png" });
  await page.emulateMedia({ colorScheme: "light" });
  // One that is folded away opens.
  await keys.press("Shift+Enter");
  await keys.press("Shift+Enter");
  await expect(count(page)).toHaveText("4 of 4");
  await expect(body(page).getByText("The hidden orchard")).toBeVisible();
  await expect(field(page)).toBeFocused();
  await keys.press("ControlOrMeta+g");
  await expect(count(page)).toHaveText("1 of 4");

  await field(page).fill("cafe");
  await expect(count(page)).toHaveText("1 of 1");
  await field(page).fill("nothing like it");
  await expect(count(page)).toHaveText("Not found");
  await field(page).fill("café");
  await keys.press("Escape");
  await expect(field(page)).toHaveCount(0);
  expect(await painted(page)).toEqual([[], []]);
  await keys.type(" (closed)");
  await expect(body(page)).toContainText("and a café (closed).");

  // From the menu. What is written meanwhile counts too.
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitem", { name: "Find in page" }).click();
  await expect(field(page)).toBeFocused();
  await keys.type("closed");
  await expect(count(page)).toHaveText("1 of 1");
  await body(page).getByText("The hidden orchard").click();
  await keys.press("End");
  await keys.type(" is closed");
  await expect(count(page)).toHaveText("1 of 2");
  // Selected words are what to look for next.
  await body(page).getByText("Kept inside").dblclick({ position: { x: 5, y: 8 } });
  await keys.press("ControlOrMeta+f");
  await expect(field(page)).toHaveValue("Kept");
  await expect(count(page)).toHaveText("1 of 1");
});

test("matches further down come into view, also on public pages", async ({ page, browser }) => {
  await newPage(page, "Long scroll");
  await body(page).evaluate((element) => {
    const data = new DataTransfer();
    data.setData("text/html", `${"<p>Filler</p>".repeat(80)}<p>The needle</p>${"<p>Filler</p>".repeat(20)}`);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(body(page).getByText("The needle")).toBeVisible();
  await page.locator(".scroll").last().evaluate((element) => element.scrollTo(0, 0));
  await expect(body(page).getByText("The needle")).not.toBeInViewport();
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("needle");
  await expect(body(page).getByText("The needle")).toBeInViewport();
  await page.keyboard.press("Escape");

  // Until it is saved.
  await page.waitForTimeout(1800);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("switch", { name: "Public link" }).click();
  const link = await page.getByRole("textbox", { name: "Public link" }).inputValue();
  const guest = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await guest.goto(link);
  await guest.getByRole("button", { name: "Find in page" }).click();
  await guest.keyboard.type("needle");
  await expect(count(guest)).toHaveText("1 of 1");
  await expect(guest.getByText("The needle")).toBeInViewport();
  await guest.screenshot({ path: "test-results/shots/find-public.png" });
});

test("in a database, and in the row that is open next to it", async ({ page }) => {
  await newPage(page, "Tool shed");
  await slash(page, "database", "Database");
  const shed = page.locator(".database");
  await shed.getByRole("button", { name: "New row" }).click();
  await shed.getByRole("textbox", { name: "Name" }).last().fill("Spade");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+f");
  await field(page).fill("spade");
  await expect(count(page)).toHaveText("1 of 1");
  // The tools of the table are not part of the page.
  await field(page).fill("filter");
  await expect(count(page)).toHaveText("Not found");
  await page.keyboard.press("Escape");
  await shed.locator(".tr", { hasNot: page.locator(".th-label") }).first().hover();
  await shed.getByRole("link", { name: /Open/ }).first().click();
  const row = page.getByRole("complementary", { name: "Open row" });
  await row.getByRole("textbox", { name: "Page text" }).click();
  await page.keyboard.type("Sharpen the spade");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(row.getByRole("textbox", { name: "Find in page" })).toBeFocused();
  await page.keyboard.type("sharpen");
  await expect(count(page)).toHaveText("1 of 1");
  await page.screenshot({ path: "test-results/shots/find-row.png" });
  // One search at a time: the one of the database takes over.
  await page.getByRole("main").getByRole("textbox", { name: "Title" }).click();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.getByRole("main").getByRole("textbox", { name: "Find in page" })).toBeFocused();
  await expect(field(page)).toHaveCount(1);
  await page.keyboard.type("shed");
  await expect(count(page)).toHaveText("1 of 1");
});
