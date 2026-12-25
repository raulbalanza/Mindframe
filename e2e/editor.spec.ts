import { expect, test } from "@playwright/test";
import { body, newPage, slash } from "./helpers.ts";

test("the starting page shows its text and its database", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(String(error)));
  await page.goto("/");
  await page.getByRole("link", { name: "Getting started" }).first().click();
  await expect(page.getByText("Everything in Mindframe is a page.")).toBeVisible();
  await expect(page.getByRole("tab", { name: "All tasks" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Name" }).first()).toHaveValue("Set up the workspace");
  await page.screenshot({ path: "test-results/shots/welcome.png" });
  await page.getByRole("tab", { name: "By status" }).click();
  await expect(page.getByRole("region", { name: "In progress" }).getByText("Invite the team")).toBeVisible();
  expect(problems).toEqual([]);
});

test("write with shortcuts, blocks and marks, and find it all after a reload", async ({ page }) => {
  await newPage(page, "Field notes");
  await page.keyboard.type("## Morning\nFirst line with **bold** words\n- one\ntwo\n\n[] call the printer\n");
  await page.keyboard.press("Enter");
  await slash(page, "callout", "Callout");
  await page.keyboard.type("Mind the gap");
  await page.keyboard.press("ArrowDown");
  await slash(page, "code", "Code");
  await page.keyboard.type("const answer = 42;");
  await expect(page.getByText("Edited just now")).toBeVisible();
  await page.waitForTimeout(400);
  await page.reload();
  const text = body(page);
  await expect(text.getByRole("heading", { name: "Morning" })).toBeVisible();
  await expect(text.locator("strong")).toHaveText("bold");
  await expect(text.locator("ul:not([data-type]) > li")).toHaveCount(2);
  await expect(text.locator('ul[data-type="taskList"]')).toContainText("call the printer");
  await expect(text.locator(".block-callout")).toContainText("Mind the gap");
  await expect(text.locator("pre")).toContainText("const answer = 42;");
  await page.screenshot({ path: "test-results/shots/blocks.png" });
});

test("tables, columns, toggles, equations and embeds", async ({ page }) => {
  await newPage(page, "All sorts");
  await slash(page, "simple", "Simple table");
  await page.keyboard.type("Item");
  await page.getByRole("toolbar", { name: "Table" }).getByRole("button", { name: "Row" }).click();
  await page.getByRole("menuitem", { name: "Insert below" }).click();
  await expect(body(page).locator("tr")).toHaveCount(4);
  await body(page).locator("> p").last().click();
  await slash(page, "2 col", "2 columns");
  await page.keyboard.type("Left side");
  await expect(body(page).locator('[data-block="column"]')).toHaveText(["Left side", ""]);
  await body(page).locator("> p").last().click();
  await slash(page, "toggle", "Toggle");
  await page.keyboard.type("Open me");
  await body(page).locator('[data-type="details"] > button').click();
  await expect(body(page).locator('[data-type="details"]')).toHaveClass(/is-open/);
  await body(page).locator("> p").last().click();
  await slash(page, "equation", "Equation");
  await page.getByRole("textbox", { name: "LaTeX" }).fill("e^{i\\pi} + 1 = 0");
  await page.keyboard.press("Enter");
  await expect(body(page).locator(".katex").first()).toBeVisible();
  await page.screenshot({ path: "test-results/shots/sorts.png" });
});

test("format a selection and use the block menu", async ({ page }) => {
  await newPage(page, "Formatting");
  await page.keyboard.type("Alpha beta gamma");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second block");
  await body(page).getByText("Alpha beta gamma").dblclick({ position: { x: 5, y: 12 } });
  await expect(page.locator(".toolbar")).toBeVisible();
  await page.screenshot({ path: "test-results/shots/toolbar.png" });
  await page.locator(".toolbar").getByRole("button", { name: "Bold" }).click();
  await expect(body(page).locator("strong")).toHaveText("Alpha");
  await body(page).getByText("Second block").hover();
  await page.getByRole("button", { name: "Drag to move, click for options" }).click();
  await page.getByRole("menuitem", { name: "Turn into" }).hover();
  await page.getByRole("menuitem", { name: "Heading 2" }).click();
  await expect(body(page).getByRole("heading", { name: "Second block", level: 2 })).toBeVisible();
  await body(page).getByText("Second block").hover();
  await page.getByRole("button", { name: "Drag to move, click for options" }).click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(body(page).getByRole("heading", { name: "Second block" })).toHaveCount(2);
});

test("subpages, mentions and backlinks", async ({ page }) => {
  const parent = await newPage(page, "Handbook");
  await slash(page, "page", "Page");
  await page.waitForURL((url) => url.href !== parent);
  await page.getByRole("textbox", { name: "Title" }).fill("Travel policy");
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Handbook");
  await body(page).click();
  await page.keyboard.type("See @Handbook");
  await page.getByRole("option", { name: "Handbook" }).click();
  await expect(body(page).locator(".mention.page")).toContainText("Handbook");
  await page.goto(parent);
  await expect(body(page).locator(".block-subpage")).toContainText("Travel policy");
  await expect(page.locator(".backlinks")).toContainText("Travel policy");
});

test("upload an image and a file", async ({ page }) => {
  await newPage(page, "Attachments");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC", "base64");
  await slash(page, "image", "Image");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Choose an image" }).click()]);
  await chooser.setFiles({ name: "red.png", mimeType: "image/png", buffer: png });
  const image = body(page).locator(".block-image img");
  await expect(image).toBeVisible();
  expect(await image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(10);
  await body(page).locator("> p").last().click();
  await page.keyboard.type("/file");
  const [second] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("option", { name: "File" }).first().click()]);
  await second.setFiles({ name: "budget.txt", mimeType: "text/plain", buffer: Buffer.from("12") });
  await expect(body(page).locator(".block-file")).toContainText("budget.txt");
});

