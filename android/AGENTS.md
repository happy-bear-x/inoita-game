# android

自带 Chromium 156 的 Cefrium Android 原生宿主壳：打包 `dist/` 离线运行，提供进程内同源内容服务、刷新率同步与签名差量热更新。

## 文件

- Gradle 配置：`build.gradle`（AGP 9.4.0 + Cefrium 0.21.0）、`settings.gradle`、`gradle.properties`、`gradlew*`（Gradle 9.7.1）、`app/build.gradle`（读取 `../dist` 与 `config/endpoints.json`，仅打 `arm64-v8a`）、`app/src/main/AndroidManifest.xml`、`app/src/main/res/xml/network_security_config.xml`、`update-public-key.txt`（热更验签公钥）。
- Java 宿主与热更新（`app/src/main/java/io/github/sunflower9264/inoita/`）：`InotiaApplication.java`（进程级 Chromium 开关与初始化）、`MainActivity.java`（edge-to-edge 浏览器与整数倍显示刷新率切换）、`AssetContentServer.java` + `AssetPaths.java`（`https://inoita.invalid` 内容服务、`bootstrap.js` 注入与 `/__cloud` 反向代理）、`Diagnostics.java` + `CrashLog.java`、`Update{Manager,Manifest,Http,Installer,State}.java`。

## 红线与不变量

- **固定工具链与解压约束**：锁定 JDK 25、Gradle 9.7.1、AGP 9.4.0、compileSdk 37、targetSdk 34、build-tools 37.0.0、minSdk 29；必须保留 `useLegacyPackaging` 与 `extractNativeLibs="true"`，keystore 与热更私钥存放在仓库外；分发 APK 须保留根目录 `THIRD-PARTY-NOTICES.md`。
- **永久固定 Origin 与首部注入**：`AssetContentServer.ORIGIN = "https://inoita.invalid"` 是本地存储身份，**发布后严禁修改**；服务在 `CefriumProfile.getDefault()` 跟随进程注册一次且 `serve()` 必须线程安全；`/__native/bootstrap.js` 固定插在 `<head>` 最前；`/__cloud` 代理**禁止转发 `Origin` 头**并原样保留 `423/429/507` 状态码。
- **Cefrium 启动与 LTPO 帧率铁律**：`setGpuProcessEnabled` 等开关必须在 `attachBaseContext` 内且早于 `Cefrium.setupProcess`；屏幕选目标帧率整数倍刷新率，但 `Surface.setFrameRate` 只传玩家请求的 `30/60`（`FIXED_SOURCE`），禁止把屏幕瞬时低刷新率回设给 Surface。
- **热更与看门狗回退边界**：热更只换网页层（引擎或 Java 壳改动必发新 APK，且不支持版本降级）；只有 `pendingBoot` 为真且未收到 `markBootOk()` 的 90 秒启动窗口内崩溃才回退版本，正常游玩中渲染进程终止只重建浏览器。

## 关联 Wiki 与验证

- 关联概念页：[Android 宿主壳与增量热更新](../docs/android-and-update.md)、[端口、服务地址与部署](../docs/deployment-and-endpoints.md)。
- 验证：`npm test -- tests/endpoints.test.ts tests/update-manifest.test.ts`；改动原生壳后运行 `npm run apk` 与 `npm run verify:apk`。
