import { defineConfig } from "@playwright/test";

/**
 * Needs the services from docker-compose.dev.yml and a build ("npm run build").
 * The tests use a database and a bucket of their own, both called "e2e", which are emptied first.
 */
const port = 3100;
export const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgres://mindframe:mindframe@localhost:5439/e2e";

export default defineConfig({
  testDir: "e2e",
  timeout: 25_000,
  expect: { timeout: 8_000 },
  workers: 4,
  fullyParallel: true,
  reporter: [["list"]],
  use: {
    actionTimeout: 8_000,
    baseURL: `http://localhost:${port}`,
    channel: process.env.E2E_CHANNEL ?? "chrome",
    viewport: { width: 1360, height: 860 },
    permissions: ["clipboard-read", "clipboard-write"],
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "setup", testMatch: "setup.ts" },
    { name: "app", testMatch: "*.spec.ts", testIgnore: "private-space.spec.ts", dependencies: ["setup"], use: { storageState: "test-results/.auth/admin.json" } },
    // Changes a setting of the whole workspace, so nothing else may run at the same time.
    { name: "settings", testMatch: "private-space.spec.ts", dependencies: ["app"], use: { storageState: "test-results/.auth/admin.json" } },
  ],
  webServer: {
    command: "node e2e/reset.mjs && node dist/server/index.js",
    url: `http://localhost:${port}/health`,
    reuseExistingServer: false,
    env: {
      PORT: String(port),
      APP_URL: `http://localhost:${port}`,
      DATABASE_URL,
      S3_ENDPOINT: "http://localhost:3900",
      S3_BUCKET: "e2e",
      S3_ACCESS_KEY: "GK6d696e646672616d65646576",
      S3_SECRET_KEY: "6d696e646672616d652d6465762d6f6e6c792d6d696e646672616d652d646576",
      MAX_UPLOAD_MB: "20",
      OIDC_ISSUER: "http://localhost:8089/realms/mindframe",
      OIDC_CLIENT_ID: "mindframe",
      OIDC_CLIENT_SECRET: "mindframe-dev-secret",
      OIDC_NAME: "Keycloak",
      OIDC_ROLE_CLAIM: "groups",
      OIDC_ADMIN_VALUES: "mindframe-admins",
    },
  },
});
