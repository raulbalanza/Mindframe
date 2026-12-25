import { expect, test, type Page } from "@playwright/test";
import { body, join, newPage, slash } from "./helpers.ts";

const PASTE = "ControlOrMeta+v";

/** Put a drawn picture on the real clipboard, with HTML next to it like "Copy image" does. */
const copyPicture = (page: Page, html?: string) =>
  page.evaluate(async (html) => {
    const canvas = new OffscreenCanvas(60, 40);
    const context = canvas.getContext("2d")!;
    context.fillStyle = "teal";
    context.fillRect(0, 0, 60, 40);
    const items: Record<string, Blob> = { "image/png": await canvas.convertToBlob() };
    if (html) items["text/html"] = new Blob([html], { type: "text/html" });
    await navigator.clipboard.write([new ClipboardItem(items)]);
  }, html);

const copyHtml = (page: Page, html: string) =>
  page.evaluate((html) => navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }) })]), html);

/** Browsers do not let a page put files on the clipboard, so this one sends the event itself. */
const sendFiles = (page: Page, kind: "paste" | "drop", files: { name: string; type: string; text: string }[], selector?: string) =>
  page.evaluate(
    ({ kind, files, selector }) => {
      const data = new DataTransfer();
      for (const { name, type, text } of files) data.items.add(new File([text], name, { type }));
      const target = selector ? document.querySelector(selector)! : document.activeElement!;
      const box = target.getBoundingClientRect();
      const options = { bubbles: true, cancelable: true };
      target.dispatchEvent(
        kind === "paste" ? new ClipboardEvent("paste", { ...options, clipboardData: data }) : new DragEvent("drop", { ...options, dataTransfer: data, clientX: box.x + 5, clientY: box.y + box.height / 2 }),
      );
    },
    { kind, files, selector },
  );

/** The blocks of the page from top to bottom, by kind or text. */
const outline = (page: Page) =>
  body(page).evaluate((element) =>
    [...element.children]
      .filter((child) => !child.matches(".ProseMirror-widget, .uploading"))
      .map((child) => (child.querySelector("img") ? "image" : child.querySelector(".block-file span")?.textContent ?? child.textContent)),
  );
const pictureWidths = (page: Page) => body(page).locator(".block-image img").evaluateAll((all) => all.map((image) => (image as HTMLImageElement).naturalWidth));

test("paste a screenshot, and go on writing below it", async ({ page }) => {
  await newPage(page, "Screenshot");
  await page.keyboard.type("Before");
  await page.keyboard.press("Enter");
  await copyPicture(page);
  await page.keyboard.press(PASTE);
  await expect.poll(() => pictureWidths(page)).toEqual([60]);
  await page.keyboard.type("After");
  expect(await outline(page)).toEqual(["Before", "image", "After"]);
  await page.waitForTimeout(500);
  await page.reload();
  await expect.poll(() => pictureWidths(page)).toEqual([60]);
});

test("paste an image copied from a website", async ({ page }) => {
  await newPage(page, "Copied image");
  await copyPicture(page, '<meta charset="utf-8"><img src="https://pictures.invalid/a.png" alt="A">');
  await page.keyboard.press(PASTE);
  await expect.poll(() => pictureWidths(page)).toEqual([60]);
  // Our own copy, not the address of the website.
  await expect(body(page).locator(".block-image img")).toHaveAttribute("src", /^\/files\//);
});

test("paste into the title of a new page", async ({ page }) => {
  await newPage(page, "Title paste");
  await page.getByRole("textbox", { name: "Title" }).click();
  await copyPicture(page);
  await page.keyboard.press(PASTE);
  await expect.poll(() => pictureWidths(page)).toEqual([60]);
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Title paste");
});

test("cells copied from a spreadsheet stay a table", async ({ page }) => {
  await newPage(page, "Cells");
  await copyPicture(page, "<table><tr><td>Rent</td><td>900</td></tr></table>");
  await page.keyboard.press(PASTE);
  await expect(body(page).locator("table")).toContainText("Rent");
  await expect(body(page).locator(".block-image")).toHaveCount(0);
});

test("text with images inside it", async ({ page }) => {
  await newPage(page, "Rich text");
  const picture = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 25;
    return canvas.toDataURL();
  });
  await copyHtml(page, `<p>First</p><p><img src="${picture}"></p><p>Second</p><img src="https://pictures.invalid/b.png"><p>Third</p>`);
  await page.keyboard.press(PASTE);
  await expect(body(page)).toContainText("Third");
  const images = body(page).locator(".block-image img");
  await expect(images).toHaveCount(2);
  await expect(images.first()).toHaveAttribute("src", /^\/files\//);
  await expect(images.last()).toHaveAttribute("src", "https://pictures.invalid/b.png");
  expect((await outline(page)).filter(Boolean)).toEqual(["First", "image", "Second", "image", "Third"]);
});

test("paste and drop several files, in order", async ({ page }) => {
  await newPage(page, "Several files");
  await page.keyboard.type("Top");
  await sendFiles(page, "paste", [
    { name: "one.pdf", type: "application/pdf", text: "%PDF-1" },
    { name: "two.txt", type: "text/plain", text: "two" },
    { name: "three.heic", type: "image/heic", text: "not shown by browsers" },
  ]);
  await expect(body(page).locator(".block-file")).toHaveCount(3);
  await sendFiles(page, "drop", [{ name: "dropped.zip", type: "application/zip", text: "PK" }], ".document .ProseMirror > p");
  await expect(body(page).locator(".block-file")).toHaveCount(4);
  expect((await outline(page)).filter(Boolean)).toEqual(["Top", "dropped.zip", "one.pdf", "two.txt", "three.heic"]);
});

