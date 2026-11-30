# src/scenes

Phaser 场景生命周期编排层：管理场景启停、转发输入并组装 `domain/`、`rendering/` 与 `ui/` 能力，自身不持有业务判定规则。

## 文件

- 正式世界与 7 个零 Phaser 协作者：`world-scene.ts` 负责 Phaser 对象与端口接线，协调 `world-readiness.ts`（跨代就绪与加载遮罩）、`world-shortcuts.ts`（快捷栏缓存与恢复道具分发）、`world-loot.ts`（避门落点与拾取同步）、`world-triggers.ts`（区域/近身/出口触发与遭遇结算，无头 E2E 共用）、`world-outfits.ts`（衣柜并发令牌与预览 LRU）、`world-prefetch.ts`（进图与邻图预载）及 `interaction-index.ts`（32px 交互空间索引）。
- 战斗与舞台：`world-combat.ts`、`world-combat-host.ts`、`combat-skill-assets.ts`（技能贴图按签名动态补载）、`story-stage-scene.ts`（隔离剧情摄影棚）。
- 菜单与常驻服务：`menu-scene.ts`（标题页生命周期，挂载 `ui/title-menu-controller.ts`，由后者打开完成时发 `notifyBootReady()` 热更确认）、`story-class-scene.ts`、`formal-ui-scene.ts`（对白/菜单宿主与唯一 `keydown` 桥接）、`audio-scene.ts`（跨场景常驻音频）、`texture-loader-scene.ts`（先于业务场景启动的共享贴图下载器）。

## 红线与不变量

- **构造纯洁与成对清理**：场景构造函数只保存依赖引用（此时 Phaser 尚未注入 `events`/`scale`/`add`）；所有监听、计时器、tween 和 `inputRouter` 作用域都在 `create()` 注册，并在 `shutdown()` 成对注销。
- **场景键与状态解耦**：场景标识一律取 `SCENE_KEYS`（禁裸字符串）；跨场景通信走 `application/ports.ts`，禁止挂模块级可变全局变量。
- **正式世界就绪、离图与死亡单铁律**：跨场景抓快照先验 `WorldScene.worldReady()`；敌人阵亡以死亡单为唯一结算入口（禁止每帧扫 0 血），正常离图先调 `prepareToLeaveWorld()` 冲刷已确认击杀，回滚/替换会话前调 `discardPendingDefeats()` 与 `discardWorldWork()` 防止旧场景销毁污染新局；地图内学新技能必须等 `CombatSkillAssetManager.scheduleRefresh()` 完整资源就绪后才允许起手。
- **区域边界与交互守卫**：`source: 'near'` 近身事件仅由按键/点击 `interact()` 主动触发；`activeStoryRegions` 严禁非受控队友与召唤物踏入待触发剧情区；同图投影或恢复落位后必须调 `syncControlledCharacter` 对齐扫掠起点与出口参考点。
- **统一非阻塞提示与压测隔离**：场景内所有非阻塞轻提示（任务进度/完成、泉水、旅店、拔剑、校验反馈等）一律走 `GameUI.showInstant`，严禁使用 `toast`；`app.pressureMode` 挑战压测期间严禁写入任何存档或检查点。

## 关联 Wiki 与验证

- 关联概念页：[系统架构](../../docs/architecture.md)、[剧情与任务](../../docs/story-and-quests.md)、[战斗与 AI](../../docs/combat-and-ai.md)、[界面与渲染](../../docs/ui-and-rendering.md)、[音频与资产](../../docs/audio-and-assets.md)。
- 验证：`npm run typecheck`；`npm test -- tests/scene-assets.test.ts tests/combat-defeat-ticket.test.ts`。
