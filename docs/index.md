# 艾诺迪亚4重制版 — LLM Wiki 知识库总目录

本目录是基于 Andrej Karpathy **LLM Wiki** 范式维护的**编译型工程知识库**，专为协助编码 Agent 与开发者快速理解跨模块心智模型、状态所有权与边界红线而建。

- **唯一行为事实源**：`src/`、`public/content/` 与 `tests/`（各 Wiki 页顶部的 `sources` 已列出权威源码与测试锚点）。
- **维护与巡检规约**：见根 [AGENTS.md](../AGENTS.md) 中的「LLM Wiki 知识库协议」；演进与巡检记录见 [Wiki 编译日志](log.md)；修改文档、目录护栏或重构路径后运行 `npm run lint:wiki`。

---

## 1. 按开发任务快速路由（Query 入口）

开始不熟悉的任务前，从下表直接定位 **1–2 篇目标概念页 + 对应局部护栏**，再顺着页头 `sources` 打开源码与测试：

| 你要做什么 | 先读哪篇 Wiki 概念页 | 必看局部护栏 | 最小验证起点 |
|---|---|---|---|
| 理清启动装配、模块依赖方向、`Session` 事务或三套时钟 | [系统架构、分层与会话核心](architecture.md) | [src/AGENTS.md](../src/AGENTS.md)、[domain/AGENTS.md](../src/domain/AGENTS.md) | `npm test -- tests/domain-dag-and-session-collaborators.test.ts tests/session-lifecycle.test.ts` |
| 写/改剧情脚本、任务条件、演员绑定、交互距离或跳过演出 | [剧情编排、任务状态机与电影舞台](story-and-quests.md) | [domain/AGENTS.md](../src/domain/AGENTS.md)、[scenes/AGENTS.md](../src/scenes/AGENTS.md) | `npm run validate:content`、`npm run audit:story` |
| 改普攻/技能范围、伤害反应、刷怪刷新、佣兵跟随/战术或召唤物 | [战斗内核、敌人生命周期与队伍 AI](combat-and-ai.md) | [domain/AGENTS.md](../src/domain/AGENTS.md)、[scenes/AGENTS.md](../src/scenes/AGENTS.md) | `npm test -- tests/combat-kernel.test.ts tests/party-follow.test.ts` |
| 查/调五维面板、命中闪避减伤、技能/状态/仇恨公式，或查怪物缩放、佣兵掷骰、强化混沌与定价表 | [角色面板与战斗伤害数值](character-and-combat-numbers.md)、[成长、装备强化与经济数值](progression-and-economy-numbers.md) | [domain/AGENTS.md](../src/domain/AGENTS.md) | `npm test -- tests/character-stats.test.ts tests/physical-hit.test.ts tests/enemy-stats.test.ts tests/enhancement.test.ts` |
| 查/调龙枪武士的长枪武器、技能倍率、被动乘区、仇恨与输出定位 | [龙枪武士数值审计与输出定位](lancer-balance.md)、[角色面板与战斗伤害数值](character-and-combat-numbers.md) | [domain/AGENTS.md](../src/domain/AGENTS.md) | `npm test -- tests/spear-class-integration.test.ts tests/skill-bonus-passives.test.ts` |
| 改背包堆叠、掉落保底、原版付费保留道具、剧情装备或商店合成 | [物品、掉落保底、保留道具与经济系统](items-and-economy.md) | [domain/AGENTS.md](../src/domain/AGENTS.md) | `npm test -- tests/loot-redesign.test.ts tests/reserved-drop-system.test.ts` |
| 改菜单面板、HUD、键盘作用域、提示文案、纸娃娃换装或贴图回收 | [DOM/Phaser 双层界面、衣柜合成与渲染生命周期](ui-and-rendering.md) | [ui/AGENTS.md](../src/ui/AGENTS.md)、[rendering/AGENTS.md](../src/rendering/AGENTS.md) | `npm test -- tests/dom-surface.test.ts tests/wardrobe.test.ts tests/texture-lifecycle.test.ts` |
| 改音乐音效、五类 WebP 图集、素材裁剪、内容编译或角色像素动画 | [音频管理、五类无损 WebP 图集与内容构建管线](audio-and-assets.md) | [tools/AGENTS.md](../tools/AGENTS.md)、[generated/AGENTS.md](../src/generated/AGENTS.md) | `npm run validate:content`、`npm run audit:assets`、`npm run test:content-build` |
| 改存档格式、IndexedDB 落盘、检查点、自动存档或 `/__cloud` 云存档 | [本地存档、检查点与云存档服务](save-and-cloud.md) | [application/AGENTS.md](../src/application/AGENTS.md)、[domain/AGENTS.md](../src/domain/AGENTS.md) | `npm test -- tests/save-game.test.ts tests/saved-game.test.ts tests/cloud-save-sync.test.ts` |
| 查 443/4014/4004/4003 端口、服务地址注入、静态缓存或线上部署 | [本地端口、服务地址注入、静态服务与部署缓存](deployment-and-endpoints.md) | [config/AGENTS.md](../config/AGENTS.md)、[tools/AGENTS.md](../tools/AGENTS.md) | `npm test -- tests/endpoints.test.ts tests/serve-built.test.ts` |
| 改 Android Cefrium 壳、刷新率同步、热更新签名清单或看门狗回退 | [Android Cefrium 宿主壳与增量热更新](android-and-update.md) | [android/AGENTS.md](../android/AGENTS.md) | `npm test -- tests/update-manifest.test.ts`、`npm run verify:apk` |
| 用 GM 调现场、改因果任务跳转推导，或查手机端 `.diagnostics` 报错 | [GM 调试、因果任务跳转与手机诊断日志](debugging-and-diagnostics.md) | [debug/AGENTS.md](../src/debug/AGENTS.md)、[application/AGENTS.md](../src/application/AGENTS.md) | `npm test -- tests/gm-actions.test.ts tests/gm-quest-jump.test.ts`、`npm run diag:list` |
| 查 Phaser 4.2.1 补丁与引擎坑、存档修补标准，或核对 Bug 收尾要求 | [长期补丁、引擎坑与 Bug Done 清单](patches.md) | [AGENTS.md](../AGENTS.md) | `npm test -- tests/phaser-framebuffer.test.ts` |

