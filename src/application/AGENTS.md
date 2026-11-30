# src/application

能力端口与平台适配层：将 `domain/` 的纯规则连接到 Phaser 音频/帧时钟、浏览器生命周期、IndexedDB 存储与服务端接口。

## 文件

- 端口与路由：`ports.ts`（跨层能力接口）、`scene-keys.ts`、`ui-events.ts`、`input-router.ts`（5 级全局键盘作用域）、`entry-loading.ts`、`entry-plan.ts`（进图与公共预载计划）、`menu-images.ts`。
- 启动与内容校验：`content-bootstrap.ts`、`content-loader.ts`（含生产哨兵核验）、`content-validation.ts`、`content-relations.ts`、`story-reference-validation.ts`、`story-performance-validation.ts`、`content-hash.ts`、`content-trust.ts`、`story-asset-preparation.ts`、`assets.ts`、`asset-version.ts`。
- 存档、云端与地址：`save-storage.ts`（`IndexedDbSaveStorage` 内存镜像与旧档搬迁）、`saved-game.ts`、`saved-game-loader.ts`、`auto-save.ts`、`session-auto-save.ts`、`world-snapshot.ts`、`quest-item-grants.ts`、`cloud-save.ts`、`cloud-save-sync.ts`、`endpoints.ts`、`live-update.ts`。
- 浏览器、音频与诊断：`game-audio.ts`、`game-timing.ts`、`frame-pacing.ts`、`native-frame-rate.ts`、`browser-lifecycle.ts`、`display-settings.ts`、`control-settings.ts`、`control-state.ts`、`key-bindings.ts`、`fullscreen.ts`、`page-interaction-guard.ts`、`browser-compat.ts`、`game-diagnostics.ts`、`runtime-diagnostics.ts`、`gm-session-bridge.ts`。

## 红线与不变量

- **Phaser 隔离与端口先行**：本目录仅 `game-audio.ts` 与 `game-timing.ts` 允许 import `phaser`；新增跨层能力先在 `ports.ts` 定义接口，由 `src/app.ts` 注入。
- **单一校验与生产哨兵**：新增内容字段先在 `content-validation.ts` 定校验口径；生产环境通过 `content-manifest.json` 核对版本与必需顶层键（不匹配直接报错提示刷新，不静默降级、不重算整份内容哈希），开发/测试/`?gm` 走完整三层校验。
- **服务地址与旁路隔离**：云存档和诊断地址只能从 `endpoints.ts` 解析，禁止在业务代码中写域名；云存档客户端构造不联网、错误全部结果化返回，热更新在无原生桥时静默跳过，二者均不得抛错阻断菜单或主循环。
- **存档与键盘边界**：自动存档常规走 `writeAsync` 等截图，切后台 `flushForBackground` 跳过去抖同步落盘并用序号防旧截图倒灌；键盘只桥接一次进 `input-router.ts`（`text-input > modal > menu > dialogue > world`），`page-interaction-guard.ts` 拦整页缩放与长按时必须放行原生输入框的选择与粘贴。
- **帧回调零分配与音频防重入**：每帧诊断仅允许 `FrameStats.frame` 做整数加减，禁止在帧回调新建对象或读场景状态；Phaser 声音实例只从自然播完路径发起 `destroy()`，`stop` 回调内严禁再次调用 `destroy()`。

## 关联 Wiki 与验证

- 关联概念页：[系统架构](../../docs/architecture.md)、[本地与云存档](../../docs/save-and-cloud.md)、[音频与资产管线](../../docs/audio-and-assets.md)、[部署与服务地址](../../docs/deployment-and-endpoints.md)、[调试与诊断](../../docs/debugging-and-diagnostics.md)。
- 验证：`npm test -- tests/saved-game.test.ts tests/composition-services.test.ts tests/cloud-save-sync.test.ts tests/endpoints.test.ts tests/content-loader.test.ts`。
