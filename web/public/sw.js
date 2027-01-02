/**
 * Braidlog service worker: an offline-capable app shell.
 *
 * - Navigation is network-first and falls back to the cached shell ("/"), which is an HTML
 *   document. A failed JS/CSS request must never receive that HTML (the old worker did, and the
 *   browser then tried to execute index.html as a module).
 * - Content-hashed build output under /assets/ and /viewer/ is cache-first and kept for a year.
 * - Other same-origin static files use stale-while-revalidate.
 * - /api/ is never intercepted: a note body is private data with its own cache in the app.
 *
 * Phase 4 (9-B): the worker also receives Web Push. A `push` shows one notification and a
 * `notificationclick` focuses the app (or opens it) at the note the message names. `/api/` is
 * still never intercepted: a notification carries a title and a note id, never a note body.
 *
 * v9: the build stamps an id so every deploy installs a new worker and replaces old caches.
 * Root navigations refresh the offline shell. Hashed assets stay immutable and /api/ is
 * still never intercepted.
 *
 * v8: `notificationclick` also posts the target note to the open window (`braidlog:open-note`).
 * `client.navigate` is ignored or slow in some mobile PWAs, so the page opens the note itself and
 * cleans the address to `/memo/<id>`; the navigate stays as the fallback when the message is lost.
 */
const VERSION = "v9";
/** Stamped by web/vite.config.ts at build time, so every deploy changes this file's bytes. */
const BUILD_ID = "__BRAIDLOG_BUILD_ID__";
const SHELL_CACHE = `braidlog-shell-${VERSION}-${BUILD_ID}`;
const RUNTIME_CACHE = `braidlog-runtime-${VERSION}-${BUILD_ID}`;
const SHELL_URLS = ["/index.html", "/manifest.webmanifest"];
const STATIC_FILE_RE = /\.(?:css|js|mjs|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|webmanifest)$/i;
/** Old hashed assets must not pile up forever in the runtime cache across deploys. */
const RUNTIME_LIMIT = 120;

self.addEventListener("install", (event) => {
  // The install fails (and the previous worker stays in charge) when the shell itself cannot be
  // cached. A half-installed worker that activates and deletes the last good cache is worse than
  // an old worker: offline would then show a blank page.
  event.waitUntil(precacheShell());
  self.skipWaiting();
});

// A rejected install never reaches activate. Build-specific cache names leave
// the previous worker and its complete shell intact on any entry failure.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE && /^braidlog-(shell|runtime)-/.test(key))
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  const shell = await fetch(new Request("/", { cache: "reload" }));
  if (!shell.ok) throw new Error("shell_unavailable");
  await cacheShell(cache, shell);
  await Promise.all(SHELL_URLS.map((url) => cache.add(new Request(url, { cache: "reload" })).catch(() => null)));
}

// Also gate root navigation refreshes: an older active worker must not
// overwrite its last usable HTML when a new deployment is incomplete.
async function cacheShell(cache, shell) {
  const html = await shell.clone().text();
  const required = new Set();
  const optional = new Set();
  for (const [tag, kind] of html.matchAll(/<(script|link|img)\b[^>]*>/gi)) {
    const attrs = new Map();
    for (const [, key, quoted, bare] of tag.matchAll(/\s([\w-]+)\s*=\s*(?:["']([^"']*)["']|([^\s>]+))/g)) {
      attrs.set(key.toLowerCase(), quoted ?? bare);
    }
    const link = kind.toLowerCase() === "link";
    const url = attrs.get(link ? "href" : "src");
    if (!url?.startsWith("/assets/")) continue;
    const entry = link ? /\b(stylesheet|modulepreload)\b/i.test(attrs.get("rel") ?? "")
      : kind.toLowerCase() === "script" && attrs.get("type")?.toLowerCase() === "module";
    (entry ? required : optional).add(url);
  }
  await Promise.all([...required].map(async (url) => {
    if (!(await cache.match(url))) await cache.add(new Request(url, { cache: "reload" }));
  }));
  await cache.put("/", shell);
  await Promise.all([...optional].filter(url => !required.has(url))
    .map(url => cache.add(new Request(url, { cache: "reload" })).catch(() => null)));
}

function isCacheable(response) {
  // Only a real, complete, same-origin answer is worth keeping.
  return Boolean(response) && response.ok && response.type === "basic" && !response.redirected;
}

async function trimRuntime(cache) {
  const keys = await cache.keys();
  if (keys.length <= RUNTIME_LIMIT) return;
  // Cache.keys() is insertion order: drop the oldest entries first.
  await Promise.all(keys.slice(0, keys.length - RUNTIME_LIMIT).map((request) => cache.delete(request))).catch(
    () => null,
  );
}

