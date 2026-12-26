---
type: architecture
title: 系统架构、分层与会话核心
updated: 2026-12-26
sources:
  - tsconfig.json
  - tsconfig.tools.json
  - .editorconfig
  - tools/lint-code.ts
  - tools/lint-code-ratchet.json
  - tools/test-affected.ts
  - src/main.ts
  - src/app.ts
  - src/gm-session-bridge.ts
  - src/debug/gm-actions.ts
  - src/session-lifecycle.ts
  - src/session-handover.ts
  - src/session-lifecycle-types.ts
  - src/application/ports.ts
  - src/application/control-state.ts
  - src/application/device-storage.ts
  - src/application/game-timing.ts
  - src/application/frame-pacing.ts
  - src/application/ui-common-assets.ts
  - src/domain/session.ts
  - src/domain/domain-diagnostics.ts
  - src/domain/session-enemies.ts
  - src/domain/session-quests.ts
  - src/domain/session-state-snapshot.ts
  - src/domain/session-state-validation.ts
  - src/domain/session-story-commands.ts
  - src/domain/session-settlement.ts
  - src/domain/session-transactions.ts
  - src/rendering/phaser-internals.ts
  - tests/code-lint.test.ts
  - tests/lint-code-test-rules.test.ts
  - tests/test-affected.test.ts
  - tests/test-affected-gate.test.ts
  - tests/domain-dag-and-session-collaborators.test.ts
  - tests/session-lifecycle.test.ts
  - tests/composition-services.test.ts
related:
  - story-and-quests.md
  - combat-and-ai.md
  - ui-and-rendering.md
  - save-and-cloud.md
---

# 系统架构、分层与会话核心

本工程是自包含的 Phaser 4.3.0 + TypeScript 游戏重制版。运行、测试和构建只使用仓库内的源码（`src/`）、内容（`public/content/`）和资源（`public/assets/`、`asset-source/`）。全仓入口与任务路由见 [知识库总目录](index.md)，全局开发规范见 [AGENTS.md](../AGENTS.md)。

## 1. 模块依赖方向与零环路约束

整个 `src/` 目录（基于单一 AST 导入图，覆盖静态 `import`/`export`、`import type` 与动态 `import('...')`）严格保持 **0 个强连通循环（0 SCC 有向无环图）**，由 `tests/domain-dag-and-session-collaborators.test.ts` 静态门禁强制守护；同时由 `npm run lint:code`（`tools/lint-code.ts` 与 `tests/code-lint.test.ts`，已接入 `deploy` 与 `release:story`）对 `src/`、`tools/` 与 `tests/` 执行 AST 检查（禁止显式 `any`、裸空 `catch {}`、`@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`、内联 `import(...)` 类型、绕过 `device-storage.ts` 直访 `localStorage`/`sessionStorage`、陈腐 `work/` 引用、`toast`/`feedbackText`、源码硬编码服务 URL、渲染层绕过 `loadSceneAssets` 直调 `scene.load`、非可擦除 TS 语法、单文件 `> 900` 行、单函数 `> 200` 行及高圈复杂度回退——文件与函数行数棘轮均已清零）。测试目录另有 `no-prototype-tampering`、`no-browser-automation`、`no-imperative-test-speaker-fabrication` 与 `no-quest-debug-override-leak` 规则，后者按 `tools/lint-code-ratchet.json` 冻结每个文件的 `forceAvailable`、`forceProgress`、`installTrustedState` 调用上限，共享测试驱动配额为 0，`pre-commit` 拒绝调高基线。所有 `tests/*.test.ts` 平铺且使用可擦除语法，再由 `npm run typecheck:tools`（`tsconfig.tools.json`）独立校对 `tools/` 脚本类型：

