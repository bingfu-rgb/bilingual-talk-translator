// bump.mjs — 自动递增版本号（写回 src/version.json）
// 规则：最后一段 +1；后两段各自最大 999，达到 999 再 +1 归零并向左进 1。
//   0.0.3 -> 0.0.4；0.0.999 -> 0.1.0；0.999.999 -> 1.0.0
// 用法： node bump.mjs           （段 +1，默认第 3 段）
//       node bump.mjs major      （进“大”位：次版本号 +1，补丁归零，如 0.4.7 -> 0.5.0）
//       node bump.mjs minor      （同上，兼容叫法）
//       node bump.mjs patch      （默认，补丁位 +1，如 0.4.7 -> 0.4.8）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vpath = path.join(__dirname, "src", "version.json");
const data = JSON.parse(fs.readFileSync(vpath, "utf8"));
let v = String(data.version || "0.0.0").trim();
if (!/^\d+\.\d+\.\d+$/.test(v)) { console.error("非法版本号：" + v); process.exit(1); }
let [a, b, c] = v.split(".").map(Number);
const MAX = 999;
const kind = (process.argv[2] || "patch").toLowerCase();

if (kind === "major" || kind === "minor") {
  b = b + 1; c = 0;
  if (b > MAX) { b = 0; a = a + 1; }
} else {
  c = c + 1;
  if (c > MAX) { c = 0; b = b + 1; if (b > MAX) { b = 0; a = a + 1; } }
}

const next = a + "." + b + "." + c;
data.version = next;
fs.writeFileSync(vpath, JSON.stringify(data, null, 2) + "\n", "utf8");
console.log("[bump] " + v + " -> " + next);
