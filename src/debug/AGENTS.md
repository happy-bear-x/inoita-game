# src/debug

纯 TypeScript 调试能力层：提供单一 GM 动作实现与全战役任务因果跳转推导，Node 测试与浏览器共用。

## 文件

- `gm-actions.ts`：GM 动作唯一入口（触摸面板、`globalThis.gm` 与无头测试共用）。
- `gm-mode.ts`：GM 开关本地持久化与会话态读取（默认关闭）。
- `quest-catalog.ts`、`quest-jump.ts`、`quest-jump-derivation.ts`、`quest-jump-index.ts`、`quest-jump-replay.ts`、`quest-jump-visibility.ts`、`quest-jump-history.ts`：230 个任务组目录及因果依赖图推导、世界摆放/刷怪开关重放与跳转目的地计算。

## 红线与不变量

- **零 Phaser / 零 UI 依赖**：严禁引入 `phaser`、`scenes/`、`rendering/` 或 `ui/`；诊断上报地址只从 `application/endpoints.ts` 读取，不硬编码域名；会话关闭时调 `GmActions.dispose()` 释放日志引用。
- **因果推导不写第二套流程表**：跳转只重放到达所选阶段必需的任务交接、选择、发布人/交付人登场条件、主线已清路障及按时序分段的 `enemy-availability` 刷怪开关，无关区域/进图/近身事件保持未触发；往回跳清除后续收据与演出记录，保留玩家等级、金币与普通装备，清理访问级剧情怪用 `Session.forgetEnemyVitalsByPrefix`。
- **跳转交接事务与锁顺序**：面板跳转先经手动存档落盘再执行；设置期挂 `holdTriggers()` 与 `setAutomaticEventFilter(() => false)` 并暂停自动存档，`travel` 结束的 `finally` 块中（`holdTriggers()` 仍生效期间）先恢复 `setAutomaticEventFilter(undefined)`，随后 `releaseTriggers()` 与显式 `play()` **同步衔接（中间禁插 `await`）**，等待 `settled()`（含剧情战斗真正结束）后清 `clearDebugOverrides()`、刷新检查点与自动存档。
- **边界保护**：状态页「完成任务」遇到挂起的剧情战斗时必须优先结算该战斗；道具发放过滤仅地面拾取物与 `storyEquipment` 剧情专属装备；无敌/无限蓝/无 CD/一击必杀/10 倍技能点开关均为运行时态，不写入存档结构。

## 关联 Wiki 与验证

- 关联概念页：[GM 调试与诊断日志](../../docs/debugging-and-diagnostics.md)、[剧情与任务](../../docs/story-and-quests.md)。
- 验证：`npm test -- tests/gm-actions.test.ts tests/gm-quest-jump.test.ts tests/gm-complete-golem.test.ts tests/quest-jump.test.ts tests/quest-jump-history.test.ts`。