```text
domain/        纯 TypeScript 规则层：零 Phaser 依赖，不反向引入任何上层目录（诊断经 domain-diagnostics.ts 端口注入）
  ▲
  ├── debug/       GM 动作与测试用剧情内容索引：纯逻辑，不引入 Phaser/UI，仅从 application/endpoints.ts 取地址
  ├── application/ 端口契约、内容加载/校验、IndexedDB 存档、云同步与浏览器适配（仅 game-audio/game-timing 引 Phaser；零运行时 debug/ 依赖；device-storage 统一读写本机存储；ui-common-assets 提供共享 UI 图集键）
  ├── rendering/   Phaser 世界、角色、衣柜合成与战斗表现（phaser-internals.ts 统一收口 Phaser 4 未导出字段适配；仅 pickup-messages.ts 允许依赖 ui/item-name-color.ts 与 ui/dom/dom-ui.ts）
  ├── ui/          布局计算、页面控制器与 4 个子层（dom/、panels/、hud/ 严禁引 Phaser；仅 phaser/ 放 3 个画布适配）
  └── scenes/      Phaser 场景生命周期与零 Phaser 世界协作者（world-* / world-combat-* 协调器 + interaction-index.ts；不写业务规则，经 application/ports.ts 取能力）
        ▲
        └── app.ts + gm-session-bridge.ts + session-lifecycle.ts + session-handover.ts + main.ts
```

在 `domain/` 内部同样禁止环路：被 `session.ts`、`battle.ts`、`bag.ts`、`character-stats.ts`、`party-ai.ts` 或 `scene-snapshot.ts` 依赖的下层模块不得反向引入它们，跨模块通信一律抽取最小 `*Port` / `*Host` 结构化接口（如 `party-port.ts`、`domain-diagnostics.ts`）或下沉至零导入叶子与底层共享类型模块（如零导入的 `content.ts`、`battle-semantics.ts`、`navigation.ts`，以及底层共享 `effect-colors.ts`、`item-stats.ts`、`battle-buff-types.ts`）。

## 2. 启动装配与会话生命周期

- **`main.ts`（瘦装配根）**：首条导入引入 `browser-compat.ts`，创建 `Phaser.Game`、注册场景，并组装纯 TS 应用协调器（`createSessionLifecycle`、`StoryContentBootstrap`、`SessionAutoSaveController`、`RuntimeDiagnosticsController` 并在其中接入 `domainDiagnostics` 接收器、`browser-lifecycle`；`src/gm-session-bridge.ts` 的 `attachGmSessionBridge` 在安装会话时按需挂载）及按需注入的 `OutfitPool` / `StoryPresenter`。
- **`StoryApp`（`src/app.ts`，分阶段运行上下文）**：内部按装配阶段划分为 `catalogs`（内容目录）、`shell`（UI 壳体）与 `activeSession`（`session` / `director`）三组显式托管容器，彻底消除 `!:` 确定赋值断言与属性强转；下层仍通过不变的属性读写与 `application/ports.ts` 获取能力。离局或回标题时经 `clearSessionBindings()` 显式清空运行期绑定。
- **`session-lifecycle.ts`、`session-handover.ts` & `gm-session-bridge.ts`（零运行时 Phaser 会话协调群）**：统一承接新局、职业选择、本机与云端候选读档交接、死亡回检查点重建、GM 桥接以及回标题收尾（共享契约见 `session-lifecycle-types.ts`）：
  - **读档与回检查点先准备后替换**：先在隔离候选会话上完成格式/内容校验、静止战斗状态恢复（`prepareCombatRestore`）与目标地图预读；全部通过并等待旧场景 `shutdown` 完成后才安装新会话，中途取消或报错保留原局。
  - **回标题与代次隔离**：先停自动保存、取消在途请求并关闭舞台与世界场景，再由 `StoryApp.releaseSession(expected)` 按捕获的会话身份清理导演、检查点、地图历史（`clearMapHistory` / `clearSessionCaches`）和资源池，防止迟到的旧局回调误清已启动的新局。
  - **GM 桥接**：`attachGmSessionBridge` 在调试开关打开时装配 `GmActions` 与共享状态上报。
- **`ControlState`（`application/control-state.ts`）**：管理运行模式与按持有者叠加的操作锁；每个持有者关闭时只释放自己的锁。

## 3. `Session`：游戏事实总账本与事务边界

`Session`（`src/domain/session.ts`）是规则层的唯一权威入口，Phaser 场景只投影其状态而不直接拥有业务事实。为保持零环路与职责清晰，内部拆分为以下核心协作者：

