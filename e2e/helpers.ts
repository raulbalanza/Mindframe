import { expect, type Browser, type Page } from "@playwright/test";

export const ADMIN = { name: "Ada Moreno", email: "ada@example.com", password: "correct horse battery" };

export const body = (page: Page) => page.getByRole("textbox", { name: "Page text" });

export async function newPage(page: Page, title: string, section: "Private" | "Workspace" = "Private"): Promise<string> {
  await page.goto("/");
  await page.locator(".tree-section", { hasText: section }).first().hover();
  await page.getByRole("button", { name: `New page in ${section}` }).click();
  await page.waitForURL(/\/p\//);
  await page.getByRole("textbox", { name: "Title" }).fill(title);
  await expect(body(page)).toBeVisible();
  await body(page).click();
  return page.url();
}

export async function slash(page: Page, query: string, label: string): Promise<void> {
  await page.keyboard.type(`/${query}`);
  await page.getByRole("option", { name: label }).first().click();
}

/** Join as somebody new, in a browser of their own. */
export async function join(admin: Page, browser: Browser, name: string, role: "Member" | "Guest" = "Member"): Promise<Page> {
  await admin.goto("/settings/members");
  await admin.getByRole("textbox", { name: "Email" }).fill(`${name.toLowerCase()}@example.com`);
  await admin.getByRole("combobox", { name: "Role", exact: true }).selectOption({ label: role });
  await admin.getByRole("button", { name: "Invite", exact: true }).click();
  const link = await admin.getByRole("textbox", { name: "Link" }).inputValue();
  const page = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await page.goto(link);
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Password").fill("a long password");
  await page.getByRole("button", { name: "Join workspace" }).click();
  await expect(page.getByRole("heading", { name: new RegExp(name) })).toBeVisible();
  return page;
}
