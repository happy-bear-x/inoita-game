# src/domain

纯 TypeScript 游戏规则核心层：持有会话事实、剧情与任务调度、战斗与 AI、背包与掉落、通行寻路及存档格式契约。

## 职责分组与核心入口

- **零导入叶子与端口**：`content.ts`（世界/地图/条件/任务）、`battle-semantics.ts`、`navigation.ts`、`chaos-equipment.ts`、`combat-operation.ts`、`shortcut-bar.ts`、`effect-colors.ts`；共享底层类型 `item-stats.ts`、`battle-buff-types.ts`、`combat-settlement-types.ts`；上层端口 `party-port.ts`、`domain-diagnostics.ts`。
- **会话与事务协作者**：`session.ts`（唯一权威入口、`batchNotifications`、`atomic` 与两阶段 `applyStoryCommands`），内部协作者 `session-{enemies,quests,state-validation,state-snapshot,story-commands,settlement,transactions}.ts` 及检查点 `session-checkpoint.ts`。
- **剧情、任务与舞台**：`campaign.ts`、`quest-*.ts`、`story-*.ts`（`story-director.ts`、`story-event-watcher.ts`、`story-presentation-driver.ts`、`story-npc-interactions.ts`、`story-runtime.ts`、`story-world.ts`、`story-graph.ts` 32 层上限等）、`actor-ref.ts`、`scene-{plan,snapshot,delta,visit}.ts`、`playback-checkpoint.ts`。
- **战斗、技能与成长**：`battle.ts`、`combat*.ts`（含 `combat-hit-settlement.ts`、`combat-skill-settlement.ts` 等）、`basic-attack*.ts`、`skill-*.ts`、`action-*.ts`、`attack-*.ts`、`buff-*.ts`、`character-stats.ts`、`physical-hit.ts`、`pressure-enemies.ts`。
- **队伍、敌人、寻路与天气**：`party*.ts`、`enemy-*.ts`、`world-enemies.ts`、`friendly-summon-ai.ts`、`summon-*.ts`、`navigation-world.ts`、`pathfinding.ts`、`flow-field.ts`、`path-budget.ts`、`interaction.ts`、`weather.ts`。
- **物品、经济、存档与界面规则**：`items.ts`、`bag.ts`、`inventory.ts`、`drops.ts`、`loot-pity.ts`、`ground-loot.ts`、`equipment-*.ts`、`shop.ts`、`crafting.ts`、`enhancement.ts`、`money.ts`、`save-game.ts`、`cloud-save.ts`、`wardrobe.ts`、`menu-panels.ts`、`changelog.ts`。

## 红线与不变量

- **绝对纯净**：严禁引入 `phaser`、DOM/浏览器全局对象（如 `globalThis` / `console`，诊断一律走 `domain-diagnostics.ts`）或任何上层目录（`application`、`scenes`、`rendering`、`ui`、`debug`）。
- **零循环依赖（0 SCC）**：目录内（含动态 `import('...')`）禁止环路；被 `session.ts`、`battle.ts`、`bag.ts`、`character-stats.ts`、`party-ai.ts`、`scene-snapshot.ts` 依赖的模块严禁反向引用它们，须提炼 `*Port` 或下沉叶子契约。
- **事务分级**：仅合并 UI 通知走 `Session.batchNotifications`（失败不回滚）；多步原子修改走 `Session.atomic(op, touched)` 显式声明子系统（释放交付人时含 `storyWorld`）；两阶段剧情提交走 `captureStoryCommandBaseline` + `batchNotifications`，禁止深拷贝整份 `Session`。
- **敌人名册坐标所有权**：`PlacedEnemy.spawn` 只表示落位点，AI 移动不回写；快照捕获在边界用 `positionOf` 读取实时坐标，存档 `x/y` 恢复时再成为落位点。
- **单调修订号缓存契约**：新增写入入口必须同步递增只读修订号；严格区分 `QuestBook.version`（UI/交互复用）与 `QuestBook.stateVersion`（存档/检查点复用），以及 `enemyRevision` 与 `enemySpawnRevision`。
- **不可变与确定性**：`StoryRuntime` 快照只替换引用不原地改写（开发/测试态冻结）；时钟与随机源经参数注入；领域层只返回结果数据，不发任何界面提示（已彻底移除 `QuestGoal.feedbackText` 与 `toast`）。
- **核心业务铁律**：金额按铜币整数存储并经 `money.ts` 展示；`SAVE_FORMAT = 1（开发期）` 不兼容旧档、全灭禁存档、散装格严禁混入 `storyEquipment`；演员身份认 `ActorRef` 与 `authority`，不把 `characterId` 当唯一实例键。

## 关联 Wiki 与验证

- 关联概念页：[系统架构](../../docs/architecture.md)、[剧情与任务](../../docs/story-and-quests.md)、[战斗与 AI](../../docs/combat-and-ai.md)、[角色与战斗数值](../../docs/character-and-combat-numbers.md)、[成长与经济数值](../../docs/progression-and-economy-numbers.md)、[物品与经济](../../docs/items-and-economy.md)、[本地与云存档](../../docs/save-and-cloud.md)。
- 验证：`npm test -- tests/domain-dag-and-session-collaborators.test.ts tests/session.test.ts tests/save-game.test.ts`。
