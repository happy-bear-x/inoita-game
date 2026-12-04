# src/rendering

Phaser 4 世界表现层：将 `domain/` 状态只读绘制为地图图层、环境天气、纸娃娃角色、战斗特效、头顶状态与镜头过渡，并管理纹理与合成外观生命周期。

## 职责分组与核心入口

- **角色与物理移动**：`characters.ts`、`arcade-movement.ts`、`movement-world.ts`、`movement-interpolation.ts`、`character-visibility.ts`、`depths.ts`。
- **地图、天气与贴图加载**：`map-layers.ts`、`map-assets.ts`、`map-weather.ts`、`weather-textures.ts`、`story-map-view.ts`、`scene-assets.ts`、`texture-lifecycle.ts`、`appearance-ownership.ts`、`phaser-internals.ts`（Phaser 4 内部字段与失效帧检查适配器）、`*-atlas.ts`。
- **衣柜合成与 WebGL 恢复**：`wardrobe.ts`、`outfit-pool.ts`、`wardrobe-cache.ts`、`composition-budget.ts`、`webgl-recovery.ts`。
- **战斗与剧情视觉**：`combat-*.ts`（`combat-presenter.ts`、`combat-effects.ts`、`resident-combat-assets.ts` 等）、`effects*.ts`、`blend-modes.ts`、`buff-loop-renderer.ts`、`target-focus*.ts`、`overhead-status.ts`、`story-presenter.ts`、`story-presenter-{actions,types}.ts`、`ground-loot.ts`、`pickup-messages.ts`、`quest-marker.ts`。

## 红线与不变量

- **只读投影边界**：不得修改业务规则或写存档，不得反向引入 `scenes/`（`story-presenter.ts` 导出 `*Host` 接口）；仅 `pickup-messages.ts` 允许依赖 `ui/item-name-color.ts` 与 `ui/dom/dom-ui.ts`。跨层方向由 `tests/domain-dag-and-session-collaborators.test.ts` 强制。
- **唯一贴图加载与零租约安全回收**：全部 Phaser 贴图下载走 `loadSceneAssets`（单键单写入者 + 微任务推进），直接调 `scene.load` 由 `tools/lint-code.ts` 拦截；最后租约归零时先清全局 `AnimationManager` 中引用该页的动画，再经 `releaseTextureWhenUnused` 确认无可见对象引用后删贴图。
- **衣柜所有权与 WebGL 自愈**：合成外观经 `OutfitPool` 按会话共享（8 套 / 64 MiB 预算，单帧 ~4ms 分片提交），容器经 `appearance-ownership.ts` 借用归还（预览只合 `idle-south`）；舞台快照共享外观且开发/测试态冻结禁改写；WebGL 恢复时在 `restorewebgl` 原地重画在用合成外观。
- **高频绘制零垃圾与分层深度**：命中特效走 `EffectPool`、伤害数字复用容器并跳过镜头外扩 520px 目标；弹道方向未变不重建图层、纵深未变不写 `depth`；位置插值只登记会动角色；地图天气画在 `10000.5` 并用 `setCrop` 裁切至地图边界，头顶任务图标独立画在 `10001`。
- **整盒防卡墙**：强制位移落点必须整个碰撞盒站得住（避开静态机关与角色），禁止脚点可站但身体压墙的兜底。

## 关联 Wiki 与验证

- 关联概念页：[界面与渲染生命周期](../../docs/ui-and-rendering.md)、[音频与资产管线](../../docs/audio-and-assets.md)、[剧情与舞台](../../docs/story-and-quests.md)、[补丁与引擎坑](../../docs/patches.md)。
- 验证：`npm run typecheck`；`npm test -- tests/wardrobe.test.ts tests/texture-lifecycle.test.ts tests/buff-loop-renderer.test.ts tests/map-layers.test.ts tests/weather.test.ts`。
