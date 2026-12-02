# src/scenes

Phaser 场景生命周期编排层：管理场景启停、转发输入并组装 `domain/`、`rendering/` 与 `ui/` 能力，自身不持有业务判定规则。

## 职责分组与核心入口

- **正式世界与零 Phaser 协作者**：`world-scene.ts` 负责 Phaser 对象与端口接线，协调 `world-{entry,interactions,checkpoint,story-projection,readiness,shortcuts,loot,triggers,outfits,prefetch}.ts`、`world-collaborators.ts` 及 `interaction-index.ts`（32px 交互空间索引；`world-triggers.ts` 与无头 E2E 共用）。
- **战斗与剧情舞台**：`world-combat.ts`（精简协调门面，状态按领域归属 `enemies`/`party`/`defeats`/`actions` 四窄端口与 `snapshot`）、`world-combat-{actions,defeat,diagnostics,enemies,host,party,settlement-wiring,snapshot,types}.ts`、`combat-skill-assets.ts`（技能贴图按签名动态补载）、`story-stage-scene.ts`（隔离剧情摄影棚）。
- **菜单与常驻服务**：`menu-scene.ts`（标题页，挂载 `ui/title-menu-controller.ts` 并在打开完成时发 `notifyBootReady()`）、`story-class-scene.ts`、`formal-ui-scene.ts`（对白/菜单宿主与唯一 `keydown` 桥接）、`audio-scene.ts`（跨场景常驻音频）、`texture-loader-scene.ts`（先于业务场景启动的共享贴图下载器）。

## 红线与不变量

- **构造纯洁与成对清理**：构造函数只保存依赖引用（此时 Phaser 尚未注入 `events`/`scale`/`add`）；所有监听、计时器、tween 和 `inputRouter` 作用域在 `create()` 注册，并在 `shutdown()` 成对注销。
- **场景键与状态解耦**：场景标识一律取 `SCENE_KEYS`（禁裸字符串）；跨场景通信走 `application/ports.ts`，禁止挂模块级可变全局变量。
- **世界就绪与离图冲刷**：跨场景抓快照先验 `WorldScene.worldReady()`；敌人阵亡以死亡单为唯一结算入口（禁每帧扫 0 血）；正常离图先调 `prepareToLeaveWorld()` 冲刷已确认击杀，回滚/替换会话前调 `discardPendingDefeats()` 与 `discardWorldWork()`。
- **动态技能资源就绪**：地图内学新技能必须等 `CombatSkillAssetManager.scheduleRefresh()` 完整资源就绪后才允许起手。
- **区域边界与交互守卫**：`source: 'near'` 近身事件仅由按键/点击 `interact()` 主动触发；`activeStoryRegions` 严禁非受控队友与召唤物踏入；同图投影或恢复落位后必须调 `syncControlledCharacter` 对齐扫掠起点与出口参考点。
- **提示通道与压测隔离**：场景内所有非阻塞轻提示一律走 `GameUI.showInstant`（严禁 `toast`）；`app.pressureMode` 挑战压测期间严禁写入任何存档或检查点。

## 关联 Wiki 与验证

- 关联概念页：[系统架构](../../docs/architecture.md)、[剧情与任务](../../docs/story-and-quests.md)、[战斗与 AI](../../docs/combat-and-ai.md)、[界面与渲染](../../docs/ui-and-rendering.md)、[音频与资产](../../docs/audio-and-assets.md)。
- 验证：`npm run typecheck`；`npm test -- tests/scene-assets.test.ts tests/combat-defeat-ticket.test.ts`。
