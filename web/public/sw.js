/*
 * Only for the moment without a connection: then there is a page that says so. Nothing else is kept,
 * because pages are edited live and an old copy of the app would not fit the server.
 */
const CACHE = "offline-1";
const PAGE = "/offline.html";

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(new Request(PAGE, { cache: "reload" }))));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (event) => {
  const { request } = event;
  // Downloads and signing in elsewhere are none of its business.
  if (request.mode !== "navigate" || request.method !== "GET" || /^\/(files|export|auth)\//.test(new URL(request.url).pathname)) return;
  event.respondWith(fetch(request).catch(async () => (await caches.match(PAGE)) ?? Response.error()));
});
