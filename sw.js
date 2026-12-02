// Service worker for the static build. Keeps on this device:
// - the Python runtime (Pyodide, from the CDN): cache first, it never changes for a pinned version;
// - card images from pokemontcg.io: cache first, so a match never waits on the network;
// - the site's own files: network first (a new deploy shows up), cache as the offline fallback.
const RUNTIME = "tcgsim-runtime-v1";
const IMAGES = "tcgsim-images-v3";
const SITE = "tcgsim-site-v1";
const KEEP = new Set([RUNTIME, IMAGES, SITE]);
// pokemontcg.io records point at both hosts (newer sets are on scrydex)
const IMAGE_HOSTS = new Set(["images.pokemontcg.io", "images.scrydex.com"]);

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (!KEEP.has(k)) await caches.delete(k);
  await self.clients.claim();
})()));

async function cacheFirst(cacheName, req) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone()).catch(() => {});
  return res;
}

// Card images: fetched with CORS (pokemontcg.io allows it) so the cache holds real, measurable responses rather
// than opaque ones, which browsers count as several MB each against the storage quota.
async function image(req) {
  const cache = await caches.open(IMAGES);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  try {
    // cache: "reload" skips the HTTP cache, whose copies from plain <img> loads may lack the CORS header
    const res = await fetch(req.url, { mode: "cors", credentials: "omit", cache: "reload" });
    if (res.ok) cache.put(req.url, res.clone()).catch(() => {});
    return res;
  } catch {
    return fetch(req); // fall back to a plain (opaque) image request
  }
}

async function networkFirst(req) {
  const cache = await caches.open(SITE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch (e) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.hostname === "cdn.jsdelivr.net" && url.pathname.startsWith("/pyodide/")) e.respondWith(cacheFirst(RUNTIME, req));
  else if (IMAGE_HOSTS.has(url.hostname)) e.respondWith(image(req));
  else if (url.origin === self.location.origin) e.respondWith(networkFirst(req));
});
