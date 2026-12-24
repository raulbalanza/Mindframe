import { afterAll, beforeAll, expect, test } from "vitest";
import { loadEnv } from "../server/env.ts";
import { startServer, type TestServer } from "./harness.ts";

const S3 = { S3_BUCKET: "mindframe", S3_ACCESS_KEY: "GK1", S3_SECRET_KEY: "secret" };

let s: TestServer;
beforeAll(async () => {
  // Nothing listens there.
  s = await startServer({ ...S3, S3_ENDPOINT: "http://127.0.0.1:9" });
  await s.setup();
});
afterAll(() => s.stop());

test("half a storage configuration is refused", () => {
  expect(() => loadEnv({ DATABASE_URL: "memory:", ...S3 })).toThrow(/S3_ENDPOINT/);
  expect(() => loadEnv({ DATABASE_URL: "memory:", ...S3, S3_ENDPOINT: "garage" })).toThrow(/S3_ENDPOINT/);
});

test("an upload says so when the storage does not answer, and leaves nothing behind", async () => {
  const { id } = await s.admin.api.pages.create.mutate({ title: "No storage" });
  const response = await s.admin.request("POST", `/files?pageId=${id}`, {
    headers: { "content-type": "multipart/form-data; boundary=XX" },
    body: '--XX\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nx\r\n--XX--\r\n',
  });
  expect(response.statusCode).toBe(502);
  expect(response.json().message).toContain("could not be saved");
  await expect(s.app.storage.check()).rejects.toThrow();
});