---

## 2. 编译型 Wiki 概念页总表（概念页与演进日志）

### 架构总览（`architecture`）
- [architecture.md](architecture.md) — `StoryApp` 运行上下文与 `session-lifecycle`/`session-handover`/`pressure-lifecycle` 协调器、全仓 0-SCC 无环分层与 `tools/lint-code.ts` AST 门禁、`domain-diagnostics` 端口、`Session` 协作者与原子事务、规则/物理双坐标、三套时钟与版本号缓存模式。

### 核心子系统（`subsystem`）
- [story-and-quests.md](story-and-quests.md) — `campaign.json` 节点规范、`QuestBook` 状态机与双版本号、`StoryRuntime`/`StoryDirector`、`ActorRef`/`ScenePlan`/`authority`、舞台隔离与跳过补画、交互优先级与 487 任务闭环校验。
- [combat-and-ai.md](combat-and-ai.md) — 战斗动作与几何范围、属性聚合与命中反应、敌人名册与死亡单唯一结算、佣兵职责跟随/共享流场/A* 预算与战术 AI、友方召唤物、三套技能成长与压测模式。
- [character-and-combat-numbers.md](character-and-combat-numbers.md) — 60ms 帧与千分比掷骰口径、7 职业初始属性与五维武器折算、角色面板全套派生公式、物理/魔法分段命中与 5 步减伤暴击乘区、双持、攻速移速冷却蓝耗、1860ms 资源脉冲、6 阶攻击触发/异常帧龄/召唤派生与仇恨账本公式。
- [lancer-balance.md](lancer-balance.md) — 龙枪武士的五维、成长、长枪 1-105 级武器阶梯与 86.6% 标准档、8 帧三段普攻、6 输出主动/3 自增益/6 被动全表、穿甲枪劲全破防覆盖率、105 级推演与输出定位取舍。
- [progression-and-economy-numbers.md](progression-and-economy-numbers.md) — 1–105 级经验曲线与全队分配、怪物精英/人数缩放与等级差经验、佣兵纹章权重/五维骰面/24 项组队技能表、装备 15 档品级/温和保底步长/打孔强化概率/混沌加工/古剑拔取、铜币定价回收价与药水/魔法药丸/5 档泉水/旅馆复活报价。
- [items-and-economy.md](items-and-economy.md) — 背包合并键与锁定、等级掉落窗与全队黄紫保底、原版付费保留道具（`reservedDrops`）与 6 项免费化、剧情专属装备（`storyEquipment`）与离队退役表、世界设施与 10× 经济倍率。
- [ui-and-rendering.md](ui-and-rendering.md) — DOM/Phaser 双层界面职责、`#game-frame` CSS 坐标与安全区、`InputRouter` 5 级键盘路由、显式签名重绘、8 类提示通道铁律、`OutfitPool` 动态外观合成/WebGL 自愈与 `loadSceneAssets` 贴图回收。
- [audio-and-assets.md](audio-and-assets.md) — `AudioScene` 生命周期与 iOS 音频恢复、`asset-source/` 与五类无损 WebP 图集紧凑编码、运行时保留集裁剪、`content-build` 编译拆包与生产哨兵、标题后台预载与进图素材边界。
- [save-and-cloud.md](save-and-cloud.md) — `SAVE_FORMAT = 1（开发期）` 不兼容旧档契约、`IndexedDbSaveStorage` 内存镜像与落盘、检查点 vs 自动存档合并去抖、候选读档准备，以及 `/__cloud` scrypt 鉴权与 30/90 天单会话云同步。

