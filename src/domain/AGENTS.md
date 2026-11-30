# src/domain

纯 TypeScript 游戏规则核心层：持有会话事实、剧情与任务调度、战斗与 AI、背包与掉落、通行寻路及存档格式契约。

## 文件

- 零导入叶子、底层类型与共享端口：`content.ts`（世界/地图/条件/任务，零导入）、`battle-semantics.ts` / `chaos-equipment.ts` / `combat-operation.ts` / `navigation.ts` / `shortcut-bar.ts`（零导入叶子）；底层共享类型 `item-stats.ts`、`battle-buff-types.ts`；上层端口 `party-port.ts`。
- 会话与五协作者：`session.ts`（对外入口、`batchNotifications`、`atomic` 与两阶段 `applyStoryCommands`），配合 `session-enemies.ts`、`session-quests.ts`、`session-state-validation.ts`、`session-story-commands.ts`、`session-settlement.ts`、`session-checkpoint.ts`。
- 剧情与舞台：`campaign.ts`、`story-*.ts`（`story-director.ts`、`story-runtime.ts`、`story-world.ts`、`story-graph.ts` 32 层上限、`story-scene.ts`、`story-commit.ts`、`story-condition.ts`、`story-entry.ts`、`story-interface.ts`、`story-performance.ts`、`story-preparation.ts`、`story-script.ts`、`story-class.ts`、`story-trigger-*.ts`）、`actor-ref.ts`、`actor-authority.ts`、`actor-census.ts`、`scene-plan.ts`、`scene-snapshot.ts`、`scene-delta.ts`、`scene-visit.ts`、`playback-checkpoint.ts`、`dev-mode.ts`。
- 战斗与成长：`battle.ts`、`combat*.ts`、`basic-attack*.ts`、`skill-*.ts`、`action-*.ts`、`attack-*.ts`、`buff-*.ts`、`target-charge.ts`、`rear-teleport.ts`、`story-skills.ts`、`companion-progression.ts`、`character-stats.ts`、`attribute-allocation.ts`、`passive-skills.ts`、`physical-hit.ts`、`dual-wield.ts`、`frenzy-animation.ts`、`heal-target.ts`、`mana-drain.ts`、`molten-armor.ts`、`disturbance.ts`、`pressure-enemies.ts`。
- 队伍、敌人与寻路：`party*.ts`、`enemy-*.ts`、`world-enemies.ts`、`quest-enemies.ts`、`friendly-summon-ai.ts`、`summon-*.ts`、`navigation.ts`、`navigation-world.ts`、`pathfinding.ts`、`flow-field.ts`、`path-budget.ts`、`walk-route.ts`、`map-placement.ts`、`minimap.ts`、`rect-distance.ts`、`interaction.ts`、`stable-seed.ts`、`weather.ts`。
- 物品、经济与存档：`items.ts`、`inventory.ts`、`bag.ts`、`drops.ts`、`loot-pity.ts`、`ground-loot.ts`、`equipment-*.ts`、`chaos-equipment.ts`、`shop.ts`、`crafting.ts`、`enhancement.ts`、`recovery-items.ts`、`mana-gems.ts`、`lamp-merchant.ts`、`springs.ts`、`chests.ts`、`inns.ts`、`legendary-weapon.ts`、`economy.ts`、`money.ts`、`save-game.ts`、`cloud-save.ts`、`state-application.ts`、`control-skin.ts`、`key-bindings.ts`、`quest-*.ts`、`menu-panels.ts`、`text-markup.ts`、`description-text.ts`、`status-color.ts`、`status-hud.ts`、`wardrobe.ts`、`changelog.ts`。

## 红线与不变量

- **绝对纯净与零环路（0 SCC）**：严禁引入 `phaser`、DOM/浏览器全局对象或任何上层目录（`application`、`scenes`、`rendering`、`ui`、`debug`）；目录内部（含动态 `import('...')`）禁止出现任何循环依赖，被 `session.ts`、`battle.ts`、`bag.ts`、`character-stats.ts`、`party-ai.ts`、`scene-snapshot.ts` 依赖的模块严禁反向引入它们（须提炼最小 `*Port` 或沉入叶子契约）。
- **事务分级**：仅合并 UI 通知用 `Session.batchNotifications`（失败不回滚）；多步原子修改走 `Session.atomic(op, touched)` 显式声明触碰的子系统（若任务刷新释放交付人需包含 `storyWorld`；`Session.applyStoryCommands` 因需两阶段 `deferFinalize: true` `StoryCommitReceipt` 改走同源 `captureStoryCommandBaseline` + `batchNotifications`），禁止为局部操作深拷贝整份 `Session`。
- **单调修订号缓存契约**：新增状态写入入口时必须同步递增对应只读修订号；严格区分 `QuestBook.version`（任务状态/进度变化，供界面与交互复用）与 `QuestBook.stateVersion`（含事件序号推进的一切写入，供存档/检查点复用），以及 `enemyRevision`（血蓝变化）与 `enemySpawnRevision`（死亡期限与生成资格变化）。
- **状态不可变与确定性**：`StoryRuntime` 快照写入只替换引用不原地改写（开发/测试态 `freezeSnapshot` 冻结）；随机源与时钟通过参数注入以保证纯 Node 测试可确定性重放；领域层只返回结果数据，不发任何界面提示（已彻底移除 `QuestGoal.feedbackText` 与 `toast`）。
- **核心业务铁律**：金额一律按铜币整数存储并经 `money.ts` 展示；`SAVE_FORMAT = 1` 正式版不兼容旧档、不在全灭时存档、散装格严禁混入 `storyEquipment`；演员唯一身份认 `ActorRef` 与 `authority`，禁止把 `characterId` 当唯一实例键。

## 关联 Wiki 与验证

- 关联概念页：[系统架构](../../docs/architecture.md)、[剧情与任务](../../docs/story-and-quests.md)、[战斗与 AI](../../docs/combat-and-ai.md)、[物品与经济](../../docs/items-and-economy.md)、[本地与云存档](../../docs/save-and-cloud.md)。
- 验证：`npm test -- tests/domain-dag-and-session-collaborators.test.ts tests/session.test.ts tests/save-game.test.ts`。
