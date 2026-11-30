---
type: operations
title: Android Cefrium 宿主壳与增量热更新
updated: 2026-11-30
sources:
  - android/build.gradle
  - android/app/build.gradle
  - android/update-public-key.txt
  - src/application/live-update.ts
  - src/application/native-frame-rate.ts
  - tools/build-apk.mjs
  - tools/verify-apk.mjs
  - tools/update-manifest.ts
  - tools/update-key.ts
  - tools/verify-update.ts
  - tests/update-manifest.test.ts
related:
  - deployment-and-endpoints.md
  - save-and-cloud.md
  - ui-and-rendering.md
  - patches.md
---

# Android Cefrium 宿主壳与增量热更新

Android 安装包（`android/`）采用 `com.cefrium:cefrium-sdk`（基线 `0.21.0`，内置 **Chromium 156**）承载整包 `dist/`，彻底摆脱系统自带 WebView 版本碎片化，并保证**完全断网离线可玩**。

## 1. 固定打包工具链与原生启动约束

- **工具链锁定**：JDK **25**（`tools/build-apk.mjs` 优先读取 `~/.local/jdk-25`，低于 25 直接报错退出）、Gradle **9.7.1**、AGP **9.4.0**、compileSdk **37**、targetSdk **34**、build-tools **37.0.0**、minSdk **29**，仅构建 `arm64-v8a`（开启 `useLegacyPackaging` 与 `extractNativeLibs="true"` 解压 Cefrium 原生库，满足 16 KB 页对齐）。签名配置 `android/keystore.properties` 与热更私钥 `~/.config/inoita/update-signing.pem` 保存在仓库外。
- **进程级初始化顺序（`InotiaApplication.java`）**：`Cefrium.setGpuProcessEnabled(true)`、`setLibraryPrefetchEnabled(false)`、`setComponentUpdatesEnabled(false)` 必须在 `attachBaseContext` 内且早于 `Cefrium.setupProcess` 设置（放到 `onCreate` 时 `CefriumInitProvider` 已读完开关）。
- **固定同源身份（`https://inoita.invalid`）**：
  - `AssetContentServer` 在 `CefriumProfile.getDefault()` 上跟随进程注册一次（Activity 重建复用，不注销；`serve()` 多线程并发只读不可变版本快照），直接回答 `https://inoita.invalid`，不开本地端口。
  - **该 Origin 是 IndexedDB / localStorage 的永久存储身份，发布后绝不可更改**（更改等于清空玩家全部本地存档）。
  - 返回 `index.html` 时在 `<head>` 最前面插入 `/__native/bootstrap.js`，在任何业务模块前注入 `__inoitaEndpoints`、`__inoitaBuildInfo` 与兼容桥 `window.InotiaNative`（承载 `report`、`markBootOk`、`buildInfo`、`setFrameRate`）；同时把 `/__cloud` 反向代理至线上 HTTPS 基座（剥离 `Origin` 头并原样透传 `423/429/507` 等业务状态码）。

## 2. 玩家帧率与 LTPO 屏幕整数倍刷新率同步

手机高刷与 LTPO 动态降频屏需要原生与网页协同限帧（`MainActivity.java` + `src/application/native-frame-rate.ts`）：
1. 玩家切换 30 / 60 帧偏好时调用 `window.InotiaNative.setFrameRate(rate)`；
2. 原生壳挑选刷新率为目标帧率**最小整数倍**的显示模式写入 `preferredDisplayModeId`（30 帧选 60/90/120 Hz，60 帧选 60/120 Hz——避免 60 帧跑在 90 Hz 上出现 1 拍与 2 拍交替抖动）；
3. `Surface.setFrameRate` 固定传入玩家选的 `30/60` 与 `FRAME_RATE_COMPATIBILITY_FIXED_SOURCE`（绝不能把 LTPO 瞬时掉到的 10 Hz 回设给 Surface，否则系统会把应用锁死在低帧）；
4. `DisplayManager` 将屏幕**实际**刷新率写回 `window.__inoitaDisplayHz` 并派发 `inoita-display-rate`，网页 `frame-pacing.ts` 据此精确计算限帧阈值。

## 3. ECDSA P-256 增量热更新与 90 秒看门狗回退

每次 `npm run build` 自动在 `dist/update/` 生成并签名热更新指针与逐文件清单（ECDSA P-256，公钥随仓库提交于 `android/update-public-key.txt`）：
- `latest.json(.sig)` / `latest-staging.json(.sig)`：携带 `buildId`（纯文件内容哈希）、`builtAt`、`manifestSha256` 与 `minShell: 2`（对应当前 `SHELL_VERSION = 2`）；
- `<buildId>.json(.sig)`：逐文件哈希清单（上限 16 MB，字节稳定，`immutable` 长缓存）。

**客户端更新与安全回退闭环（`Update*.java`）**：
1. **非阻塞检查**：冷启动先直接进本地当前版本，后台检查更新（网络等异常 30 秒重试最多 3 次，耗尽后弹提示可手动重试；签名、哈希或 `buildId` 校验不一致则每 30 秒静默重查，不弹出失败框；回前台距上次超 6 小时再查）。
2. **验签与硬链接差量**：核对指针与清单签名、`sha256`、`minShell <= SHELL_VERSION` 且 `builtAt` 更新（**不支持降级**）；文件指纹命中 APK 基线直接读 APK，命中当前 `active` 目录建硬链接，仅缺失/变更文件走 3 线程 `.part` + `Range` 断点续传下载；同时防止已删除旧文件从 APK“复活”（不在当前清单内的路径一律返回 404）。
3. **两段式切换**：下载校验完成后记入 `readyBuildId` 并提示「更新已准备好，重启后生效」；点立即重启或下次冷启动 `initialize()` 时切为 `active`。
4. **仅保护启动期崩溃的 90 秒看门狗回退**：
   - 切入新版本重建浏览器时置 `pendingBoot = true`，等待网页标题页资源就绪后调用一次 `notifyBootReady()` → `InotiaNative.markBootOk()`（`src/scenes/menu-scene.ts`）。
   - **仅当 `pendingBoot` 为真且未收到 `markBootOk` 的 90 秒窗口内发生超时或渲染进程崩溃**，才自动回退至 `previous`（无则回 APK 基线）、删除坏版本并记 24 小时冷却；正常游玩途中系统回收渲染进程只重建浏览器，绝不误触发版本回退。

## 4. 发布通道边界与校验命令

- **网页 JS / UI / 内容 JSON / 素材 / Phaser 补丁 / 同格式存档修补**：只需 `npm run deploy` 发网页热更，无需重发约 337 MB 的 APK。
- **Cefrium/Chromium 引擎升级、Java 原生壳、权限或构建清单改动**：必须重新打包并校验 APK，且分发时保留根目录 `THIRD-PARTY-NOTICES.md`（Cefrium LGPL-3.0 合规）：

```bash
npm run update:key                                                       # 首次未打过 APK 而单独 build/deploy 时手动生成热更密钥（npm run apk 会自动生成；私钥务必离线备份）
npm run apk                                                              # 构建 dist/ 并打 arm64 Release APK
npm run verify:apk                                                       # 校验类、原生库、16KB 对齐与资产一致性
npm run verify:update -- --apk apk-out/Inotia-4-2.0.0.apk --url https://catgo.online
```
