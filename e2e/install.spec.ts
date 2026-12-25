import { expect, test } from "@playwright/test";

test("the workspace can be installed as an app", async ({ page, context }) => {
  await page.goto("/");
  const devtools = await context.newCDPSession(page);
  const { errors, data } = await devtools.send("Page.getAppManifest");
  expect(errors).toEqual([]);
  const manifest = JSON.parse(data!) as { name: string; icons: { src: string; sizes: string }[] };
  expect(manifest.name).toBe("Northwind Studio");
  for (const { src, sizes } of manifest.icons) {
    const size = await page.evaluate(async (address) => {
      const image = new Image();
      image.src = address;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    }, src);
    expect(size).toBe(sizes);
  }
  // Browsers used by tests are always private windows, which cannot install anything.
  const { installabilityErrors } = await devtools.send("Page.getInstallabilityErrors");
  expect(installabilityErrors.filter(({ errorId }) => errorId !== "in-incognito")).toEqual([]);

  const frame = () => page.locator('meta[name="theme-color"]').getAttribute("content");
  const light = await frame();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(frame).not.toBe(light);
});

test("without a connection there is a page that says so", async ({ page, context }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
  });
  await context.setOffline(true);
  await page.goto("/settings/account");
  await expect(page.getByRole("heading", { name: "No connection" })).toBeVisible();
  await page.screenshot({ path: "test-results/shots/offline.png" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: "test-results/shots/offline-dark.png" });
  await context.setOffline(false);
  await page.getByRole("link", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
});
