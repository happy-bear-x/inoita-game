# src/rendering

Phaser 4 世界表现层：将 `domain/` 状态只读绘制为地图图层、纸娃娃角色、战斗特效、头顶状态与镜头过渡，并管理纹理与合成外观生命周期。

## 文件

- 角色与物理移动：`characters.ts`、`arcade-movement.ts`、`movement-world.ts`、`movement-interpolation.ts`、`character-visibility.ts`、`control-skin.ts`、`depths.ts`。
- 地图、图集与加载：`map-layers.ts`、`map-assets.ts`、`map-weather.ts`、`weather-textures.ts`、`prop-atlas.ts`、`character-atlas.ts`、`scene-assets.ts`、`story-map-view.ts`、`appearance-ownership.ts`、`texture-lifecycle.ts`。
- 衣柜合成与恢复：`wardrobe.ts`、`outfit-pool.ts`、`wardrobe-cache.ts`、`composition-budget.ts`、`webgl-recovery.ts`。
- 战斗与剧情视觉：`combat-presenter.ts`、`combat-effects.ts`、`combat-feedback.ts`、`combat-outcomes.ts`、`combat-assets.ts`、`combat-asset-descriptors.ts`、`resident-combat-assets.ts`、`combat-status-visuals.ts`、`combat-visual-coverage.ts`、`buff-loop-renderer.ts`、`state-markers.ts`、`status-color.ts`、`status-hud.ts`、`overhead-status.ts`、`target-focus*.ts`、`effects.ts`、`effect-animations.ts`、`effect-colors.ts`、`blend-modes.ts`、`story-presenter.ts`、`ground-loot.ts`、`pickup-messages.ts`、`quest-marker.ts`。

## 红线与不变量

- **只读投影边界**：本目录严禁修改业务规则或写存档，不反向引入 `scenes/`（`story-presenter.ts` 导出结构化 `*Host` 接口）；仅 `pickup-messages.ts` 允许依赖 `ui/item-name-color.ts` 与 `ui/dom/dom-ui.ts`，不扩大例外。
- **唯一加载入口与安全回收**：全部 Phaser 贴图下载必须走 `loadSceneAssets`（单纹理键单写入者队列 + 微任务推进），禁止直接调 `scene.load`；最后一个租约归零时必须清掉全局 `AnimationManager` 中引用该页帧的动画，并统一走 `releaseTextureWhenUnused` 确认无可见对象引用后再删贴图。
- **衣柜所有权与 WebGL 自愈**：合成外观按会话经 `OutfitPool` 共享（上限 8 套 / 64 MiB 预算，单帧约 4ms 分片提交），角色容器经 `appearance-ownership.ts` 独立借用归还（预览只合 `idle-south`，招募后才预拼整套）；舞台快照按引用共享外观（开发/测试态冻结禁原地改写）；WebGL 丢失后在 `restorewebgl` 原地重画在用合成外观。
- **高频绘制零垃圾与整盒防卡墙**：命中特效走 `EffectPool`、伤害数字复用容器并跳过镜头外扩 520px 外的目标；弹道方向未变不重建图层、纵坐标未变不写 `depth`；位置插值只登记会动角色，头顶任务图标独立画在 `10001` 深度层；强制位移落点必须整个碰撞盒站得住（避开静态 `content` 机关与角色），禁止脚点可站但身体压墙的兜底。

## 关联 Wiki 与验证

- 关联概念页：[界面与渲染生命周期](../../docs/ui-and-rendering.md)、[音频与资产管线](../../docs/audio-and-assets.md)、[剧情与舞台](../../docs/story-and-quests.md)。
- 验证：`npm run typecheck`；`npm test -- tests/wardrobe.test.ts tests/texture-lifecycle.test.ts tests/buff-loop-renderer.test.ts tests/story-stage-isolation.test.ts`。
