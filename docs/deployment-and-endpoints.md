---
type: operations
title: 本地端口、服务地址注入、静态服务与部署缓存
updated: 2026-11-30
sources:
  - config/endpoints.json
  - src/application/endpoints.ts
  - vite.config.ts
  - tools/serve-built.ts
  - tools/build-version.ts
  - tools/deploy.ts
  - deploy/nginx/catgo.online-web.conf
  - tests/endpoints.test.ts
  - tests/serve-built.test.ts
related:
  - architecture.md
  - save-and-cloud.md
  - android-and-update.md
  - debugging-and-diagnostics.md
---

# 本地端口、服务地址注入、静态服务与部署缓存

网页开发服、本地打包预览、线上 HTTPS 生产站与 Android 内置壳围绕统一的端口分工与单点地址契约运行。

## 1. 服务端口拓扑

启动任何服务前先用 `ss -ltnp | grep -E '4003|4004|4014'` 查看监听状态；端口已在监听时直接复用，禁止重复启动撞端口。

| 端口 | 角色 | 启动 / 托管方式 | 说明 |
|---|---|---|---|
| **443** | 线上 HTTPS 生产入口 | 系统 nginx（`deploy/nginx/catgo.online-web.conf` + certbot） | 终止 TLS，校验 `client_max_body_size 4m`，反向代理至 `127.0.0.1:4014` |
| **4014** | 线上打包静态与接口服务 | `inoita-game-v2.service`（`tools/serve-built.ts`） | 仅监听本机，直接读磁盘 `dist/`，同时挂载 `/__cloud`、`/update/*` 与 `/__diagnostics/report` |
| **4004** | 本地打包预览服务 | `npm run serve`（可加 `--cloud-data /tmp/inoita-cloud`） | 与 4014 同一套 `serve-built.ts`，默认端口 4004，避免误碰生产云存档数据 |
| **4003** | Vite 开发服务器 | `npm run dev`（`vite.config.ts`） | 代码直读 `src/`；`/content` 请求由 `buildContent` 实时按生产规则编译到临时目录提供（避免开发态多加载重复贴图）；挂载开发态 `/__cloud`（写 `.cloud-save-dev/`）与 `/__diagnostics/report` |

## 2. 服务地址单点契约（`endpoints.json` & `__inoitaEndpoints`）

云存档与诊断上报共用一套服务根地址配置（`config/endpoints.json`），网页代码中严禁硬编码域名：

```json
{
  "version": 1,
  "environments": {
    "web": { "serverBaseUrl": "" },
    "androidDebug": { "serverBaseUrl": "http://127.0.0.1:4003" },
    "androidRelease": { "serverBaseUrl": "https://catgo.online" }
  }
}
```

- **网页始终同源**：`web.serverBaseUrl` 固定为空串，无论从 `localhost:4003`、局域网 IP 还是 `https://catgo.online` 打开，接口统一走相对路径 `/__cloud` 与 `/__diagnostics/report`。
- **Android 宿主前置注入**：APK 内的 `AssetContentServer` 在返回 `index.html` 时于 `<head>` 最前面注入 `/__native/bootstrap.js`（早于 `diagnostics.js` 与游戏入口执行），写入 `globalThis.__inoitaEndpoints`：
  - APK 页面自身运行在 `https://inoita.invalid` 同源下，`cloudBase` 与 `diagnosticsReport` 指向该内置内容服务的同源路径；`/__cloud` 由原生层反向代理至 `config/endpoints.json` 派生的 HTTPS 地址（不转发 `Origin` 头，彻底免除 CORS 耦合），诊断走原生 `Diagnostics`。
  - `src/application/endpoints.ts` 是网页侧唯一解析入口：非本机地址强制要求 HTTPS（仅 `127.0.0.1`、`localhost` 及 IPv6 回环 `::1` / `[::1]` 放行 HTTP 供 `adb reverse tcp:4003 tcp:4003` USB 调试；当前 `android/app/build.gradle` 默认读取 `androidRelease`，若需打调试包走 4003 按 `buildType` 切换）。
  - 热更新检查地址同样从 `androidRelease.serverBaseUrl` 派生（正式 `/update/latest.json`，自测 `/update/latest-staging.json`），热更新产物包内不写任何 API 域名。

## 3. 版本化缓存头、构建替换与部署核验

- **加载边界拼版本与缓存分级（`build-version.ts`、`serve-built.ts`）**：
  - 构建对 `public/assets` 与 `public/content` 计算内容哈希并通过 Vite `define` 注入 `__STORY_ASSET_VERSION__` / `__STORY_CONTENT_VERSION__`；仅在加载边界（`content-loader.ts`、`audio-scene.ts`、`scene-assets.ts`、`game-audio.ts`、`ui/dom/assets.ts` 及构建期 `index.html` 静态资源地址）追加 `?v=`，不污染内容字段或纹理键。
  - **一年 `immutable`**：Vite 带哈希的 `/bundles/*`、热更清单 `/update/<buildId>.json(.sig)`，以及 `?v=` 与当前 `dist/.build-meta.json` 完全匹配的 `/assets/*`、`/content/*`。
  - **`no-cache` + ETag / `no-store`**：`index.html`、`diagnostics.js`、`manifest.webmanifest` 及无版本/旧版本静态文件返回 `no-cache`；`/update/latest*.json(.sig)` 与全部 `/__cloud/*` 接口返回 `no-store`。
  - 文本资源按需 gzip，图片与 MP3 不重复压缩，MP3 支持单段 `Range`（iOS 音频拖动必需）；构建替换 `dist/` 缺失的极短窗口内所有静态请求经 75ms 重试后返回 `503`（`dist/` 存在仅 `index.html` 缺失时 `/` 返回 `503`，其余缺失路径返回 `404`）。
- **构建生效与进程重启边界**：
  - **只改前端代码、内容或素材**：运行 `npm run deploy`（依次执行 `typecheck` → `lint:wiki` → `build` → 请求 `https://catgo.online/__build` 比对 `builtAt`/`assetVersion`/`contentVersion`、确认首页与入口 `bundles/*.js` 返回 2xx、经 `HEAD /assets/ui/app-icon.png?v=<assetVersion>` 核验 `immutable` 缓存头，并同时拉取 `/update/latest.json` 与 `/update/latest-staging.json` 及对应清单和 `.sig` 验签核对 `buildId`）。`4014` 静态服务直接读磁盘，**构建完立即生效，无需重启 Node 服务或 nginx**。
  - **改动服务端代码**：修改 `tools/serve-built.ts`、`cloud-save-*.ts`、`diagnostic-collector.mjs` 或 `build-version.ts` 后，必须重启常驻进程（`systemctl --user restart inoita-game-v2`）；修改 nginx 配置后执行 `nginx -t` 并 reload。
- **回滚约束**：`dist/` 不进 Git，网页与内容回滚通过 `git revert` 对应提交后重新运行 `npm run deploy` 生成新构建（Android 热更新不支持降级旧时间戳构建，详见 [Android 宿主与热更新](android-and-update.md)）。
