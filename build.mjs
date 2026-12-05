// build.mjs — 零依赖构建脚本
// 读取 src/version.json 作为版本号唯一来源，注入到 app.js(__APP_VERSION__) 与 sw.js(__CACHE_VERSION__)，
// 并把 src/ 下的静态资源复制到 dist/ 作为 GitHub Pages 部署产物。
// 若环境里存在 esbuild，则额外做 JS/CSS 压缩；不存在也能正常构建（原样输出）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
const SRC = path.join(ROOT, "src");
const DIST = path.join(ROOT, "dist");

function readUtf8(p){ return fs.readFileSync(p, "utf8"); }
function writeUtf8(p, s){ fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, "utf8"); }

// 1) 版本号
let version = "0.0.0";
try {
  const vj = JSON.parse(readUtf8(path.join(SRC, "version.json")));
  if (vj && typeof vj.version === "string" && /^\d+\.\d+\.\d+$/.test(vj.version)) version = vj.version;
} catch (e) {
  console.warn("version.json 读取失败，使用 0.0.0：", e.message);
}
const appVersion = "V" + version;
const cacheVersion = "v" + version;
const buildTime = new Date().toISOString();

// 2) 可选 esbuild 压缩
let esbuild = null;
try { esbuild = await import("esbuild"); } catch (e) { esbuild = null; }
async function minJs(code){
  if (!esbuild) return code;
  const r = await esbuild.transform(code, { minify: true, target: "es2018" });
  return r.code;
}
async function minCss(code){
  if (!esbuild) return code;
  const r = await esbuild.transform(code, { minify: true, loader: "css" });
  return r.code;
}

// 3) 重建 dist
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// index.html（原样，资源以外链引用）
writeUtf8(path.join(DIST, "index.html"), readUtf8(path.join(SRC, "index.html")));

// style.css（可压缩）
writeUtf8(path.join(DIST, "style.css"), await minCss(readUtf8(path.join(SRC, "style.css"))));

// app.js（注入版本 + 可压缩）
const appRaw = readUtf8(path.join(SRC, "app.js")).replace(/__APP_VERSION__/g, appVersion);
writeUtf8(path.join(DIST, "app.js"), await minJs(appRaw));

// sw.js（注入缓存版本，保持可读，不压缩以免影响 SW 解析）
const swRaw = readUtf8(path.join(SRC, "sw.js")).replace(/__CACHE_VERSION__/g, cacheVersion);
writeUtf8(path.join(DIST, "sw.js"), swRaw);

// 静态资源原样复制
for (const f of ["manifest.webmanifest", "icon.svg", "icon-maskable.svg", ".nojekyll"]) {
  const p = path.join(SRC, f);
  if (fs.existsSync(p)) fs.copyFileSync(p, path.join(DIST, f));
}

// version.json（附带构建时间与缓存版本，供页面/工具读取）
writeUtf8(path.join(DIST, "version.json"), JSON.stringify({ version, appVersion, cacheVersion, buildTime }, null, 2) + "\n");

console.log("[build] version   =", appVersion);
console.log("[build] cache     =", cacheVersion);
console.log("[build] minifier  =", esbuild ? "esbuild" : "none (raw)");
console.log("[build] output    =", DIST);
console.log("[build] files     =", fs.readdirSync(DIST).join(", "));
