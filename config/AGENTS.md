# config

客户端连接服务端的公开环境配置目录（严禁存放密钥、密码或私钥）。

## 文件

- `endpoints.json`：按环境（`web`、`androidDebug`、`androidRelease`）声明单一 `serverBaseUrl`，派生 `/__cloud`、`/update/*` 与 `/__diagnostics/report`。

## 红线与不变量

- **网页同源、宿主前置注入**：`web.serverBaseUrl` 必须保持空串（网页端不读此文件、始终同源）；Android 壳在页面脚本前由 `bootstrap.js` 注入 `__inoitaEndpoints`，热更新包内不写任何 API 域名。
- **HTTPS 强制与调试例外**：生产环境（`https://catgo.online`）必须走 HTTPS；仅 `127.0.0.1`、`localhost` 及 IPv6 回环 `::1` / `[::1]` 允许明文 HTTP 供 `adb reverse tcp:4003 tcp:4003` 本地联调（当前 `android/app/build.gradle` 读取 `androidRelease`，若需调试包切 4003 在 Gradle 按 `buildType` 分流）。

## 关联 Wiki 与验证

- 关联概念页：[端口、服务地址与部署](../docs/deployment-and-endpoints.md)、[Android 宿主与热更新](../docs/android-and-update.md)。
- 验证：`npm test -- tests/endpoints.test.ts`。