### 平台运维与调试（`operations`）
- [deployment-and-endpoints.md](deployment-and-endpoints.md) — 443→4014 / 4004 / 4003 端口拓扑、`endpoints.json` 与 `__inoitaEndpoints` 同源/宿主注入契约、`serve-built.ts` 版本化缓存与 `npm run deploy` 核验。
- [android-and-update.md](android-and-update.md) — Android Cefrium（Chromium 156）壳与 JDK 25 工具链、`https://inoita.invalid` 内置内容服务、LTPO 整数倍刷新率同步、ECDSA P-256 增量热更新与 90 秒看门狗回退。
- [debugging-and-diagnostics.md](debugging-and-diagnostics.md) — `gm-actions` 零 Phaser 单一实现、任务页因果历史推导引擎、客户端 IndexedDB 抗崩溃诊断队列、`load-ready` 加载剖析与 `.diagnostics/` 双流轮转。

### 治理与演进日志（`governance` & `log`）
- [patches.md](patches.md) — Active 长期补丁台账（P-001 / P-002 / C-001 / S-001 / S-002）、Phaser 4.2.1 已知引擎坑速查、上线存档修补 7 条标准与普通 Bug Done 清单。
- [log.md](log.md) — 追加式 LLM Wiki 知识编译、重构与巡检审计日志。

---

## 3. 全仓目录护栏（各目录 `AGENTS.md`）与项目技能索引

每个代码与配置目录均配有精简的局部护栏文件（同目录含 `CLAUDE.md -> AGENTS.md` 符号链接），只规定该目录的文件职责、不可逾越的依赖/状态红线与验证命令：

### 全局与顶层配置
- [AGENTS.md](../AGENTS.md) — 全局开发规则、沟通规范、LLM Wiki 协议、端口与常用命令总表。
- [config/AGENTS.md](../config/AGENTS.md) — `endpoints.json` 环境服务根地址约束。
- [android/AGENTS.md](../android/AGENTS.md) — Cefrium Android 宿主壳、固定 Origin 与 APK 打包护栏。

