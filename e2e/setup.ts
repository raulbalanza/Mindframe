import { expect, test } from "@playwright/test";
import { ADMIN } from "./helpers.ts";

test("set up the workspace", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set up Mindframe" })).toBeVisible();
  await page.screenshot({ path: "test-results/shots/setup.png" });
  await page.getByLabel("Workspace name").fill("Northwind Studio");
  await page.getByLabel("Your name").fill(ADMIN.name);
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("heading", { name: /Ada/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Getting started" })).toBeVisible();
  await page.context().storageState({ path: "test-results/.auth/admin.json" });
});
