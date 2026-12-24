import { expect, test, type Page } from "@playwright/test";

async function newDatabase(page: Page, title: string): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "New database" }).click();
  await page.waitForURL(/\/p\//);
  await page.getByRole("textbox", { name: "Title" }).fill(title);
  await page.keyboard.press("Tab");
}
async function addRow(page: Page, name: string): Promise<void> {
  const fields = page.getByRole("textbox", { name: "Name", exact: true });
  const count = await fields.count();
  await page.getByRole("button", { name: "New row" }).click();
  await expect(fields).toHaveCount(count + 1);
  await fields.nth(count).fill(name);
  await fields.nth(count).press("Enter");
}
const row = (page: Page, index: number) => page.locator(".tr:not(.head):not(.foot)").nth(index);

test("fill a table, then see it as a board and a calendar", async ({ page }) => {
  await newDatabase(page, "Projects");
  for (const name of ["Website", "Catalogue", "Trade fair"]) await addRow(page, name);
  await row(page, 0).getByRole("button", { name: "Status: edit" }).click();
  await page.locator(".option-editor").getByRole("button", { name: "In progress" }).click();
  await expect(row(page, 0).locator(".tag")).toHaveText("In progress");
  await row(page, 0).getByRole("button", { name: "Date: edit" }).click();
  await page.locator(".calendar .today").click();
  await page.keyboard.press("Escape");
  await expect(row(page, 0)).toContainText("Today");

  await page.getByRole("button", { name: "Add a property" }).first().click();
  await page.locator(".menu").getByRole("button", { name: "Number" }).click();
  for (const [index, value] of ["1200", "800"].entries()) {
    await row(page, index).getByRole("button", { name: "Number: edit" }).click();
    await page.locator(".cell-editor input").fill(value);
    await page.keyboard.press("Enter");
  }
  await expect(row(page, 1)).toContainText("800");
  await page.locator(".total").nth(3).click();
  await page.getByRole("menuitem", { name: "Sum" }).click();
  await expect(page.locator(".total").nth(3)).toContainText("2000");

  await page.getByRole("button", { name: "Add a property" }).first().click();
  await page.locator(".menu").getByRole("button", { name: "Multi-select" }).click();
  await row(page, 1).getByRole("button", { name: "Multi-select: edit" }).click();
  await page.getByRole("textbox", { name: "Find an option" }).fill("Print");
  await page.keyboard.press("Enter");
  await expect(row(page, 1).locator(".tag")).toHaveText(["Not started", "Print"]);
  await page.keyboard.press("Escape");
  await page.screenshot({ path: "test-results/shots/table.png" });

  await page.getByRole("button", { name: "Add a view" }).click();
  await page.getByRole("menuitem", { name: "Board" }).click();
  const done = page.getByRole("region", { name: "Done", exact: true });
  await expect(page.getByRole("region", { name: "In progress" })).toContainText("Website");
  await done.scrollIntoViewIfNeeded();
  await page.locator(".card", { hasText: "Website" }).dragTo(done);
  await expect(done).toContainText("Website");
  await page.screenshot({ path: "test-results/shots/board.png" });
  await page.getByRole("button", { name: "Add a view" }).click();
  await page.getByRole("menuitem", { name: "Calendar" }).click();
  await expect(page.locator(".day.today")).toContainText("Website");
  await page.reload();
  await expect(page.locator(".day.today")).toContainText("Website");
  await page.screenshot({ path: "test-results/shots/calendar.png" });
});

test("filter, sort and open a row beside the table", async ({ page }) => {
  await newDatabase(page, "Reading list");
  for (const name of ["Walden", "Emma", "Middlemarch"]) await addRow(page, name);
  await page.getByRole("button", { name: "Sort" }).click();
  await page.getByRole("button", { name: "Add a sort" }).click();
  await page.keyboard.press("Escape");
  const names = () => page.getByRole("textbox", { name: "Name", exact: true }).evaluateAll((all) => all.map((element) => (element as HTMLInputElement).value));
  await expect.poll(names).toEqual(["Emma", "Middlemarch", "Walden"]);
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByRole("button", { name: "Add a rule" }).click();
  await page.getByRole("combobox", { name: "Property" }).selectOption({ label: "Name" });
  await page.getByRole("textbox", { name: "Value" }).fill("m");
  await page.keyboard.press("Enter");
  await expect.poll(names).toEqual(["Emma", "Middlemarch"]);
  await page.screenshot({ path: "test-results/shots/filter.png" });
  await page.keyboard.press("Escape");

  await row(page, 0).hover();
  await row(page, 0).getByRole("link", { name: "Open" }).click();
  const peek = page.getByRole("complementary", { name: "Open row" });
  await expect(peek.getByRole("textbox", { name: "Title" })).toHaveValue("Emma");
  await peek.getByRole("button", { name: "Status: edit" }).click();
  await page.locator(".option-editor").getByRole("button", { name: "Done" }).click();
  await expect(row(page, 0).locator(".tag")).toHaveText("Done");
  await peek.getByRole("textbox", { name: "Page text" }).click();
  await page.keyboard.type("Lent to Harriet");
  await page.screenshot({ path: "test-results/shots/peek.png" });
  await peek.getByRole("textbox", { name: "Title" }).fill("Emma, 1815");
  await expect.poll(names).toEqual(["Emma, 1815", "Middlemarch"]);
});
