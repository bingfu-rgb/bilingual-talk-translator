// Service Worker for 双向对话翻译 · Talk Translator
// 策略：导航请求 network-first + 离线回退 index.html；静态资源 cache-first（含 sql.js CDN，支持离线）；翻译 API 直连不缓存。
const VERSION = "v0.0.3";
const CORE = "tt-core-" + VERSION;
const RUNTIME = "tt-runtime-" + VERSION;
const CORE_ASSETS = ["./", "index.html", "manifest.webmanifest", "icon.svg", "icon-maskable.svg"];
const CDN_HOSTS = ["cdn.jsdelivr.net", "unpkg.com"];

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CORE);
    for (const url of CORE_ASSETS) {
      try { await c.add(new Request(url, { cache: "reload" })); } catch (err) { /* 单文件失败不阻塞安装 */ }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key !== CORE && key !== RUNTIME) { try { await caches.delete(key); } catch (err) {} }
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  let url; try { url = new URL(req.url); } catch (err) { return; }

  // 翻译 API 永远直连，不缓存（避免陈旧译文）
  if (url.hostname.indexOf("mymemory") >= 0) return;
  if (url.hostname.endsWith("microsofttranslator.com")) return;

  // 导航：网络优先，离线回退到缓存的 index.html
  if (req.mode === "navigate") {
    e.respondWith((async () => {
      try {
        const r = await fetch(req);
        if (r && r.ok) {
          const c = await caches.open(CORE);
          try { c.put("index.html", r.clone()); } catch (err) {}
          return r;
        }
      } catch (err) {}
      const c = await caches.open(CORE);
      return (await c.match("index.html")) || (await c.match("./")) || Response.error();
    })());
    return;
  }

  const isCdn = CDN_HOSTS.indexOf(url.hostname) >= 0;
  const isStatic = url.origin === self.location.origin || isCdn;
  if (!isStatic) return;
  if (req.destination === "document") return;

  e.respondWith((async () => {
    const cache = await caches.open(RUNTIME);
    const hit = await cache.match(req);
    if (hit) return hit;
    try {
      const r = await fetch(req);
      if (r && r.ok) { try { await cache.put(req, r.clone()); } catch (err) {} }
      return r;
    } catch (err) {
      const fallback = await cache.match(req);
      return fallback || Response.error();
    }
  })());
});