async function networkFirstNavigation(event) {
  try {
    const response = await fetch(event.request);
    if (response.ok) {
      let pathname = "";
      try { pathname = new URL(event.request.url).pathname; } catch { pathname = ""; }
      if (pathname === "/" || pathname === "/index.html") {
        const copy = response.clone();
        event.waitUntil(
          caches.open(SHELL_CACHE).then((cache) => cacheShell(cache, copy)).catch(() => null),
        );
      }
      return response;
    }
    // A 5xx is not a page the reader can use either: fall back to the shell, as when offline.
    if (response.status < 500) return response;
  } catch {
    // offline: the cached shell below
  }
  const cached = (await caches.match("/", { cacheName: SHELL_CACHE })) || (await caches.match("/"));
  return cached || Response.error();
}

async function cacheFirstAsset(event) {
  const runtime = await caches.open(RUNTIME_CACHE);
  // The shell pre-caches its entry files into SHELL_CACHE; checking only the runtime cache made
  // an installed worker fail to serve exactly the files it had already stored.
  const cached = (await runtime.match(event.request)) || (await caches.match(event.request));
  if (cached) return cached;
  try {
    const response = await fetch(event.request);
    if (isCacheable(response)) {
      event.waitUntil(runtime.put(event.request, response.clone()).then(() => trimRuntime(runtime)).catch(() => null));
    }
    return response;
  } catch {
    return Response.error();
  }
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = (await cache.match(event.request)) || (await caches.match(event.request));
  const network = fetch(event.request)
    .then(async (response) => {
      if (isCacheable(response)) {
        await cache.put(event.request, response.clone()).catch(() => null);
        await trimRuntime(cache);
      }
      return response;
    })
    .catch(() => cached || Response.error());
  // The revalidation belongs to this event's lifetime even when the cached copy answers.
  event.waitUntil(network);
  return cached || network;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/sw.js") return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(event));
    return;
  }
  // The 3D graph stage is a fixed URL that changes with every deploy (the app asks for it with the
  // build id as a query). Left to stale-while-revalidate it would draw yesterday's stage on the
  // first visit after a release, so it stays out of the worker entirely.
  if (url.pathname.startsWith("/graph3d/")) return;
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/viewer/")) {
    event.respondWith(cacheFirstAsset(event));
    return;
  }
  if (STATIC_FILE_RE.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(event));
  }
});

// ---------------------------------------------------------------------------------------------
// Web Push (Phase 4 · 9-B)
//
// The payload is the JSON the Worker sent through `aes128gcm`; the browser has already decrypted
// it before this handler runs. A malformed payload still shows something — a push that arrives
// and does nothing looks like a broken app.
// ---------------------------------------------------------------------------------------------
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    try {
      data = { title: "Braidlog", body: event.data ? event.data.text() : "" };
    } catch {
      data = { title: "Braidlog", body: "" };
    }
  }
  const title = typeof data.title === "string" && data.title ? data.title : "Braidlog";
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  const options = {
    body: typeof data.body === "string" ? data.body.slice(0, 240) : "",
    tag: typeof data.tag === "string" ? data.tag : undefined,
    data: { url },
    icon: "/logo.png",
    badge: "/logo.png",
    lang: "ko",
  };
  event.waitUntil(
    (async () => {
      // One notification per note: a second edit replaces the first instead of piling up.
      const existing = options.tag ? await self.registration.getNotifications({ tag: options.tag }) : [];
      for (const notification of existing) notification.close();
      await self.registration.showNotification(title, options);
    })().catch(() => undefined),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(
    (event.notification.data && event.notification.data.url) || "/",
    self.location.origin,
  ).toString();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        let sameOrigin = false;
        try {
          sameOrigin = new URL(client.url).origin === self.location.origin;
        } catch {
          sameOrigin = false;
        }
        if (!sameOrigin) continue;
        await client.focus();
        // Tell the open page directly: a mobile PWA may ignore or delay `navigate`, and the page
        // opens the note in place (then cleans its own address to `/memo/<id>`).
        try {
          client.postMessage({ type: "braidlog:open-note", url: target });
        } catch {
          // The window went away between matchAll and the message; navigate/openWindow below decide.
        }
        // `navigate` exists on a WindowClient; a service worker cannot add history, so the app
        // reads the query it lands with (and a page that missed the message still opens the note).
        if (typeof client.navigate === "function") await client.navigate(target).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(target);
    })().catch(() => undefined),
  );
});