| 协作者模块 | 核心职责 |
|---|---|
| `session-transactions.ts`（`SessionTransactionCoordinator`） | 备忘录与工作单元事务协调：管理 `atomic` 嵌套懒快照栈、剧情表演回滚基线与统一 `SessionCorePort` |
| `session-state-snapshot.ts`（`SessionStateSnapshotter`） | 负责 `SessionState` 按版本懒缓存捕获（`capture`）、读档预校验候选准备与恢复写回 |
| `session-enemies.ts`（`SessionEnemyStore`） | 敌人血蓝、复活截止时间、捕捉状态，分离存档用的 `enemyRevision` 与触发刷怪重算的 `enemySpawnRevision` |
| `session-quests.ts`（`SessionQuestCoordinator`） | 任务投影缓存、条件增量刷新索引与奖励收据 |
| `session-state-validation.ts` | 读档与检查点恢复时的跨子系统不变量校验（锁定装备与 `storyEquipment` 集合相等、成员穿戴归属、任务引用及联合 `bag.ts` 拦截散装专属装备等；队伍存活检查在 `saved-game.ts` 与 `session-checkpoint.ts`） |
| `session-story-commands.ts` | 剧情命令触碰的子系统静态映射矩阵、整批命令两阶段执行，以及入离队/切控、血蓝与剧情穿脱销毁（`party-join`/`leave`/`control`、`health`/`mana`、`equip`/`unequip-destroy`）执行（人物显隐与摆放归 `story-world.ts`） |
| `session-settlement.ts` | 敌人击杀奖励结算、宝箱开启原子提交与越界落位修正 |

### 通知合并 vs 原子回滚

- **`Session.batchNotifications(fn)`**：只把连续多次状态修改的界面/HUD 通知合并为末尾一次派发（例如一个渲染帧内推进多个战斗逻辑步），**失败不回滚**。
- **`Session.atomic(operation, touched)` 与两阶段剧情提交**：
  - 单阶段原子修改（招募 `recruit`、封印书开封 `unsealSkill`、`placeGroundRewards`、`openChest`、`settleEnemyDefeat`）走 `Session.atomic(operation, touched)`，只对 `touched` 声明实际会触碰的子系统懒拍快照（嵌套调用自动并入外层）；任何一步抛错立即回滚受影响子系统并丢弃待发通知。
  - 剧情节点提交 `Session.applyStoryCommands` 因需跨分支求值与游标推进维持 `deferFinalize: true` 的两阶段 `StoryCommitReceipt`（支持 `rollback()` / `finalize()`），直接调用同一套 `captureStoryCommandBaseline` + `batchNotifications` 按命令映射表懒抓快照，同样无需整份会话深拷贝预演。

### 规则位置 vs 物理实时位置

- **规则位置**：`Session` 与 `StoryWorldState` 记录的人物脚底世界像素坐标，用于存档、跨图落位与任务投影。
- **实时位置**：`MovementWorld` 中 Arcade Physics 刚体在当前地图上的实际站位。日常行走由物理步推进，不经过剧情命令批次（纯无头测试走位才调 `Session.movePlayer`）；捕获世界快照或存档时，才用物理脚点覆盖快照坐标。

## 4. 三套时间轴、限帧换算与暂停矩阵

游戏严格区分三套时间职责：

1. **渲染帧与刷新率换算（`application/game-timing.ts`、`frame-pacing.ts`）**：Phaser 绘制目标默认 60 FPS（可选 30 FPS）。60 档仅在屏幕稳定达到高刷物理档位（`refreshHz >= 72 Hz`）时传 `60`，60 Hz 屏及转屏抖动区间统一传 `90`（避免设 `60` 踩入临界区导致丢帧到 34 FPS），画面仍随 `rAF` 稳定跑满 60 帧；30 档满足 `refreshHz - chosen <= 2 Hz` 时交由 vsync（`0`），明显低于高刷屏时按目标限帧。进图/读档就绪及前后台恢复后会补测 `rAF` 中位数与四分位稳定性（满 24 帧稳定节拍支持 ProMotion 120 Hz ↔ 60 Hz 双向同步）；Android 壳则直接通过原生显示模式同步实际刷新率（见 [Android 宿主与热更新](android-and-update.md)）。
2. **物理步（`rendering/arcade-movement.ts`、`movement-interpolation.ts`）**：Arcade Physics 使用固定 60 Hz 物理步结算碰撞，渲染阶段仅在最近两个已结算物理脚点之间做平滑插值，规则层始终读取真实物理坐标。
3. **战斗逻辑帧与药水时钟（`domain/combat-clock.ts`、`domain/recovery-items.ts`）**：固定 `LOGIC_FRAME_MS = 60`（每逻辑帧 60 ms），由 `Session.advanceCombatFrames` 推进唯一 `CombatClock`（跨图保留帧号与时间余量，驱动技能冷却 `trunc(baseFrames * ratePerThousand / 1000)`、每 31 逻辑帧一次的 `CombatResourceRecovery` 自然血蓝脉冲与召唤物寿命）。恢复药水共用时钟 `Session.recovery`（`RecoveryItems`）由 `Session.advanceGameTime(deltaMs)` 推进独立毫秒时钟：即时药水按 `floor(elapsedMs / LOGIC_FRAME_MS)` 判定冷却帧，再生药水按毫秒倒计时。

