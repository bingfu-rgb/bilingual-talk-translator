// Service Worker — 双向对话翻译 · Talk Translator
// 策略：导航页 network-first + 离线兜底 index.html；静态资源/CDN cache-first；翻译 API 直连不缓存。
// 缓存版本 __CACHE_VERSION__ 由构建脚本从 version.json 注入。
var VERSION = "__CACHE_VERSION__";
var CORE = "tt-core-" + VERSION;
var RUNTIME = "tt-runtime-" + VERSION;
var CORE_ASSETS = ["./", "index.html", "style.css", "app.js", "manifest.webmanifest", "version.json", "icon.svg", "icon-maskable.svg"];
var CDN_HOSTS = ["cdn.jsdelivr.net", "unpkg.com"];

self.addEventListener("install", function(e){
  e.waitUntil((async function(){
    var c = await caches.open(CORE);
    for (var i=0;i<CORE_ASSETS.length;i++){
      try { await c.add(new Request(CORE_ASSETS[i], { cache: "reload" })); } catch(err){ /* 单文件失败不阻塞安装 */ }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", function(e){
  e.waitUntil((async function(){
    var keys = await caches.keys();
    for (var i=0;i<keys.length;i++){
      if (keys[i] !== CORE && keys[i] !== RUNTIME) { try { await caches.delete(keys[i]); } catch(err){} }
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", function(e){
  var req = e.request;
  if (req.method !== "GET") return;
  var url; try { url = new URL(req.url); } catch(err){ return; }

  // 翻译 API 永远直连，绝不缓存（否则结果陈旧）
  if (url.hostname.indexOf("mymemory") >= 0) return;
  if (url.hostname.endsWith("microsofttranslator.com")) return;

  // 导航请求：网络优先，离线回退到缓存的 index.html
  if (req.mode === "navigate") {
    e.respondWith((async function(){
      try {
        var r = await fetch(req);
        if (r && r.ok) {
          var c = await caches.open(CORE);
          try { c.put("index.html", r.clone()); } catch(err){}
          return r;
        }
      } catch(err){}
      var c2 = await caches.open(CORE);
      return (await c2.match("index.html")) || (await c2.match("./")) || Response.error();
    })());
    return;
  }

  var isCdn = CDN_HOSTS.indexOf(url.hostname) >= 0;
  var isStatic = url.origin === self.location.origin || isCdn;
  if (!isStatic) return;
  if (req.destination === "document") return;

  e.respondWith((async function(){
    var cache = await caches.open(RUNTIME);
    var hit = await cache.match(req);
    if (hit) return hit;
    try {
      var r = await fetch(req);
      if (r && r.ok) { try { await cache.put(req, r.clone()); } catch(err){} }
      return r;
    } catch(err) {
      var fallback = await cache.match(req);
      return fallback || Response.error();
    }
  })());
});
