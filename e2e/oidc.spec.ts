import { expect, test, type Page } from "@playwright/test";
import { ADMIN } from "./helpers.ts";

test.use({ storageState: { cookies: [], origins: [] } });

async function atKeycloak(page: Page, name: string): Promise<void> {
  await page.waitForURL(/realms\/mindframe/);
  await page.locator("#username").fill(name);
  await page.locator("#password").fill(name);
  await page.locator("#kc-login").click();
}

test("sign in with Keycloak, get the role from a group, and sign out there too", async ({ page }) => {
  await page.goto("/settings/members");
  await page.getByRole("link", { name: "Continue with Keycloak" }).click();
  await atKeycloak(page, "olivia");
  // Olivia is in the administrators group, and lands where she wanted to go.
  await expect(page).toHaveURL(/settings\/members/);
  await expect(page.getByRole("listitem").filter({ hasText: "Olivia Reyes (you)" }).getByRole("combobox")).toHaveValue("admin");
  await page.getByRole("button", { name: "Northwind Studio" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
  await page.getByRole("link", { name: "Continue with Keycloak" }).click();
  await expect(page.locator("#username")).toBeVisible();
});

test("connect Keycloak to an account that has a password", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Ada/ })).toBeVisible();
  await page.goto("/settings/account");
  await page.getByRole("link", { name: "Connect" }).click();
  await atKeycloak(page, "noah");
  await expect(page.getByText("You can sign in with Keycloak.")).toBeVisible();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("link", { name: "Connect" })).toBeVisible();
});

test("a sign-in that did not start here is refused", async ({ page }) => {
  await page.goto("/auth/oidc/callback?code=stolen&state=made-up");
  await expect(page.getByRole("alert")).toContainText("took too long");
});
