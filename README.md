# 双向对话翻译 · Talk Translator（源码工程）

纯静态多语种实时对话翻译 PWA（GitHub Pages / QW Pages 通用）。

## 目录结构
```
talk-translator-src/
├─ src/                 源码（在这里改）
│  ├─ index.html        仅结构 + 外链 style.css / app.js
│  ├─ style.css         样式
│  ├─ app.js            逻辑（含 __APP_VERSION__ 占位符）
│  ├─ sw.js             Service Worker（含 __CACHE_VERSION__ 占位符）
│  ├─ manifest.webmanifest
│  ├─ icon.svg / icon-maskable.svg
│  ├─ version.json      ★ 版本号唯一来源（如 0.0.4）
│  └─ .nojekyll         GitHub Pages 关闭 Jekyll 处理
├─ build.mjs            零依赖构建：注入版本号 → 复制 src 到 dist（可选 esbuild 压缩）
├─ bump.mjs             自动递增版本号（0.0.4 → 0.0.5；满 999 进位）
├─ package.json         scripts: build / bump
├─ .github/workflows/deploy.yml  CI：推源码 → 自动构建 → 产物同步到仓库根目录
└─ dist/                构建产物（git 忽略，勿手改）
```

## 本地构建（需已安装 Node.js，本机为 v24）
```bash
node build.mjs        # 生成 dist/
node bump.mjs         # 版本号 +1（写回 src/version.json）
```
若想让 esbuild 压缩 JS/CSS：先 `npm install esbuild`，构建会自动启用；不装也能构建（输出未压缩但功能一致）。

## 版本号规则
`version.json` 的 `x.y.z`：每次发版 `z + 1`，`z` 到 999 再 +1 归零并 `y + 1`；`y` 同理进位到 `x`。
页面显示的 `V0.0.4` 由 `build.mjs` 在构建时写入 `app.js`，无需再手改字符串。

## 部署（两条独立通道）
1) GitHub Pages — 仓库 `bingfu-rgb/bilingual-talk-translator`，Pages 仍用 **Deploy from a branch: `main` / (root)**。
   以后只要把 `src/` 的改动（及 version.json）提交到 `main`，GitHub Actions 会自动 `build` 并把产物
   （index.html / style.css / app.js / sw.js / version.json 等）提交回**仓库根目录**，Pages 随即更新。
   根目录里那些文件是“构建产物”，由 CI 维护，不必手动编辑。
2) QW Pages — 直接把 `dist/` 目录发布即可（静态）。

## 提醒（环境限制，与代码无关）
- 华为（无谷歌服务）机型 Web Speech 语音识别基本不可用 → 用输入框打字翻译。
- 朗读使用系统本地 TTS 语音；某语言无本地语音时会回退到其它本地语音（发音可能不准）。
