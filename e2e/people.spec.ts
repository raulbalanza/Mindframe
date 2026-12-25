import { expect, test } from "@playwright/test";
import { ADMIN, body, join, newPage } from "./helpers.ts";

test("two people write together, comment and get notified", async ({ page, browser }) => {
  const mara = await join(page, browser, "Mara");
  const url = await newPage(page, "Launch plan", "Workspace");
  await page.keyboard.type("We ship on Friday.");
  await mara.goto(url);
  await expect(body(mara)).toContainText("We ship on Friday.");
  await expect(page.locator(".topbar .avatars")).toBeVisible();
  await body(mara).click();
  await mara.keyboard.press("ControlOrMeta+End");
  await mara.keyboard.type(" Or Monday.");
  await expect(body(page)).toContainText("We ship on Friday. Or Monday.");
  await expect(page.locator(".caret")).toContainText("Mara");

  await body(mara).getByText("We ship").dblclick({ position: { x: 40, y: 12 } });
  await mara.locator(".toolbar").getByRole("button", { name: "Comment" }).click();
  await mara.getByRole("textbox", { name: "Comment on this text" }).fill("Is this date fixed? @Ada");
  await mara.keyboard.press("Enter");
  await mara.getByRole("button", { name: "Comment", exact: true }).last().click();
  await expect(body(page).locator(".commented")).toBeVisible();
  await expect(page.getByRole("button", { name: /Inbox/ }).locator(".badge")).toBeVisible();
  await page.getByRole("button", { name: /Inbox/ }).click();
  await page.locator(".notice").filter({ hasText: "Is this date fixed" }).click();
  await expect(page.getByRole("complementary", { name: "Comments" })).toContainText("Is this date fixed?");
  await page.getByRole("textbox", { name: "Reply" }).fill("It is.");
  await page.keyboard.press("Enter");
  await expect(mara.getByRole("complementary", { name: "Comments" })).toContainText("It is.");
  await page.screenshot({ path: "test-results/shots/comments.png" });
});

test("a reader can comment but not write, and loses access at once", async ({ page, browser }) => {
  const teo = await join(page, browser, "Teo", "Guest");
  const url = await newPage(page, "Contract draft");
  await page.keyboard.type("Clause one.");
  await teo.goto(url);
  await expect(teo.getByRole("heading", { name: "This page is out of reach" })).toBeVisible();
  await page.getByRole("button", { name: "Share" }).click();
  await page.getByRole("combobox", { name: "Access for new people" }).selectOption({ label: "Can comment" });
  await page.getByRole("textbox", { name: "Add people" }).fill("Teo");
  await page.locator(".share").getByRole("button", { name: /Teo/ }).click();
  await expect(page.locator(".share-people")).toContainText("Teo");
  await page.screenshot({ path: "test-results/shots/share.png" });
  await teo.reload();
  await expect(body(teo)).toContainText("Clause one.");
  await expect(body(teo)).toHaveAttribute("contenteditable", "false");
  await expect(teo.getByRole("button", { name: "Page options" })).toBeVisible();

  await page.getByRole("combobox", { name: "Access for Teo" }).selectOption({ label: "Can edit" });
  await expect(body(teo)).toHaveAttribute("contenteditable", "true");
  await body(teo).click();
  await teo.keyboard.press("ControlOrMeta+End");
  await teo.keyboard.type(" Clause two.");
  await expect(body(page)).toContainText("Clause two.");
  await page.getByRole("combobox", { name: "Access for Teo" }).selectOption({ label: "Remove access" });
  await expect(teo.getByRole("heading", { name: "This page is out of reach" })).toBeVisible();
});

