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

## 部署（主部署与镜像）
**主部署：QW Pages** — https://yq42qcav.qwenwork.host/ （正式地址。日常使用与发版均以这里为准，每次发版第一时间发布。）

**镜像：GitHub Pages** — https://bingfu-rgb.github.io/bilingual-talk-translator/ （仓库 `bingfu-rgb/bilingual-talk-translator`，仅作为备份镜像，**只在发版时同步**，短时间与主部署不同步属正常。）

标准发版流程：
1. 改 `src/`（或 `src/version.json`）→ `node bump.mjs` → `node build.mjs`
2. 推送源码到 GitHub `main` → CI 自动构建并把产物提交回根目录 → Pages 更新
3. 把 `dist/` 发布到 QW Pages（主部署上线）

> 一致性约定：功能更新必须先落主部署（QW Pages）；镜像允许滞后。用户数据（SQLite 历史）保存在各设备浏览器本地，不跨设备同步——见应用“设置”里的多设备提示。

## 提醒（环境限制，与代码无关）
- 华为（无谷歌服务）机型 Web Speech 语音识别基本不可用 → 用输入框打字翻译。
- 朗读使用系统本地 TTS 语音；某语言无本地语音时会回退到其它本地语音（发音可能不准）。
