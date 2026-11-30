# tools

构建编译、无损 WebP 图集生成、内容/Wiki 门禁、打包静态服务、云存档后端、热更新清单与 APK 打包脚本（均不进入前端运行时包）。

## 文件

- 构建、校验与巡检：`build.mjs`、`content-build.ts`、`content-manifest.ts`（生产内容哨兵）、`validate-content.mjs`、`validate-spritesheet.ts`、`build-version.ts`、`deploy.ts`、`patch-phaser.mjs`（Phaser PR #7420 与帧缓冲清理补丁）、`lint-wiki.ts`（LLM Wiki 与 `AGENTS.md` 巡检门禁）、`test.ts`、`audit-story-actors.ts`。
- 图集与素材裁剪：`build-{icon,prop,ui,effect,character}-atlas.ts`、`atlas-pack.ts`、`atlas-codegen.ts`（紧凑生成代码）、`atlas-image.ts`（`sharp` 无损 WebP 编码）、`asset-source.ts`、`build-slot-frames.ts`、`build-spear-class.ts`、`skill-icon-rim.ts`、`character-atlas-aliases.ts`、`asset-keep.ts`、`prune-assets.ts`、`asset-report.ts`。
- 服务端与 Android 分发：`serve-built.ts`、`diagnostic-collector.mjs`（含 `.d.mts`）、`diagnostics-report.mjs`、`cloud-save-store.ts`、`cloud-save-service.ts`、`update-key.ts`、`update-manifest.ts`、`verify-update.ts`、`build-apk.mjs`、`verify-apk.mjs`；子目录 `warrior-viewer/` 为动作开发工作台。

## 红线与不变量

- **可擦除语法与生成物纪律**：`.ts` 脚本由 Node 直接剥离类型运行，只写可擦除语法；`dist/`、`src/generated/*`、`tools/character-atlas-aliases.ts` 均由脚本产出，禁止手改；`patch-phaser.mjs` 必须保持幂等锚点检查。
- **源图隔离与保留集裁剪**：图集打包与去重**只读 `asset-source/`**，编码统一走 `atlas-image.ts` 无损 WebP（角色与特效多页图集经 `AtlasImageQueue` 限并发，其余三类直调 `encodeAtlasImage`）；`build.mjs` 按 `asset-keep.ts` 并集裁剪未引用资源至 `asset-archive/`（缺失被引用文件直接令构建失败）。
- **服务降级与重启边界**：云存档初始化失败只能让 `/__cloud` 降级返回 `503`，不得拖垮静态服务（生产 4014 / 本地 4004）；修改 `serve-built.ts`、`cloud-save-*.ts`、`diagnostic-collector.mjs` 或 `build-version.ts` 后须重启常驻静态服务；`.cloud-save*` 与 `.diagnostics/` 严禁进 Git。

## 关联 Wiki 与验证

- 关联概念页：[音频与资产管线](../docs/audio-and-assets.md)、[端口与部署](../docs/deployment-and-endpoints.md)、[Android 与热更新](../docs/android-and-update.md)、[补丁管理](../docs/patches.md)。
- 验证：`npm run lint:wiki`；`npm run validate:content`；`npm run audit:assets`；`npm run test:content-build`；`npm test -- tests/cloud-save-service.test.ts tests/serve-built.test.ts tests/update-manifest.test.ts`。