| 发生的操作 | 系统状态行为 |
|---|---|
| 打开菜单、竖屏挂起、切后台 | 按持有者叠加 `CombatRuntime.setPaused` 与场景暂停协调器（`createScenePauseCoordinator` 排队去重），冻结动作、状态、冷却、召唤寿命与物理移动 |
| 普攻期间输入移动方向 | 立即取消普攻并清空当前选敌 |
| 主动技能起手接近至收招期间 | `WorldCombat.castingSkill` 忽略方向摇杆与新的技能按键；多个动作键同按只响应第一个 |
| 换装、技能初始化、撤下队员 | 清理该角色未完成的在途动作与弹道工作，保留已扣除的起手蓝耗/冷却 |
| 剧情接管正式世界 | 停止全队动作与寻路，先冲刷已确认的敌人死亡单并原子回收当前地图地面掉落（`normalizeForStory`）；正式世界暂停，独立 `StoryStageScene` 推进演出 |
| 保存 / 读档恢复 | 保存前结算已确认死亡；读档恢复保留血蓝、状态与冷却，角色重置为静止并清空动作路径与临时属性 |

## 5. 多入口共用规则与版本号缓存模式

修改以下跨模块核心规则时，只改唯一权威实现：

| 规则 | 影响范围 | 唯一权威入口 |
|---|---|---|
| 存档外层结构与格式号判定 | 本机槽列表、读档、云存档上传/恢复 | `readSaveRecord`（`src/domain/save-game.ts`） |
| 地面掉落物实例化与品级/孔位保留 | 怪物击杀、开宝箱（剧情 `item-drop` 与地图 `questItemSpawns` 直接调 `GroundLootStore.add`） | `Session.placeGroundRewards`（`src/domain/session.ts`） |
| 对话/击杀事件计数去重 | 剧情命令、交互、回滚与存档格式读写 | `QuestBook`（`src/domain/quest-book.ts`） |
| 有效防御换算物理减伤率 | 人物面板、战斗结算、怪物、盾牌格挡 | `physicalResistanceFor`（`src/domain/physical-hit.ts`） |
| 装备本体与镶嵌宝石词条汇总 | 面板、宝石预览、触发特效、抗性、仇恨 | `equipmentModifierTotals`（`src/domain/equipment-modifiers.ts`） |
| 获得经验后的升级与余数换算 | 主角与伙伴升级结算 | `experienceAfterReward`（`src/domain/character-stats.ts`） |
| 剧情连续子脚本调用深度上限（32 层） | 运行时调度、读档校验、地图预取、内容校验 | `MAX_STORY_CALL_DEPTH`（`src/domain/story-graph.ts`） |

**高频查询禁止逐帧深哈希或全表扫描**，统一采用只读单调递增修订号（不写入存档）驱动缓存失效：
- **任务簿双版本号**：`QuestBook.version` 仅在任务状态、目标进度或运行池变化时递增（供日志、头顶图标、交互候选、刷怪资格复用）；`QuestBook.stateVersion` 在任何写入（含事件序号推进）时递增（供存档与检查点快照复用，防漏存序号）。
- **其他核心修订号**：`PartyRoster.activeRevision`（名册写入信号）、`PartyRoster.groupModifierVersion`（组队光环）、`CombatConditions.revision`、`Session.enemyRevision` / `enemySpawnRevision` / `choiceWriteRevision` / `receiptRevision` / `runtimeRevision` / `restorationVersion`、`StoryWorldState.revision` / `encounterRevision` / `locationRevision`、`Bag.revision`、`SkillConfiguration.version`。新增状态修改入口时必须同步推进对应修订号。