### 游戏源码（`src/`）
- [src/AGENTS.md](../src/AGENTS.md) — 启动装配根（`main.ts` / `app.ts` / `session-lifecycle.ts`）与跨子目录依赖总方向。
- [src/domain/AGENTS.md](../src/domain/AGENTS.md) — 纯 TS 领域规则层（零 Phaser、零 SCC 环路、`Session` 事务与修订号契约）。
- [src/application/AGENTS.md](../src/application/AGENTS.md) — 端口契约、内容加载/校验、存档存储、云同步与浏览器能力适配。
- [src/scenes/AGENTS.md](../src/scenes/AGENTS.md) — Phaser 场景生命周期编排与 `WorldScene` 零 Phaser 协作者。
- [src/rendering/AGENTS.md](../src/rendering/AGENTS.md) — 世界/角色/特效绘制、`OutfitPool` 外观所有权与 `loadSceneAssets` 生命周期。
- [src/ui/AGENTS.md](../src/ui/AGENTS.md) — 界面布局、页面控制器、显式签名更新与 8 类提示通道护栏。
  - [src/ui/dom/AGENTS.md](../src/ui/dom/AGENTS.md) — DOM/CSS/SVG 基础组件、指针捕获、文字排版与图片池。
  - [src/ui/panels/AGENTS.md](../src/ui/panels/AGENTS.md) — 纯 DOM 游戏菜单面板、弹层遮挡换算与无分配文本测宽。
  - [src/ui/hud/AGENTS.md](../src/ui/hud/AGENTS.md) — 世界屏幕 HUD 生命周期、状态栏、摇杆轮盘与键盘作用域接线。
  - [src/ui/phaser/AGENTS.md](../src/ui/phaser/AGENTS.md) — 仅有的 3 个 Phaser 画布界面适配模块（职业背景、待机预览、共享截图）。
- [src/debug/AGENTS.md](../src/debug/AGENTS.md) — 零 Phaser GM 动作层与因果任务跳转推导护栏。
- [src/generated/AGENTS.md](../src/generated/AGENTS.md) — 五类图集紧凑生成映射文件（只由脚本生成，严禁手改）。

### 测试与工程工具（`tests/` & `tools/`）
- [tests/AGENTS.md](../tests/AGENTS.md) — 平铺 `.test.ts` 规范、可擦除 TS 语法与模块测试前缀索引。
  - [tests/helpers/AGENTS.md](../tests/helpers/AGENTS.md) — 确定性无头剧情跑图与舞台快照测试驱动。
  - [tests/support/AGENTS.md](../tests/support/AGENTS.md) — 战斗/场景/DOM 测试替身与 487 任务零兜底 E2E 底座。
- [tools/AGENTS.md](../tools/AGENTS.md) — 构建、内容编译、五类无损 WebP 图集、静态服务、热更新、APK 与 `lint-wiki` 脚本护栏。
  - [tools/warrior-viewer/AGENTS.md](../tools/warrior-viewer/AGENTS.md) — 独立角色动作、纸娃娃切片、刀光事件帧与长枪样板开发工作台。

### 项目内置 Agent 技能（`.agents/skills/`）
- [角色动画与特效工坊（character-animation-craft）](../.agents/skills/character-animation-craft/SKILL.md) — 2.5D 像素角色纸娃娃握把、遮挡层序、刀光/枪芒特效制作与 `inspect-animation-quality.ts` 自动化几何验收（改角色动作或新做武器样板前必读）。
- **Phaser 4.2.1 专项开发技能集**：位于 `.agents/skills/`（覆盖 `scenes`、`sprites-and-images`、`animations`、`physics-arcade`、`cameras`、`filters-and-postfx`、`render-textures`、`v3-to-v4-migration` 等，通过 `.claude/skills` 软链同步暴露）。
