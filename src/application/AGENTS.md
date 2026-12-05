# src/application

能力端口与平台适配层：将 `domain/` 的纯规则连接到 Phaser 音频/帧时钟、浏览器生命周期、IndexedDB 存储与服务端接口。

## 职责分组与核心入口

- **端口、路由与进图计划**：`ports.ts`（跨层能力接口）、`scene-keys.ts`、`ui-events.ts`、`ui-common-assets.ts`、`input-router.ts`（5 级全局键盘作用域）、`entry-plan.ts`、`entry-loading.ts`、`menu-images.ts`。
- **启动与内容校验**：`content-bootstrap.ts`、`content-loader.ts`（含生产哨兵核验）、`content-validation.ts`（门面汇总 `validation-primitives.ts`、`battle-*-validation.ts`、`item-catalog-validation.ts`、`ui-skin-validation.ts`、`world-campaign-validation.ts`）、`content-relations.ts`、`story-*-validation.ts`、`content-hash.ts`、`story-asset-preparation.ts`、`asset-version.ts`。
- **存档、云同步与服务地址**：`device-storage.ts`（本机存储安全读写）、`save-storage.ts`（`IndexedDbSaveStorage` 内存镜像与旧档搬迁）、`saved-game*.ts`、`auto-save.ts`、`session-auto-save.ts`、`world-snapshot.ts`、`cloud-save*.ts`、`endpoints.ts`、`live-update.ts`。
- **浏览器、音频、设置与诊断**：`game-audio.ts`、`game-timing.ts`、`frame-pacing.ts`、`native-frame-rate.ts`、`browser-lifecycle.ts`、`display-settings.ts`、`control-*.ts`、`key-bindings.ts`、`page-interaction-guard.ts`、`game-diagnostics.ts`、`runtime-diagnostics.ts`（注入 `domainDiagnostics`）、`status-report.ts`（共享状态摘要与诊断上报）。

## 红线与不变量

- **Phaser 隔离与端口先行**：仅 `game-audio.ts` 与 `game-timing.ts` 允许引入 `phaser`；目录内严禁运行时引入 `debug/`；新增跨层能力先在 `ports.ts` 定义接口并由 `src/app.ts` 注入；本机 WebStorage 读写统一经 `device-storage.ts`（仅 `save-storage.ts` 保留旧档迁移例外）。
- **单一校验与生产哨兵**：新增内容字段先在 `content-validation.ts` 定口径；生产环境凭 `content-manifest.json` 核验版本与顶层键（不匹配直接提示刷新，不静默降级、不重算整包哈希），开发/测试/`?gm` 走完整三层校验。
- **服务地址与旁路隔离**：云存档和诊断地址只能取自 `endpoints.ts`（禁硬编码域名）；云存档构造不联网、错误全部结果化，热更新无原生桥时静默跳过，均不得抛错阻断菜单或主循环。
- **自动存档与键盘保护**：自动存档只走 `writeAsync`，写盘前截当前画面；切后台或竖屏不写自动存档，挂起时暂停自动存档器并取消待写请求，回前台重新开始 5 分钟计时；手动存档的待提交记录仍在挂起前冲刷；键盘只桥接一次进 `input-router.ts`（`text-input > modal > menu > dialogue > world`），`page-interaction-guard.ts` 拦截缩放/长按时必须放行原生输入框。
- **帧回调零分配与音频防重入**：每帧诊断仅允许 `FrameStats.frame` 做整数统计，禁止建对象或读场景状态；Phaser 声音实例只在自然播完路径 `destroy()`，严禁在 `stop` 回调内重入销毁。

## 关联 Wiki 与验证

- 关联概念页：[系统架构](../../docs/architecture.md)、[本地与云存档](../../docs/save-and-cloud.md)、[音频与资产管线](../../docs/audio-and-assets.md)、[部署与服务地址](../../docs/deployment-and-endpoints.md)、[调试与诊断](../../docs/debugging-and-diagnostics.md)。
- 验证：`npm test -- tests/saved-game.test.ts tests/composition-services.test.ts tests/cloud-save-sync.test.ts tests/endpoints.test.ts tests/content-loader.test.ts`。
