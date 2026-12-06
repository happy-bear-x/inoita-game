---
type: operations
title: GM 调试、因果任务跳转与手机诊断日志
updated: 2026-12-06
sources:
  - src/debug/gm-actions.ts
  - src/debug/gm-mode.ts
  - src/debug/quest-catalog.ts
  - src/debug/quest-jump.ts
  - src/debug/quest-jump-history.ts
  - src/debug/quest-jump-derivation.ts
  - src/debug/quest-jump-index.ts
  - src/debug/quest-jump-replay.ts
  - src/debug/quest-jump-visibility.ts
  - src/gm-session-bridge.ts
  - src/application/status-report.ts
  - src/ui/system-page.ts
  - src/ui/panels/gm-panel.ts
  - src/ui/panels/gm-panel-quests.ts
  - src/application/game-diagnostics.ts
  - src/application/runtime-diagnostics.ts
  - public/diagnostics.js
  - tools/diagnostic-collector.mjs
  - tools/diagnostics-report.ts
  - tests/gm-actions.test.ts
  - tests/gm-quest-jump.test.ts
  - tests/gm-quest-panel.test.ts
related:
  - architecture.md
  - story-and-quests.md
  - deployment-and-endpoints.md
  - patches.md
---

# GM 调试、因果任务跳转与手机诊断日志

项目内置无控制台依赖的真机排查闭环：所有玩家可在主菜单「系统 → 上报当前状态」主动上传运行与剧情摘要；**GM 动作层**用于构造现场与跳转全战役任意任务；**客户端诊断收集器**自动缓存异常、心跳与加载指标并异步回传服务端。

## 1. GM 调试模式与共享状态上报

- **共享状态上报（`src/application/status-report.ts`、`src/gm-session-bridge.ts`、`src/ui/system-page.ts`）**：所有玩家均可在「系统」页点击「上报当前状态」（带单飞锁防止重复提交，结果经 `GameUI.showInstant` 轻提示，会话切换后忽略旧请求）。会话装配时始终挂载 `app.reportStatus`：普通玩家发 `kind: 'player-state'`（不含 `gm` 字段）；调试模式打开时委托 `gm.report()` 发 `kind: 'gm-state'`（附 GM 操作记录）。单条摘要超 `11,000` 字符（`STATUS_DIGEST_ENTRY_BUDGET = 11000`）按优先级裁剪大列表（服务端单条上限 `40,000` UTF-8 字节）。
- **零 Phaser 单一实现（`src/debug/gm-actions.ts`）**：严禁引入 Phaser 或 UI 模块，内部按人物、道具与任务/世界分组组装动作，同时支撑「系统 → 调试」触摸面板（`ui/panels/gm-panel.ts` 联合 `ui/panels/gm-panel-quests.ts` 拆解任务检索子页）、无头单测与浏览器控制台 `globalThis.gm`（及 `render_game_to_text()`）。
- **结构化默认关闭**：仅在点击标题页右下角版本号（持久化至本机存储，供手机使用）或 URL 带 `?gm`（仅当次页面会话有效）时装配动作层；关闭状态下 `app.gm`、`globalThis.gm` 与「调试」菜单入口均不存在（`app.reportStatus` 照常提供普通玩家状态上报）。
- **四个功能子页与运行时开关生命周期**：
  - **状态**：地图坐标、任务/剧情计数、最近操作记录与 `[完成任务]`（若存在等待中的剧情战斗，优先按获胜结算该战斗并推进后续剧情，不跳过卡住的战斗误完成无关任务；没有等待战斗时，按事件脚本反查会结算该任务的事件（quest、region、near、choice 等来源都算），先把任务推进到正常剧情会到达的状态，再交给剧情导演播放结算事件，让地图、人物和下一任务与正式推进一致；每张舞台都写明具体地图，手动触发和自然触发播放同一张图。找不到可接的结算事件才直接结算。没有进行中任务但还有可接主线时，按钮改为“跳到下一个任务”，走现有剧情跳转流程）、`[穿墙]`、`[2 倍速度]`（状态上报与脱离卡死已收拢到主菜单「系统」页供所有玩家使用，控制台仍保留 `gm.report()` 与 `gm.rescue()`）；
  - **人物**：升一级、回满 HP/MP、`[全队回满]`（仅 `[回满 HP]` 与 `[全队回满]` 会对倒地角色触发战斗复活，`[回满 MP]` 在角色倒地时禁用）、独立切换`[无敌]`（仅拦战斗扣血 `canLoseHealth`）、`[无限蓝]`（技能免蓝+免疫吸蓝 `losesMana`）、`[技能无 CD]`、`[一击必杀]`、`[技能全满]`与全局`[升级 10 技能点]`；
  - **道具**：按 5 大顶层分类筛选（`all` / `equipment` / `consumable` / `material` / `quest`，装备内部按武器/防具子类与等级分组排序，过滤仅地面拾取物与 `storyEquipment` 剧情专属装备，保留跨职业装备发放能力）定额发放物品及金币；
  - **任务**：搜索并跳转到 230 个任务组的任意阶段。
  - *注：无敌、无限蓝、无 CD、一击必杀、升级 10 技能点（存在 `Session`）及穿墙、倍速（存在 `app`）均为同局跨图保留的运行时开关，不写入存档（升级已获的额外技能点写入角色字段随档保存）。*