test("a public link works without an account", async ({ page, browser }) => {
  await newPage(page, "Opening hours");
  await page.keyboard.type("Monday to Friday, nine to five.");
  await page.waitForTimeout(1800);
  await page.getByRole("button", { name: "Share" }).click();
  await page.getByRole("switch", { name: "Public link" }).click();
  const link = await page.getByRole("textbox", { name: "Public link" }).inputValue();
  const visitor = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await visitor.goto(link);
  await expect(visitor.getByRole("heading", { name: "Opening hours" })).toBeVisible();
  await expect(visitor.getByText("Monday to Friday, nine to five.")).toBeVisible();
  await visitor.screenshot({ path: "test-results/shots/public.png" });
});

test("move pages by dragging in the sidebar", async ({ page }) => {
  await newPage(page, "Folder A");
  await newPage(page, "Loose page");
  const tree = page.locator(".tree");
  const row = (name: string) => tree.locator(".tree-row", { has: page.getByRole("link", { name }) });
  await row("Loose page").dragTo(row("Folder A"));
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Folder A");
  await expect(row("Loose page")).toBeVisible();
});

test("sign out and in again with a password", async ({ browser }) => {
  const page = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await page.goto("/settings/account");
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password").fill("not the password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("do not match");
  await page.screenshot({ path: "test-results/shots/login.png" });
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/settings\/account/);
  await page.screenshot({ path: "test-results/shots/settings.png" });
  await page.locator(".profile-button").click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/login/);
});

test("the workspace menu is at the top, the own profile at the bottom", async ({ page, browser }) => {
  const bob = await join(page, browser, "Benedikta");
  const profile = bob.locator(".profile-button");
  await expect(profile).toHaveText(/Benedikta/);
  await expect(profile.locator("img")).toHaveCount(0);
  await profile.click();
  await expect(bob.getByRole("menu")).toContainText("benedikta@example.com");
  await bob.getByRole("menuitem", { name: "Dark" }).click();
  await expect(bob.locator("html")).toHaveAttribute("data-theme", "dark");
  await bob.getByRole("menuitem", { name: "Match system" }).click();
  await bob.getByRole("menuitem", { name: "Your account" }).click();
  await expect(bob.getByRole("heading", { name: "Your account" })).toBeVisible();
  await expect(bob.locator(".tabs")).toHaveCount(0);
  await expect(profile).toHaveClass(/active/);

  const png = await bob.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 64 });
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#b5532a";
    context.fillRect(0, 0, 64, 64);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  await bob.locator('input[type="file"]').setInputFiles({ name: "me.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await expect.poll(() => profile.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(64);
  await bob.getByLabel("Name").fill("Benedikta van der Woodsen-Montgomery");
  await bob.getByLabel("Name").press("Enter");
  await expect(profile).toHaveText(/Montgomery/);
  // A long name must not push the sidebar wider.
  expect(await bob.locator(".sidebar").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await bob.screenshot({ path: "test-results/shots/profile-account.png" });

  // Members find no workspace settings, not even by address.
  await expect(bob.locator("div.workspace-button")).toHaveText("Northwind Studio");
  await bob.goto("/settings/workspace");
  await expect(bob).toHaveURL(/settings\/account/);

  await page.goto("/");
  await page.getByRole("button", { name: "Northwind Studio" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Workspace settings", "Members and invitations"]);
  await page.waitForTimeout(250);
  await page.screenshot({ path: "test-results/shots/menu-workspace.png" });
  await page.getByRole("menuitem", { name: "Workspace settings" }).click();
  await expect(page.getByRole("heading", { name: "Workspace settings" })).toBeVisible();
  await expect(page.locator(".tabs a")).toHaveText(["General", "Members", "Import", "Export", "MCP"]);
  await expect(page.locator(".version")).toHaveText(/^Mindframe, version [0-9a-f]{7}$/);
  await page.locator(".version").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/shots/version.png" });
  await page.locator(".tabs a", { hasText: "Members" }).click();
  await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
  await expect(page.locator(".version")).toHaveCount(0);
  await page.locator(".profile-button").click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: "test-results/shots/menu-profile.png" });
});
