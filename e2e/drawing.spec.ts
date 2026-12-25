import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { body, join, newPage, slash } from "./helpers.ts";

const screen = (page: Page) => page.getByRole("dialog", { name: "Drawing" });
const picture = (page: Page) => body(page).locator(".drawing img");
const ready = async (page: Page) => {
  await expect(screen(page).locator("canvas.interactive")).toBeVisible();
  await page.waitForTimeout(300);
};
/** Draw a shape with the tool for this key. */
async function shape(page: Page, key: string, [x, y, width, height]: [number, number, number, number]) {
  await page.keyboard.press(key);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + width, y + height, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
}
async function write(page: Page, x: number, y: number, text: string) {
  await page.keyboard.press("t");
  await page.mouse.click(x, y);
  await expect(screen(page).locator("textarea.excalidraw-wysiwyg")).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
}
const edit = async (page: Page) => {
  await body(page).locator(".drawing .box").first().hover();
  await page.getByRole("button", { name: "Edit drawing" }).click();
  await ready(page);
};
const loaded = (page: Page) => expect.poll(() => picture(page).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(50);

test("draw, look, edit again and cancel", async ({ page }) => {
  const outside: string[] = [];
  const refused: string[] = [];
  const uploads: string[] = [];
  page.on("request", (request) => {
    if (/^https?:/.test(request.url()) && !request.url().startsWith("http://localhost:3100")) outside.push(request.url());
    if (request.method() === "POST" && request.url().includes("/files")) uploads.push(request.url());
  });
  page.on("console", (message) => {
    // Excalidraw cannot trim its fonts without running code from strings, so it puts them into the picture as they are.
    if (/subsetting/.test(message.text())) return;
    if (/Content Security Policy|Refused|Failed to/.test(message.text())) refused.push(message.text());
  });
  const url = await newPage(page, "Floor plan");
  await slash(page, "excali", "Drawing");
  await ready(page);
  await shape(page, "r", [500, 300, 260, 160]);
  await write(page, 560, 360, "Kitchen");
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/shots/drawing-edit.png" });
  await page.getByRole("button", { name: "Done" }).click();
  await expect(screen(page)).toHaveCount(0);
  await expect(page).toHaveURL(url);
  await loaded(page);
  await expect(picture(page)).toHaveAttribute("alt", "Kitchen");
  await page.mouse.move(5, 5);
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/shots/drawing-page.png" });
  // The fonts are inside the picture, so it looks the same everywhere.
  const source = await page.evaluate(async (address) => (await fetch(address)).text(), (await picture(page).getAttribute("src"))!);
  expect(source).toMatch(/@font-face.*data:font\/woff2/s);
  expect(source.length).toBeLessThan(60_000);

  // The cursor is below it, so that writing on does not replace the drawing.
  await page.keyboard.type("Not to scale");
  await expect(body(page)).toContainText("Not to scale");
  await expect(picture(page)).toHaveCount(1);

  // On the page it is only a picture: clicking and dragging on it opens and changes nothing.
  await picture(page).dblclick();
  await page.screenshot({ path: "test-results/shots/drawing-selected.png" });
  await expect(screen(page)).toHaveCount(0);
  expect(uploads).toHaveLength(1);

  // Opening it without changing anything saves nothing.
  await edit(page);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(screen(page)).toHaveCount(0);
  expect(uploads).toHaveLength(1);

  // The back button leaves the drawing, not the page, and saves.
  await edit(page);
  await shape(page, "o", [850, 300, 120, 120]);
  const before = await picture(page).getAttribute("src");
  await page.goBack();
  await expect(screen(page)).toHaveCount(0);
  await expect(page).toHaveURL(url);
  await expect(picture(page)).not.toHaveAttribute("src", before!);
  expect(uploads).toHaveLength(2);

  // Cancel asks before anything is lost. The app's own shortcuts are out of reach meanwhile.
  const kept = await picture(page).getAttribute("src");
  await edit(page);
  await shape(page, "r", [300, 600, 80, 60]);
  await page.keyboard.press("ControlOrMeta+\\");
  await expect(page.locator(".shell")).not.toHaveClass(/closed/);
  await screen(page).getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Discard changes" }).click();
  await expect(screen(page)).toHaveCount(0);
  await expect(picture(page)).toHaveAttribute("src", kept!);

  // To look at, without tools, and closed with Escape.
  await body(page).locator(".drawing .box").first().hover();
  await page.getByRole("button", { name: "View on the whole screen" }).click();
  await ready(page);
  await expect(screen(page).getByRole("button", { name: "Done" })).toHaveCount(0);
  await expect(screen(page).locator(".App-toolbar")).toHaveCount(0);
  await page.screenshot({ path: "test-results/shots/drawing-view.png" });
  await page.keyboard.press("Escape");
  await expect(screen(page)).toHaveCount(0);

  await page.reload();
  await loaded(page);
  await expect(page.locator(".saved")).toContainText("Edited");
  await expect.poll(async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("textbox", { name: "Search pages" }).fill("kitchen");
    const found = await page.getByRole("option", { name: /Floor plan/ }).isVisible().catch(() => false);
    await page.keyboard.press("Escape");
    return found;
  }).toBe(true);
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.waitForTimeout(200);
  await page.screenshot({ path: "test-results/shots/drawing-dark.png" });

  await page.getByRole("button", { name: "Page options" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Export" }).click()]);
  expect((await readFile(await download.path())).toString("latin1")).toContain("Drawing.excalidraw.svg");
  expect(outside).toEqual([]);
  expect(refused).toEqual([]);
});

test("two people edit the same drawing, and both versions are kept", async ({ page, browser }) => {
  const url = await newPage(page, "Shared sketch", "Workspace");
  await slash(page, "drawing", "Drawing");
  await ready(page);
  await write(page, 500, 300, "First");
  await page.getByRole("button", { name: "Done" }).click();
  await loaded(page);
  const bob = await join(page, browser, "Durer");
  await bob.goto(url);
  await loaded(bob);
  await page.goto(url);
  await loaded(page);
  await edit(page);
  await edit(bob);
  await write(page, 500, 500, "From Ada");
  await write(bob, 500, 500, "From the other");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(screen(page)).toHaveCount(0);
  await expect(body(bob).locator('.drawing img[alt*="From Ada"]')).toHaveCount(1);
  await bob.getByRole("button", { name: "Done" }).click();
  await expect(bob.locator(".toast")).toContainText("Yours was added below it");
  for (const who of [page, bob]) {
    await expect(body(who).locator('.drawing img[alt*="From Ada"]')).toHaveCount(1);
    await expect(body(who).locator('.drawing img[alt*="From the other"]')).toHaveCount(1);
  }

  // On a public page there is the picture and nothing to press.
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("switch").first().click();
  const link = await page.locator(".share-panel input[readonly]").inputValue();
  const visitor = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await visitor.goto(link);
  const shown = visitor.locator(".drawing img").first();
  await expect.poll(() => shown.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(50);
  await expect(visitor.locator(".drawing button")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // In an archived page it can be looked at, not edited.
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(page.locator(".banner")).toBeVisible();
  await body(page).locator(".drawing .box").first().hover();
  await expect(page.getByRole("button", { name: "Edit drawing" })).toHaveCount(0);
  await page.getByRole("button", { name: "View on the whole screen" }).first().click();
  await ready(page);
  await expect(screen(page).getByRole("button", { name: "Edit drawing" })).toHaveCount(0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(screen(page)).toHaveCount(0);
});

test("a drawing with a photo, and one whose block is gone", async ({ page, browser }) => {
  const url = await newPage(page, "Mood board", "Workspace");
  await slash(page, "drawing", "Drawing");
  await ready(page);
  await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 120, height: 80 });
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#c98a12";
    context.fillRect(0, 0, 120, 80);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
    const data = new DataTransfer();
    data.items.add(new File([blob!], "photo.png", { type: "image/png" }));
    const target = document.querySelector(".drawing-screen .excalidraw")!;
    const { left, top, width, height } = target.getBoundingClientRect();
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data, clientX: left + width / 2, clientY: top + height / 2 }));
  });
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Done" }).click();
  await loaded(page);
  await expect(body(page).locator(".drawing.photos")).toHaveCount(1);
  await edit(page);
  await write(page, 400, 250, "Rescued");

  const bob = await join(await page.context().newPage(), browser, "Vandal");
  await bob.goto(url);
  await loaded(bob);
  await bob.evaluate(() => {
    const view = (document.querySelector(".document .ProseMirror, .ProseMirror.document, .document") as HTMLElement).querySelector<HTMLElement>("[contenteditable=true]") ?? document.querySelector<HTMLElement>("[contenteditable=true]")!;
    view.focus();
  });
  await bob.keyboard.press("ControlOrMeta+a");
  await bob.keyboard.press("ControlOrMeta+a");
  await bob.keyboard.press("Delete");
  await expect(body(bob).locator(".drawing")).toHaveCount(0);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".toast")).toContainText("removed this drawing");
  await expect(body(bob).locator('.drawing img[alt="Rescued"]')).toHaveCount(1);
});
