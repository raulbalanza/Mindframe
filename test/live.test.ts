import { afterAll, beforeAll, expect, test } from "vitest";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import * as Y from "yjs";
import { ORIGIN, startServer, type TestServer } from "./harness.ts";

let s: TestServer;
let base: string;
beforeAll(async () => {
  s = await startServer();
  await s.setup();
  await s.server.listen({ port: 0, host: "127.0.0.1" });
  base = `ws://127.0.0.1:${(s.server.server.address() as AddressInfo).port}`;
});
afterAll(() => s.stop());

const open: (() => void)[] = [];
afterAll(() => open.forEach((close) => close()));

function editor(cookie: string, pageId: string) {
  class Socket extends WebSocket {
    constructor(url: string) {
      super(url, { headers: { cookie, origin: ORIGIN } });
    }
  }
  const events: string[] = [];
  const document = new Y.Doc();
  const websocketProvider = new HocuspocusProviderWebsocket({ url: `${base}/live/doc`, WebSocketPolyfill: Socket, maxAttempts: 1 });
  const provider = new HocuspocusProvider({
    websocketProvider,
    name: pageId,
    document,
    token: "cookie",
    onSynced: () => events.push("synced"),
    onAuthenticated: ({ scope }) => events.push(scope),
    onAuthenticationFailed: () => events.push("denied"),
  });
  provider.attach();
  const close = () => {
    provider.destroy();
    websocketProvider.destroy();
  };
  open.push(close);
  return { document, provider, events, close, text: () => document.getXmlFragment("default").toString() };
}
const type = (document: Y.Doc, text: string) => {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  document.getXmlFragment("default").insert(0, [paragraph]);
};
const until = async (check: () => unknown) => {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out");
};

test("two people edit together, readers cannot write, strangers cannot look", async () => {
  const [bob, eve] = [await s.join("Bob"), await s.join("Eve")];
  const { id } = await s.admin.api.pages.create.mutate({ title: "Live" });
  await s.admin.api.sharing.grant.mutate({ id, userIds: [bob.id], level: "edit" });
  const a = editor(s.admin.cookie(), id);
  const b = editor(bob.cookie(), id);
  const stranger = editor(eve.cookie(), id);
  await until(() => a.events.includes("synced") && b.events.includes("synced") && stranger.events.includes("denied"));
  type(a.document, "hello from ada");
  await until(() => b.text().includes("hello from ada"));
  expect(stranger.text()).toBe("");
  await until(async () => (await s.admin.api.pages.search.query({ query: "hello ada" })).length > 0);

  // Taking away edit rights applies to the open connection.
  await s.admin.api.sharing.grant.mutate({ id, userIds: [bob.id], level: "view" });
  const reader = editor(bob.cookie(), id);
  await until(() => reader.events.includes("synced"));
  expect(reader.events).toContain("readonly");
  type(reader.document, "forbidden change");
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(a.text()).not.toContain("forbidden change");
}, 30_000);

test("events reach signed-in browsers only, and not from other sites", async () => {
  const attempt = (headers: Record<string, string>) =>
    new Promise<string>((resolve) => {
      const socket = new WebSocket(`${base}/live/events`, { headers });
      socket.on("open", () => (socket.terminate(), resolve("open")));
      socket.on("unexpected-response", (_request, response) => resolve(String(response.statusCode)));
      socket.on("error", () => {});
    });
  expect(await attempt({ origin: ORIGIN })).toBe("401");
  expect(await attempt({ origin: "https://evil.example", cookie: s.admin.cookie() })).toBe("403");

  const socket = new WebSocket(`${base}/live/events`, { headers: { origin: ORIGIN, cookie: s.admin.cookie() } });
  const seen: string[] = [];
  socket.on("message", (data) => seen.push(JSON.parse(String(data)).type));
  await new Promise((resolve) => socket.on("open", resolve));
  await s.admin.api.pages.create.mutate({ title: "Ping" });
  await until(() => seen.includes("tree"));
  const closed = new Promise<number>((resolve) => socket.on("close", resolve));
  await s.admin.api.auth.logout.mutate();
  expect(await closed).toBe(4401);
});
