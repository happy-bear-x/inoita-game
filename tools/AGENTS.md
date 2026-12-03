# tools

构建编译、无损 WebP 图集生成、内容/Wiki 门禁、打包静态服务、云存档后端、热更新清单与 APK 打包脚本（均不进入前端运行时包）。

## 职责分组与核心入口

- **构建、校验与巡检**：`build.ts`、`content-build.ts`、`content-manifest.ts`（生产哨兵）、`validate-content.ts`、`build-version.ts`、`deploy.ts`、`patch-phaser.ts`（Phaser P-001 补丁）、`lint-wiki.ts`（Wiki 与 `AGENTS.md` 巡检）、`lint-code.ts`（AST 代码门禁）、`test.ts`、`audit-story-actors.ts`。
- **图集与素材裁剪**：`build-*-atlas.ts`（五类无损 WebP 图集）、`atlas-{pack,codegen,image}.ts`、`asset-source.ts`、`asset-keep.ts`、`prune-assets.ts`、`asset-report.ts`、`build-spear-class.ts`、`character-atlas-aliases.ts`。
- **服务端与 Android 分发**：`serve-built.ts`、`cloud-save-{store,service,migrate}.ts`、`diagnostic-collector.mjs`、`diagnostics-report.ts`、`update-{key,manifest}.ts`、`verify-update.ts`、`build-apk.ts`、`verify-apk.ts`；子目录 `warrior-viewer/` 为动作工作台。

## 红线与不变量

- **可擦除语法与生成物纪律**：`.ts` 脚本由 Node 直接剥离类型运行，只写可擦除语法并通过 `npm run typecheck:tools` 与 `npm run lint:code` 校验；`dist/`、`src/generated/`、`tools/character-atlas-aliases.ts` 均由脚本产出，禁止手改；`patch-phaser.ts` 必须保持幂等锚点检查。
- **源图隔离与无损编码**：图集打包与去重只读 `asset-source/`，编码统一走 `atlas-image.ts` 无损 WebP（角色与特效多页图集经 `AtlasImageQueue` 限并发，其余三类直调 `encodeAtlasImage`）。
- **保留集裁剪**：`build.ts` 按 `asset-keep.ts` 并集将未引用资源移入 `asset-archive/`，缺失被引用文件必须直接令构建失败。
- **服务降级与重启边界**：云存档初始化失败只能让 `/__cloud` 降级返回 `503`，不得拖垮静态服务（4014 / 4004）；改 `serve-built.ts`、`cloud-save-*.ts`、`diagnostic-collector.mjs` 或 `build-version.ts` 后须重启常驻服务；`.cloud-save*` 与 `.diagnostics/` 严禁进 Git。

## 关联 Wiki 与验证

- 关联概念页：[音频与资产管线](../docs/audio-and-assets.md)、[端口与部署](../docs/deployment-and-endpoints.md)、[Android 与热更新](../docs/android-and-update.md)、[补丁管理](../docs/patches.md)。
- 验证：`npm run lint:wiki`；`npm run validate:content`；`npm run audit:assets`；`npm run test:content-build`；`npm test -- tests/cloud-save-service.test.ts tests/cloud-save-migrate.test.ts tests/serve-built.test.ts tests/update-manifest.test.ts`。