test("search, favorites, trash and history", async ({ page }) => {
  await newPage(page, "Quarterly review");
  await page.keyboard.type("The marmalade budget is final.");
  await page.getByRole("button", { name: "Add to favorites" }).click();
  await expect(page.locator(".tree-section", { hasText: "Favorites" })).toContainText("Quarterly review");
  await page.waitForTimeout(2500);
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("textbox", { name: "Search pages" }).fill("marmalade");
  await expect(page.locator(".result mark").first()).toHaveText("marmalade");
  await page.screenshot({ path: "test-results/shots/search.png" });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  await expect(page.getByRole("dialog").getByText("The marmalade budget is final.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitem", { name: "Move to trash" }).click();
  await page.getByRole("link", { name: "Trash" }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Quarterly review" });
  await row.getByRole("button", { name: "Restore" }).click();
  await expect(row).toHaveCount(0);
  await expect(page.locator(".tree").getByRole("link", { name: "Quarterly review" }).first()).toBeVisible();
});

test("typing after empty lines stays where the cursor is", async ({ page }) => {
  await newPage(page, "Blank lines");
  for (let line = 0; line < 3; line++) await page.keyboard.press("Enter");
  await page.keyboard.type("Fourth");
  await expect(body(page).locator("p").nth(3)).toHaveText("Fourth");
  await expect(body(page).locator("p").first()).toHaveText("");
});

test("the save shortcut does not offer to save the page as a file", async ({ page }) => {
  await newPage(page, "Saved already");
  await page.evaluate(() => {
    const seen: boolean[] = [];
    Object.assign(window, { seen });
    window.addEventListener("keydown", (event) => event.key === "s" && seen.push(event.defaultPrevented), true);
  });
  const seen = () => page.evaluate(() => (window as unknown as { seen: boolean[] }).seen);
  await page.keyboard.type("Notes");
  await page.keyboard.press("ControlOrMeta+s");
  await page.getByRole("textbox", { name: "Title" }).press("ControlOrMeta+s");
  await body(page).click();
  await page.keyboard.press("Enter");
  await slash(page, "drawing", "Drawing");
  await expect(page.getByRole("dialog", { name: "Drawing" }).locator("canvas.interactive")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+s");
  // The first one is the letter in "Notes".
  expect(await seen()).toEqual([false, true, true, true]);
});
