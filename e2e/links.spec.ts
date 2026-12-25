import { expect, test } from "@playwright/test";
import { body, newPage } from "./helpers.ts";

test("links in a text open with a click", async ({ page, context }) => {
  await context.route("https://example.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Outside</title>" }));
  const target = await newPage(page, "Lighthouse");
  await body(page).click();
  await page.keyboard.type("The lamp");
  await expect(body(page)).toContainText("The lamp");
  const start = await newPage(page, "Harbor links");
  await body(page).click();
  await page.keyboard.type("Outside https://example.com/tides and ");
  await page.keyboard.type(`inside ${target} end`);
  const outside = body(page).getByRole("link", { name: "example.com" });
  const inside = body(page).getByRole("link", { name: target });

  // A new tab for other sites, which cannot reach back to this one.
  const [tab] = await Promise.all([context.waitForEvent("page"), outside.click()]);
  await expect(tab).toHaveURL("https://example.com/tides");
  expect(await tab.evaluate(() => window.opener)).toBeNull();
  await tab.close();
  expect(page.url()).toBe(start);

  // Selecting a part of a link opens nothing, and it can be changed.
  const box = (await outside.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 10, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator(".toolbar").getByRole("button", { name: "Link" })).toBeVisible();
  expect(context.pages()).toHaveLength(1);
  await page.keyboard.press("ArrowRight");

  // Other pages open in the same tab, or in a new one on request.
  const [second] = await Promise.all([context.waitForEvent("page"), inside.click({ modifiers: ["ControlOrMeta"] })]);
  await expect(second).toHaveURL(target);
  await second.close();
  await page.evaluate(() => Object.assign(window, { stayed: true }));
  await inside.click();
  await expect(page).toHaveURL(target);
  await expect(body(page)).toContainText("The lamp");
  expect(await page.evaluate(() => "stayed" in window)).toBe(true);
  expect(context.pages()).toHaveLength(1);

  // A locked page cannot be edited, and opens a link once.
  await page.goto(start);
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitem", { name: /^Lock/ }).click();
  await expect(body(page)).toHaveAttribute("contenteditable", "false");
  const [third] = await Promise.all([context.waitForEvent("page"), outside.click()]);
  await expect(third).toHaveURL("https://example.com/tides");
  await page.waitForTimeout(300);
  expect(context.pages()).toHaveLength(2);
});

test("a link to a block on the same page scrolls to it", async ({ page }) => {
  const url = await newPage(page, "Long pier");
  await body(page).click();
  for (let line = 0; line < 45; line++) await page.keyboard.press("Enter");
  await page.keyboard.type("Far end");
  const end = body(page).locator("p", { hasText: "Far end" });
  const id = await end.getAttribute("data-id");
  await body(page).locator("p").first().click();
  await page.keyboard.type(`${url}#${id} `);
  await expect(end).not.toBeInViewport();
  // Also the second time, when the address stays the same.
  for (let time = 0; time < 2; time++) {
    await body(page).getByRole("link").click();
    await expect(page).toHaveURL(`${url}#${id}`);
    await expect(end).toBeInViewport();
  }
});