## 2. 因果任务跳转推导引擎（`quest-jump-derivation.ts` & `quest-jump-index.ts` / `quest-jump-replay.ts` / `quest-jump-visibility.ts` / `quest-jump-history.ts`）

GM 任务跳转不在 `campaign.json` 维护第二套人工游玩顺序，而是根据目标任务阶段自动做因果图推导重放：
- **只重放因果必需链**：向前跳补齐到达目标阶段必需的任务交接、选择、剧情道具、发布人/交付人登场摆放 flag（含同坐标升级替换如初级→中级融合器、章节主线已清路障、跨章零目标路障任务收口，以及按逻辑时序分三段投影 `enemy-availability` 刷怪开关），并按固定点收口所有条件已成立且不触及目标任务的前置 `source: 'quest'` 自动事件（含过章关掉零目标路障任务后新满足的事件），防止跳后首个任务变动触发旧章节过场切图；无关的区域/进图/近身事件保持未发生；往回跳清除后续交付收据与演出记录，保留玩家已获等级、金币与普通装备。
- **先手动存档、严控触发竞争的交接事务**：
  1. 面板点击跳转先引导玩家在存档页选手动槽保存回滚点，落盘成功后经 `afterManualSave` 启动 `startStoryJump`（动作层另拍内存快照，启动失败自动还原；跳转期间暂停自动存档）；
  2. 设置阶段挂 `StoryDirector.holdTriggers()` 与 `setAutomaticEventFilter(() => false)` 阻止任务变化抢跑自动剧情，并用 `forcedAvailable` / `forcedProgress` 临时钉住前置条件（正式任务命令推进时自动解除对应钉住）；`travel` 设置结束的 `finally` 块中（`holdTriggers()` 仍生效期间）先恢复 `setAutomaticEventFilter(undefined)`；
  3. 传送到位后，`releaseTriggers()` 与显式接取 `play()` **同步衔接（中间严禁插入 `await`）**，并等待 `settled()`（含剧情内嵌战斗真正结束），最后清空调试覆盖、刷新检查点并补写一次自动存档。

## 3. 手机端诊断队列与服务端时间线（`diagnostics.js` & `.diagnostics/`）

`public/diagnostics.js` 在游戏模块前加载，采集 `console.error/warn`、全局异常、未处理 Promise 拒绝、资源错误、WebGL 丢失/恢复、前后台/场景切换、5 秒聚合战斗摘要、低帧率告警（5 分钟冷却）、世界内每 1 分钟 / 菜单内每 5 分钟心跳、剧情超 1000 步死循环轨迹（`storyExecution`）及跳过耗时（`story-skip-summary`）：

- **客户端抗崩溃缓存与限流**：
  - 记录先异步写入浏览器 **IndexedDB**（最多保留 5000 条或 7 天；禁用 IndexedDB 时降级为 200 条 `localStorage` 队列），每 2 秒批量 `POST /__diagnostics/report`（网页 `fetch` 最多 20 条 / 48 KiB，Android 原生桥 `InotiaNative.report` 每次最多 3 条 / 48 KiB；单条附状态快照裁剪预算为 `12,000` 字符）；**严禁在每帧回调里新建对象或读场景状态**（`FrameStats.frame` 每帧只做一次整数加减；仅错误类记录默认附完整运行快照）。
  - 同类错误 5 秒内去重合并计数、错误/告警类每分钟总计限 120 条（常规会话事件不受此限流）；遇 413/连续 400 自动缩至单条隔离丢弃毒记录防堵死队列；正常退出写独立会话状态（`active/hidden/ended`），仅在前台活跃异常中断或遗留致命错误时才在下一次启动补报 `session-recovered`（切后台被系统正常回收不误报）；绝不采集账号、密码、token、存档正文与玩家输入文本。
- **读档性能剖析（`load-ready`）**：地图真正可操作时记录 `slot`、`map`、`readyMs`、`images.{count,png,webp,other,transferBytes,bodyBytes,networkMs}`、`resources.{count,transferBytes,bodyBytes}` 与主线程超 50ms 的 `longTasks`，用于对比网页/APK 首次下载（看 `transferBytes`）与纯解码/图集改动耗时（看 `bodyBytes` 与 `longTasks.totalMs`）。
- **服务端双流轮转与命令行查看**：`tools/diagnostic-collector.mjs` 按 `id` 去重后分流写入 `.diagnostics/client-errors.jsonl`（2 MiB × 8）与 `.diagnostics/client-session.jsonl`（8 MiB × 11）：

```bash
npm run diag:list                    # 查看最近 20 个会话（时长、版本、地图、错误与掉帧计数）
npm run diag:session -- <会话 id>    # 按时间线打印单个会话详情（! 为错误，w 为警告）
tail -n 30 .diagnostics/client-errors.jsonl
```