test("an upload finds its place while the text around it changes", async ({ page, browser }) => {
  const url = await newPage(page, "Slow upload", "Workspace");
  await page.keyboard.type("Start");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Alpha");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Omega");
  await body(page).getByText("Alpha").click();
  // The editor takes note of a moved cursor a moment later.
  await page.waitForTimeout(100);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/files?*", async (route) => {
    await held;
    await route.continue();
  });
  await sendFiles(page, "paste", [{ name: "slow.txt", type: "text/plain", text: "slow" }]);
  await expect(body(page).locator(".uploading")).toHaveText("Uploading slow.txt");
  await page.screenshot({ path: "test-results/shots/uploading.png" });
  const other = await join(await page.context().newPage(), browser, "Pasteur");
  await other.goto(url);
  await expect(body(other)).toContainText("Omega");
  await expect(body(other).locator(".uploading")).toHaveCount(0);
  await body(other).getByText("Start").click();
  await other.waitForTimeout(100);
  await other.keyboard.press("Enter");
  await other.keyboard.type("A new line above");
  await expect(body(page)).toContainText("A new line above");
  await expect(body(page).locator(".uploading")).toBeVisible();
  release();
  await expect(body(page).locator(".uploading")).toHaveCount(0);
  await expect.poll(() => outline(page)).toEqual(["Start", "A new line above", "Alpha", "slow.txt", "Omega"]);
  await expect(body(other).locator(".block-file")).toContainText("slow.txt");
});

test("paste into the field of an empty image block", async ({ page }) => {
  await newPage(page, "Image block");
  await slash(page, "image", "Image");
  await page.getByRole("textbox", { name: "Image address" }).click();
  await copyPicture(page);
  await page.keyboard.press(PASTE);
  await expect.poll(() => pictureWidths(page)).toEqual([60]);
});

test("large files arrive whole, in parts too, and the limit holds", async ({ page }) => {
  const url = await newPage(page, "Large files");
  const pageId = /[0-9a-f-]{36}/.exec(url)![0];
  const send = (size: number) => {
    const buffer = Buffer.alloc(size);
    for (let i = 0; i < size; i += 4) buffer.writeUInt32LE(i, i);
    return page.request.post(`/files?pageId=${pageId}`, { headers: { origin: new URL(url).origin }, multipart: { file: { name: "big.bin", mimeType: "application/octet-stream", buffer } } }).then((response) => ({ response, buffer }));
  };
  const { response, buffer } = await send(14 * 1024 * 1024);
  const { id, size } = await response.json();
  expect(size).toBe(buffer.length);
  expect((await (await page.request.get(`/files/${id}`)).body()).equals(buffer)).toBe(true);
  const part = await page.request.get(`/files/${id}`, { headers: { range: "bytes=9000000-9000099" } });
  expect(part.status()).toBe(206);
  expect((await part.body()).equals(buffer.subarray(9_000_000, 9_000_100))).toBe(true);
  const tooBig = await send(21 * 1024 * 1024);
  expect(tooBig.response.status()).toBe(413);
  expect(await tooBig.response.json()).toEqual({ message: "Files can be up to 20 MB." });
});

test("write and select text in the caption of an image", async ({ page }) => {
  await newPage(page, "Captions");
  await page.keyboard.type("Before");
  await page.keyboard.press("Enter");
  await copyPicture(page);
  await page.keyboard.press(PASTE);
  const image = body(page).locator(".block-image img");
  const caption = body(page).getByLabel("Caption");
  const selected = () => caption.evaluate((field: HTMLInputElement) => (document.activeElement === field ? field.value.slice(field.selectionStart!, field.selectionEnd!) : null));
  await caption.click();
  await page.keyboard.type("A teal picture");

  // The cursor stays where it is while writing in the middle.
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(" very", { delay: 30 });
  await expect(caption).toHaveValue("A very teal picture");

  // With the image selected, the cursor in its caption can be seen.
  await image.click();
  await expect(body(page).locator(".block-image.selected")).toHaveCount(1);
  await caption.click();
  await expect(caption).toBeFocused();
  await expect(caption).toHaveCSS("caret-color", await caption.evaluate((field) => getComputedStyle(field).color));

  // Dragging over the text selects it, and leaves the image where it is.
  const box = (await caption.boundingBox())!;
  const middle = box.x + box.width / 2;
  await page.mouse.move(middle + 100, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(middle - 100, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  expect(await selected()).toBe("A very teal picture");
  await page.screenshot({ path: "test-results/shots/caption.png" });
  await page.keyboard.type("Teal");
  await expect(caption).toHaveValue("Teal");
  await caption.dblclick();
  expect(await selected()).toBe("Teal");

  // The image itself can still be dragged.
  await image.dragTo(body(page).getByText("Before"), { targetPosition: { x: 5, y: 2 } });
  await expect.poll(() => outline(page).then((all) => all.slice(0, 2))).toEqual(["image", "Before"]);
  await expect(caption).toHaveValue("Teal");

  // And the cursor goes back to the text.
  await body(page).getByText("Before").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and after");
  await expect(body(page)).toContainText("Before and after");
});
