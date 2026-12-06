# LLM Wiki 编译与巡检日志（Log）

本文件按时间顺序追加记录仓库知识库（`docs/` 与 `AGENTS.md` 体系）的编译（`ingest`）、结构更新（`update`）与一致性巡检（`lint`）事件。面向玩家的游戏版本更新说明维护在 `public/content/changelog.json`，单次代码修复细节记录在 Git 提交历史。

---

## [2026-12-06] fix | 逐演出核查全战役舞台地图、还原走位坐标并修复跨图保留位退回旧图

- **舞台收尾落位与全局触发保活（`src/domain/story-commit.ts`、`src/domain/story-director.ts`）**：移除 `736381d8` 引入的 `sameMapAsWorld` 临时限制；无论舞台是否声明 `retainPlayerPosition: true`，只要演出实际切到另一张地图或产生位移，交还控制权时统一 `travel` 到该舞台的 `stage.map`，解决调试面板跨图点击「完成任务」后演出结束退回旧地图的问题。同时 `StoryDirector.observeChanges` 仅对候选事件声明了 `event.map` 的触发才绑定 `map`/`mapVisit`，避免中间节点完成任务后被尾节点跨图 `travel` 冲掉排队的全局 `source: 'quest'` 后续事件（`event-400`、`event-299`、`event-430`、`event-577`）。
- **调试跳转前置自动事件收口（`src/debug/quest-jump-index.ts`、`src/debug/quest-jump-replay.ts`、`src/debug/quest-jump-derivation.ts`、`src/debug/quest-jump-visibility.ts`）**：将 `replayReadyWorldEvents` 扩展为按预索引 `questWorldEvents`/`questAutoEvents` 收口所有条件已成立且不触及目标任务的前置 `source: 'quest'` 自动事件，并在 `ensureVisibilityAndPassageEvents` 关停过期路障任务后再做一次固定点收口，杜绝 `event-199`/`event-430`/`event-561`/`event-161` 等旧章自动演出在跳转后抢跑切回旧图。
- **静态校验与物理测试对齐运行态（`src/application/story-performance-validation.ts`、`tests/movement.test.ts`、`tools/audit-stage-maps.ts`）**：校验器受控演员与 `StoryStageScene.showStage` 一致设置 `ghost: true`（按地形寻路，允许同伴走入主角位置后离场），不再跳过 `retainPlayerPosition: true` 舞台主角回退坐标的 `terrainFree` 校验；`audit:stage-maps` 新增“有可见表现的 `event-*` 脚本不得缺舞台”检查。
- **全战役内容审计与回正（`public/content/campaign.json`）**：逐段核查全战役 570 段演出脚本（710 张舞台与 13 段无舞台脚本），修正 33 处错误 `stage.map`、为 12 段单图无舞台事件补全具体舞台、为 4 间封印室共享的 `event-400` 按 `world.map` 拆出 4 张具体房间舞台（总计 725 张舞台），并还原 `736381d8` 篡改的 78 处走位、105 处出场、91 处演员、6 处物件与 131 处舞台落点（含 `event-411/scene-1` 凯恩走位 `(244,196) -> (280,344)` 与 `event-145/scene-1` 地图与坐标）。
- **测试与文档**：同步 `tests/content.test.ts`、`tests/story-commit.test.ts`、`tests/gm-complete-current-quest.test.ts`、`tests/story-performance.test.ts`、`tests/quest-jump.test.ts`、`tests/fixtures/story-actor-ledger.json`、[story-and-quests.md](story-and-quests.md) 与 [debugging-and-diagnostics.md](debugging-and-diagnostics.md)。

---

## [2026-12-06] update | 背包与商店格子保底 5 行并拓宽右侧详情框覆盖分类栏

- **格子最低行数（`src/domain/inventory.ts`、`src/ui/panels/shop-panel.ts`）**：导出 `INVENTORY_COLUMNS = 4` 与 `INVENTORY_MIN_ROWS = 5`，将背包、合成、商店货架、商店背包与清理装备页的最低展示格数从 16 提升至 20，填满增高后的 383px 网格视口。
- **右侧详情面板（`src/ui/bag-layout.ts`、`src/ui/bag-page.ts`、`src/ui/panels/shop-panel.ts`）**：将 `BAG_DESCRIPTION_WIDTH` 由 `371` 拓宽至 `BAG_OUTER_FRAME.width`（`456`）覆盖右侧分类栏；面板打开时同步隐藏分类按钮、高亮与文字，关闭或切换队员时恢复。
- **文档与测试**：同步 [ui-and-rendering.md](ui-and-rendering.md)，更新并新增布局、商店与菜单交互回归测试。

---

## [2026-12-06] update | 收紧游戏内菜单垂直留白并统一增高正文外框至 491

- **菜单壳与视口（`src/ui/menu-layout.ts`、`src/ui/dom/surface.ts`、`src/ui/story-ui*.ts`、`src/ui/panels/native-message.ts`、`src/ui/save-page.ts`）**：新增 `menu-layout.ts` 统一定义 `1024×624` 菜单画布、`960×491` 正文外框、`CONTENT_ORIGIN = { x: 32, y: 108 }` 与 `{ x: 8, y: 2 }` 独立横纵视口边距；`drawNativeMessage` 按表面实际高度居中，标题页（`1200×640`）与 `SAVE_BOARD_LAYOUT` 保持不变。
- **全正文页增高适配**：背包、人物、技能、队伍、任务、商店、合成、强化、技能书、系统、设置与调试页全部随 `MENU_BODY_HEIGHT = 491` 同步增高 `+60px`；装备详情正文排版与字号（`item-detail-lines.ts`、`description-panel.ts`、`description-text.ts`）零修改，背包页详情去掉预留价格行空档（商店显式传 `reserveBottom: 44`），系统页首钮上移至 `y = 16`（保持 `80` 行距）、设置页首行上移至 `y = 56`（保持 `90` 行距），商店清理顶部栏收拢为 2 行避让标题牌。
- **文档与测试**：同步 [ui-and-rendering.md](ui-and-rendering.md)，更新布局与交互回归测试并验证全部静态检查与 11 组菜单单测通过。

---

## [2026-12-06] fix | 演出舞台全部写明具体地图

- **内容（`public/content/campaign.json`）**：710 张舞台都写死 `map`；删除 379 处 `mapFromWorld`，逐张核对并修正主角起点、演员落位和走位终点。`npm run audit:stage-maps` 统计为 0 缺失地图、0 残留旧标记、0 静态落位错误。
- **运行时（`src/domain/story-runtime.ts`、`story-director.ts`、`story-presentation-driver.ts`、`src/rendering/story-presenter.ts`）**：删除 `mapOverride` 与动态舞台分支；舞台一律从声明地图准备，走位仍保留运行时可达点兜底。
- **GM 完成任务（`src/debug/gm-actions.ts`）**：不再做地图覆盖，结算事件按自己写明的舞台播放；`firstStageMap` 兜底删除。
- **审计工具（`tools/audit-stage-maps.ts`、`tools/audit-stage-context.ts`）**：按剧本逐张输出缺失地图、越界/阻挡落位、不可达走位和事件候选地图，供迁移与回归核对。
- **测试与文档**：更新舞台、移动、提交、演员台账与任务跳转测试基线；同步 [story-and-quests.md](story-and-quests.md)、[debugging-and-diagnostics.md](debugging-and-diagnostics.md) 与 [audio-and-assets.md](audio-and-assets.md)。
- 验证：`npm run validate:content`、`npm run audit:stage-maps`、`npm run typecheck`、`npm run lint:code` 通过；剧情/GM/跳转/存档批量单测 770 条中 767 条通过，3 条为既有或环境失败（2 条 `story-director-core` 在 `473dd34b` 同样失败，1 条特效图集缺 `flash.png` 需先跑 `npm run atlas:effects`）。487 单任务 E2E 231 组中 224 组通过，仍有 7 组剧情链路失败：`native-group-101`（希恩迪交互资格）、`129/132/149`（雪原北十字路到西十字路的路障连通）、`158/175`（封印石房间往返）。这些是剧情连通与交互资格问题，不是舞台地图静态校验错误；后续按剧情顺序单独处理。

---

## [2026-12-06] fix | 调试完成任务覆盖区域结算事件并在无任务时跳到下一条主线

- **GM 完成任务（`src/debug/gm-actions.ts`）**：按事件脚本反查会结算目标任务的事件（quest、region、near、choice 等来源都算）；先按当前任务状态找，找不到再把任务推进到正常剧情会到达的就绪状态。区域事件不再因为玩家不在触发地图而漏掉。
- **状态页（`src/ui/panels/gm-panel.ts`）**：没有进行中任务但还有可接主线时，按钮改为“跳到下一个任务”，点击走现有剧情跳转流程，不再禁用后毫无反应。
- **回归测试（`tests/gm-complete-current-quest.test.ts`）**：新增“消失的艾尔凡”区域结算事件场景。用旧提交 `7df37f76` 复现时 `event-388` 状态是 `idle`；修复后为 `completed`，`quest-339` 完成并接取下一任务 `quest-415`。`tests/gm-quest-panel.test.ts` 增加无进行中任务时跳下一主线的用例。
- 验证：`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki` 通过；GM 动作与面板相关测试通过。

---

## [2026-12-06] fix | 调试完成任务走正常剧情的就绪事件

- **GM 完成任务（`src/debug/gm-actions.ts`）**：不再直接 `script-complete`。没有等待中的剧情战斗时，先把任务推进到正常剧情会到达的就绪状态（`completion: 'all'` 补齐目标并置 ready，其他任务走 `script-ready`），再交给剧情导演播放就绪事件；事件里的 `world`/`travel`/`flag` 命令会同步地图、人物和下一任务。找不到可接的就绪事件时才回退直接结算。
- **回归测试（`tests/gm-complete-current-quest.test.ts`）**：覆盖就绪事件完整播放、任务完成、下一任务接取和地图人物落地。
- 同步更新 [debugging-and-diagnostics.md](debugging-and-diagnostics.md) 的 `[完成任务]` 说明。
- 验证：`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki` 通过；GM 动作、剧情战斗结算、GM 任务面板相关 44 条单测通过。

---

## [2026-12-06] fix | 玩家任务日志恢复原单列表

- **玩家任务日志（`src/domain/quest-journal.ts`、`src/ui/panels/quest-panel.ts`）**：撤销主线/支线页签，恢复原来的单列表排序（主线在前、支线在后，各自按 `campaign.quests` 位置）；调试页的剧情事件顺序和主线/支线筛选保持不变。
- **文档**：更新 [story-and-quests.md](story-and-quests.md)，说明剧情事件顺序只用于 GM 任务目录。
- 验证：`npm run typecheck`；`tests/quest-journal.test.ts`、`tests/quest-panel-default.test.ts`、`tests/near-event-interaction.test.ts` 通过。

---

## [2026-12-06] fix | 调试任务按剧情事件排序并精简筛选

- **排序（`src/domain/quest-groups.ts`）**：不再用 `campaign.quests` 数组位置当剧情顺序，改为遍历 `campaign.events` 与 `scripts`，取任务第一次 `accept`（或引用）的事件下标；支线没有自己的事件时，退到 `availableWhen` 中剧情位置最晚的主线任务，再按数据顺序的前一个主线组兜底。结果按 `campaign` 对象缓存。
- **GM 任务页（`src/ui/panels/gm-panel-quests.ts`）**：只保留“主线 / 支线”两个筛选并放大到 116×46，打开时跟随当前任务所在类别；移除“全部”和“当前”。搜索框缩为 250px，placeholder 改为“搜索任务名”，搜索只匹配任务名，不再匹配任务组、描述或发布者。
- **文档**：同步更新 [story-and-quests.md](story-and-quests.md) 的排序契约与 GM 搜索/筛选说明。
- 验证：`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki` 通过；任务目录、任务日志、GM 任务面板、任务跳转相关单测 128 条通过。

---

## [2026-12-05] refactor | 任务组按解锁位置统一排序，任务日志拆分主线/支线

- **统一排序（`src/domain/quest-groups.ts`、`src/domain/quest-journal.ts`、`src/debug/quest-catalog.ts`）**：新增 `orderQuestGroups()`，主线取组内最早任务，支线取解锁它的主线任务；玩家任务日志与 GM 任务目录共用这份顺序，删除调试目录里重复的锚点与排序逻辑。
- **玩家日志（`src/ui/panels/quest-panel.ts`）**：左栏拆成“主线 / 支线”两个页签，标题带组数，默认打开含待交付组的一栏，两栏各自保留滚动位置。
- **GM 任务页（`src/ui/panels/gm-panel-quests.ts`）**：增加“全部 / 主线 / 支线”筛选与“当前”跳转；支线筛选下每行显示解锁锚点；搜索扩展到任务描述和发布者/交付人姓名。
- **内容（`public/content/campaign.json`）**：清理 23 个任务组和 4 个任务标题里的 `_战斗`、`_EP*`、`_BOSS战` 与韩文隐藏任务标记。
- 验证：`npm run typecheck`、`npm run validate:content`、`npm run lint:code` 通过；任务目录、任务日志、GM 任务面板、任务跳转相关单测通过。

---

## [2026-12-05] fix | 自动存档不再在切后台或竖屏时写入

- **挂起与回前台（`src/application/auto-save.ts`、`src/application/session-auto-save.ts`、`src/main.ts`）**：删除 `flushForBackground` 同步写盘；挂起时暂停自动存档器并取消待写与重试计时，回前台重新开始 5 分钟定时。切后台、切竖屏与 resize 不再写自动槽，也不再刷新 `savedAt`。
- **截图（`src/application/session-auto-save.ts`）**：自动存档只走 `writeAsync`，写盘前截当前画面，摘要不再携带上一张截图；同步写端口 `write` 随后台冲刷一起删除。
- **保留手动存档兜底**：挂起前仍先冲刷待提交的手动存档。
- 同步更新 [save-and-cloud.md](save-and-cloud.md) 与 `src/application/AGENTS.md`，测试改为覆盖暂停取消待写、回前台重新计时和战斗期禁写。

---

## [2026-12-05] refactor | 镜像朝向改为显式内容标记与实时演员状态

- **内容字段（`src/domain/content.ts`、`src/application/validation-primitives.ts`、`src/application/world-campaign-validation.ts`）**：新增 `ActorDefinition.sharedFacingArt`，显式声明四个朝向复用同一张贴图；`parseWorld` 校验它与东西向 `idle`/`walk` clip 一致。`public/content/world.json` 的 73 个同图演员补上标记。
- **渲染（`src/rendering/characters.ts`、`src/rendering/story-map-view.ts`、`src/scenes/story-stage-scene.ts`）**：`clipMirrored` 只读 `sharedFacingArt`，不再逐层比较素材；`CharacterVisual.entity` 直接引用舞台演员状态，`ensureActors` 复用旧人物时接管新放置并刷新镜像，删除 `syncCharacterFlip` 的副本同步路径。
- **回归测试**：`tests/story-pose-clip.test.ts` 覆盖镜像刷新读取实时放置；`tests/story-stage-isolation.test.ts` 覆盖舞台复用已画人物时的镜像同步。
- 同步更新 [story-and-quests.md](story-and-quests.md) 的镜像契约。

---

## [2026-12-05] update | 龙枪武士取消 debugOnly 并补齐长枪武器线

- `public/content/story-classes.json` 移除龙枪武士的 `debugOnly`，普通模式选职页现在显示 7 个正式职业。
- `tools/build-spear-class.ts` 同步移除生成条目里的 `debugOnly`，避免 `npm run spear:build` 重新写回。
- 长枪武器线补齐到 14 把，覆盖 1 到 105 级；标准档取同等级双手武器的 86.6%，9 把进商店，龙牙与破天走唯一掉落，深渊与苍龙走史诗掉落。龙牙长枪品级修正为 51 到 105，外观统一复用 `spear-style-1`。
- 选职页在 7 个职业时启用原本的对称扩宽留白，常量从 `DEBUG_SIDE_PADDING` 改为 `WIDE_SIDE_PADDING`；`parseStoryClasses` 的正式职业数量校验从“恰好 6 个”放宽为“至少 6 个”，保留未来调试职业的扩展口。
- 同步重建长枪图标与衣柜部件，更新商店、掉落、`tests/spear-class-integration.test.ts`、`tests/scene-input-routing.test.ts`、`tests/story-class.test.ts`、`tests/content-build-smoke.mjs` 与角色数值文档。

---

## [2026-12-05] update | 新增龙枪武士数值审计与输出定位

- 新增 [lancer-balance.md](lancer-balance.md)，把龙枪武士的初始五维、自由加点、长枪折算、普攻三段、6 个输出主动、3 个自增益、6 个被动、技能点阶梯与 105 级推演汇总到一页。
- 核对出两个内容级问题：长枪只有 `basic-spear` 与 `dragon-fang-spear` 两把且均未进入商店/掉落/剧情获取；龙牙长枪的 15 档品级攻击比例与 1 级红缨铁枪逐项相同，30 级武器的品级区间应为约 59 到 121，而不是 9 到 332。
- 核对出两个数值级问题：5 个输出主动冷却在 5.4 秒以上，缺 3.6 到 4.0 秒单体填充；穿甲枪劲满级每次命中 17.9% 触发 3.66 秒全破防，覆盖率约 75% 到 90%，且与狂龙穿心破共用 `armor-break` 键，后者面板破甲会被前者的高优先级覆盖。
- 更新 [index.md](index.md) 的任务路由与子系统总表。

---

## [2026-11-30] ingest | 按 Karpathy LLM Wiki 架构完成全仓文档与 AGENTS.md 编译重组

- **清理过时草案与重复静态清单**：
  - 移除已过时的 11 月 15 日「当前不实施」草案 `spear-class-design.md`（实际调试职业「龙枪武士」已上线并沉淀至 `character-animation-craft` 技能）及一次性裁剪坐标记录 `portrait-assets.md`；
  - 移除大篇幅抄录 `items.json` / `drops.json` 受校验数据的 `story-equipment.md` 与 `original-paid-items.md`，将其中的保留掉落、常备药水放行、配方书任务奖励、被封印技能书、6 项免费化服务及剧情专属装备拦截/退役表规则完整编译入 [items-and-economy.md](items-and-economy.md)；
  - 合并高度重叠的 `architecture.md` + `module-guide.md` + `ui-architecture.md` 以及 `endpoints.md` + `deployment.md`，消除旧文档中「本地存档写 `localStorage`」「支线全流程未进自动门禁」及 `StoryUI` 段落错挂标题等陈腐矛盾。
- **建立 11 篇正交 Wiki 概念页与全局目录**：
  - 新增全局导航中枢 [index.md](index.md) 与本日志 `log.md`；
  - 统一顶层 YAML Frontmatter（`type`、`title`、`updated`、`sources`、`related`），补齐此前缺失的独立战斗与 AI 概念页 [combat-and-ai.md](combat-and-ai.md)，形成架构、剧情任务、战斗 AI、物品经济、界面渲染、音频资产、存档云同步、端口部署、安卓热更、调试诊断与补丁治理 11 篇无重叠页面。
- **全仓 20 个 `AGENTS.md` 护栏瘦身与 Schema 化**：
  - 根 [AGENTS.md](../AGENTS.md) 写入 LLM Wiki 三层分工与 `Query / Ingest / Lint` 协议；
  - 19 个子目录 `AGENTS.md` 清理按时间堆砌的单次修 Bug 流水账，统一收敛为「目录定位 + 文件职责 + 红线不变量 + 关联 Wiki 与验证命令」，将深层跨模块原理上收至对应 Wiki 页并建立双向链接。
- **落地自动化巡检门禁**：
  - 新增零依赖校验脚本 `tools/lint-wiki.ts`（`npm run lint:wiki`）与单测 `tests/wiki-lint.test.ts`，自动核验 Frontmatter、源码路径存活、零孤儿页、全仓相对链接与 `CLAUDE.md` 符号链接。

---

## [2026-11-30] lint | 对照全仓源码、构建脚本与内容配置完成逐行取证纠偏

- **架构、剧情与战斗页修正**：
  - 修正 [architecture.md](architecture.md) 与 [src/AGENTS.md](../src/AGENTS.md) 中的 `rendering/` → `ui/` 例外路径（`ui/item-name-color.ts` + `ui/dom/dom-ui.ts`）、`scenes/` 零 Phaser 协作者数量（7 个含 `interaction-index.ts`）、`attachGmSessionBridge` 装配归属、`Session.atomic` 与两阶段 `applyStoryCommands` 边界、`RecoveryItems` 独立毫秒时钟及 `PartyRoster`/`StoryWorldState` 类名；
  - 修正 [story-and-quests.md](story-and-quests.md) 中的 `'event'` 触发源、`ActorRef` 字段（`entityId` 与可选 `encounterId`）、`chests.ts` / `navigation.ts` / `story-commit.ts` 模块归属与 24px/32px/8px/48px 交互距离判定顺序；
  - 修正 [combat-and-ai.md](combat-and-ai.md) 中的 `basic-attack.ts`/`combat-targeting.ts`/`target-charge.ts`/`rear-teleport.ts`/`world-enemies.ts`/`combat-skill-assets.ts` 模块与 `CombatSkillAssetManager.scheduleRefresh()` 方法归属、8px 网格流场（16px 分桶）、龙枪技能阶梯及挑战模式开放范围。
- **物品、界面渲染与音频构建页修正**：
  - 修正 [items-and-economy.md](items-and-economy.md) 中 `storyEquipment` 仅限 `equip` + `unequip-destroy`（严禁 `item-give`）、18 个 `threat: "normal"` 的 `paidDropEligible` 小首领、`slot === 0` 保留最高品质装备与退役表范围；
  - 修正 [ui-and-rendering.md](ui-and-rendering.md) 中 `memberArt` 归属（`domain/menu-panels.ts`）、`portraitFit` 函数名与默认 `anchorY = 0.5`、`ui/dom/` 依赖顶层纯视口/字样定义，并移除已迁移为纯 DOM 裁剪的 WebGL 滚动遮罩旧表述；
  - 修正 [audio-and-assets.md](audio-and-assets.md) 中菜单图标数量（325 物品 + 105 技能 + 24 组队 = 454 项）与跨图预取判定（`!stage.mapFromWorld` + `nextStoryMap`）。
- **存档、运维、Android、诊断与目录护栏对齐**：
  - 修正 [android-and-update.md](android-and-update.md) 中的 APK 验证路径（`Inotia-4-2.0.0.apk`）、`AGP 9.4.0` 与 `targetSdk 34`；
  - 修正 [save-and-cloud.md](save-and-cloud.md)、[deployment-and-endpoints.md](deployment-and-endpoints.md)、[debugging-and-diagnostics.md](debugging-and-diagnostics.md) 及局部 `AGENTS.md` 中的不可读槽底图与 `localStorage` 降级路径、`npm run deploy` 实测路径、`setAutomaticEventFilter` 清理时序、GM 预算/复活条件、诊断心跳/Native 3 条批次及 `src/domain/AGENTS.md` 全文件覆盖清单。

---

## [2026-11-30] update | 补齐原版地图环境雾与光影（天气层）子系统

- **领域与内容契约**：在 `src/domain/content.ts` 增加语义化 `WeatherKind`、`MapWeatherPlacement` 与可选 `WorldMap.weather`，导入原版 129 张地图共 465 处摆放并接入 `content-validation.ts` 校验；新增零 Phaser 的 `src/domain/weather.ts` 承接原版漂移方向、速率（`1000/120 px/s`）与 `[-50, mapWidth + 50]` 绕回规则。
- **程序化纹理与渲染集成**：新增 `src/rendering/weather-textures.ts` 与 `src/rendering/map-weather.ts`，用纯代码合成 6 种天气 `CanvasTexture` 并以 `MAP_WEATHER_DEPTH = 10000.5` 接入 `WorldScene` 与 `StoryStageScene`；同步更新 `displaySettings.weather` 与「环境设置 → 天气效果」开关，以及 [ui-and-rendering.md](ui-and-rendering.md)、[src/domain/AGENTS.md](../src/domain/AGENTS.md) 与 [src/rendering/AGENTS.md](../src/rendering/AGENTS.md)。

---

## [2026-11-30] update | 精简大目录 AGENTS.md、沉淀 Phaser 4.2.1 引擎坑并加固 lint:wiki 门禁

- **消除易漂移工程计数与笔误**：修正 [index.md](index.md) 中 `WorldScene` 协作者个数偏差，清理 `docs/index.md`、[AGENTS.md](../AGENTS.md)、[architecture.md](architecture.md) 与 `README*.md` 中随增删变化的页面数/护栏数/技能数表述（保留游戏与协议不变量数字）。
- **大目录护栏瘦身与单行红线拆分**：将 `src/`、`src/domain/`、`src/application/`、`src/rendering/`、`src/scenes/`、`src/ui/`、`src/ui/dom/`、`src/ui/panels/`、`tools/` 的 `AGENTS.md` 从逐一抄录几十个文件名收敛为「职责分组 + 核心入口/前缀」，并把每条红线拆成独立短句。
- **沉淀 Phaser 4.2.1 已知引擎坑**：在 [patches.md](patches.md) 补录 `P-002`（`WebGLRenderer.addBlendMode` 返回值 off-by-one 绕过）并新增 5 条已证实的 Phaser 4.2.1 行为陷阱速查表。
- **加固 `lint:wiki` 并接入发版/部署门禁**：[lint-wiki.ts](../tools/lint-wiki.ts) 新增正文行内代码路径校验、`npm run` 脚本名校验、子目录护栏 `docs/` 双向互链与行数上限（根 ≤ 220、子目录 ≤ 60）；将 `lintWiki` 接入 `tools/deploy.ts` 与 `package.json` 的 `release:story`，并补齐 [wiki-lint.test.ts](../tests/wiki-lint.test.ts) 回归用例。

---

## [2026-11-30] update | 重写检查点记录与原子重建恢复管线

- **统一检查点与读档恢复架构**：在 `src/domain/session-checkpoint.ts`、`src/application/saved-game.ts` 与 `src/session-lifecycle.ts` 将死亡回检查点统一收敛至「隔离候选会话校验与预加载 → 停旧舞台/世界场景 → 洁净重建 `WorldScene`」原子流水线，移除死代码 `SessionCheckpoint.restore()` 与 `CheckpointLocation`，统一采用 v3 持久快照并保留同职业资产缓存与已拔出远古武器进度。
- **统一记录入口与多处边界修复**：`WorldScene.captureCheckpoint()` 收拢压测/调试跳转/演出中/挂起遭遇/战斗活跃守卫并补齐 60 秒脱战安全健康巡检与手动存档/治疗/任务完成更新；同步修复 `StoryDirector` 演出中误抓检查点与恢复后假挂起投影、`AutoSaver.watchQuests` 与 `noticeQuestChanges` 忽略 `restorationVersion`、`WorldCombat` 同图恢复伙伴引用错位与技能冷却被误清、以及阵亡读档页键盘锁死问题，更新 [save-and-cloud.md](save-and-cloud.md)、[combat-and-ai.md](combat-and-ai.md) 与 [architecture.md](architecture.md)。

---

## [2026-12-02] refactor | 引入分层模式解耦、落地 AST 代码门禁并精简历史注释

- **AST 门禁、工具类型检查与边界清理**：
  - 新增 `tsconfig.tools.json`（`npm run typecheck:tools`）与 `tools/lint-code.ts`（`npm run lint:code` + `tests/code-lint.test.ts`），对 `src/` 与 `tools/` 强制检查显式 `any`、裸空 `catch {}`、陈腐 `work/` 引用、非可擦除 TS 语法、单文件 `<= 900` 行及单函数 `<= 200` 行；清零全部函数行数旧欠债，文件欠债表仅保留 `src/domain/session.ts` 紧缩上线。
  - 引入 `src/domain/domain-diagnostics.ts`（诊断端口从 `main.ts` 注入 `domain/`，移除领域层对 `globalThis`/`console` 直接依赖）、`src/application/device-storage.ts`（统一本机偏好存储读取）、`src/application/ui-common-assets.ts`（统一 UI 通用图集键并消除界面层逆向 Phaser 引用），并将 `src/domain/effect-colors.ts` 下沉回 `domain/`，彻底打破跨层反向依赖并清理死导出与显式 `any`。
- **超大模块按职责与模式拆分**：
  - **会话与校验层**：`session-lifecycle.ts` 拆出 `session-handover.ts`、`pressure-lifecycle.ts` 与 `session-lifecycle-types.ts`；`content-validation.ts` 按领域拆出 `validation-primitives.ts`、`battle-schema-validation.ts`、`battle-validation.ts`、`item-catalog-validation.ts`、`ui-skin-validation.ts` 与 `world-campaign-validation.ts`；`story-performance-validation.ts` 提炼颗粒化校验辅助函数。
  - **规则与场景协作者**：`CombatSettlementEngine` 拆出 `combat-hit-settlement.ts`、`combat-skill-settlement.ts` 与 `combat-settlement-types.ts`；`StoryDirector` 拆出 `story-event-watcher.ts`、`story-presentation-driver.ts` 与 `story-npc-interactions.ts`；`WorldCombat` 拆分为 `world-combat-{actions,defeat,diagnostics,enemies,host,party,settlement-wiring,snapshot,types}.ts`；`WorldScene` 拆出 `world-entry.ts`、`world-interactions.ts`、`world-checkpoint.ts`、`world-story-projection.ts` 与 `world-collaborators.ts`。
  - **表现、界面与调试层**：`story-presenter.ts` 抽离宿主契约至 `story-presenter-types.ts`；`story-ui.ts` 拆出 `story-ui-{pages,overlays,input}.ts`；`title-menu-controller.ts` 拆出 `title-cloud-controller.ts` 与 `title-changelog-view.ts`；`shop-panel.ts` 拆出 `shop-trade-modal.ts`；`gm-panel.ts` 拆出 `gm-panel-quests.ts`；`quest-jump-derivation.ts` 拆出 `quest-jump-index.ts`、`quest-jump-replay.ts` 与 `quest-jump-visibility.ts`；`gm-actions.ts` 与 `quest-book.ts`、`pressure-debug-panel.ts` 完成指令分组拆分，并统一清理全仓冗余与历史反编译注释。
- **文档与护栏同步**：更新 [architecture.md](architecture.md)、[combat-and-ai.md](combat-and-ai.md)、[story-and-quests.md](story-and-quests.md)、[ui-and-rendering.md](ui-and-rendering.md)、[debugging-and-diagnostics.md](debugging-and-diagnostics.md)、[index.md](index.md) 及对应 `AGENTS.md`（同步移除 `src/rendering/AGENTS.md` 中的已迁出模块）。

---

## [2026-12-02] refactor | 设计模式驱动的全仓架构优化、门禁升级与工具链类型化

- **门禁与发版守卫强化**：`tests/domain-dag-and-session-collaborators.test.ts` 升级为单一 AST 导入图 Tarjan SCC 检测并收口全部根协调器与跨层边；`tools/lint-code.ts` 新增 `no-ts-suppression`、`no-direct-web-storage`、`no-inline-import-type` 与 `max-cyclomatic-complexity`（默认上限 65 + 6 项遗留棘轮），彻底清零 `FILE_LINE_RATCHET` 并将 `lint:code` 与 `typecheck:tools` 接入 `deploy` 与 `release:story`。
- **真正的状态所有权下沉（Mediator / DIP / Composite / Memento）**：
  - `Session` 拆出 `session-transactions.ts`（备忘录 + 工作单元事务协调）与 `session-state-snapshot.ts`（版本化快照捕获与恢复），本体降至 874 行；
  - `WorldCombat` 剥离约 38 个共享代理字段，状态按领域真正归属 `enemies`/`party`/`defeats`/`actions` 四窄端口及 `snapshot`，纯剧情禁区几何判定下沉至 `domain/party-placement.ts`；
  - `StoryUI` 引入 `story-ui-registry.ts`（`StoryUiPageRegistry` + `StoryUiSurfaces`）并将弹层/提示/滚动状态收入 `StoryUiOverlayController`，同时合并 3 处 `measureCanvas` 测宽与 3 处 `pushDescriptionText` 重复实现；
  - `StoryApp` 改为 `catalogs`/`shell`/`activeSession` 分阶段托管容器（清零 18 处 `!:`），`gm-session-bridge.ts` 迁回根装配层使 `application/ -> debug/` 运行时依赖归零，新建 `src/rendering/phaser-internals.ts` 适配器清零渲染层 16 处 `as unknown as` 强转与 3 处重复失效帧检查。
- **高复杂度热点拆解与工具链规范统一**：`skill-reactions.ts`、`drops.ts`、`combat-snapshot.ts`、`enemy-ai.ts` 与 `story-presenter.ts`（拆出 `story-presenter-actions.ts`）完成组合校验器与策略分发重构；6 个离线 CLI 脚本（`build`/`validate-content`/`patch-phaser`/`diagnostics-report`/`build-apk`/`verify-apk`）迁为严格 `.ts`；新增 `.editorconfig` 并经 AST 同构校验统一格式化 165 个紧凑/混合格式模块，同步刷新所有受影响 Wiki 概念页与 `AGENTS.md`。

---

## [2026-12-02] update | 修复手动存档静默丢档、IndexedDB 后台断连与多标签页镜像过期

- **手动存档确认即承诺与后台保底冲刷**：`SavePage` 拆离 `uiSerial` 与 `pendingSave` 提交状态并新增 `isSaving`、`flushPendingSave()` 与 `save` / `save-error` 诊断埋点，等待下一帧缩略图与落盘期间屏蔽 `Esc` 关菜单并保护可见性，关页/切页/切后台/`pagehide` 时以 `latestSaveThumbnail` 兜底立即转入写盘队列（菜单已关则走 `GameUI.showInstant` 反馈并继续更新 `saveSlot` 与检查点）。
- **IndexedDB 断连自愈与跨标签页同步**：`IndexedDbSaveStorage` 放宽建库超时至 8 秒、新增 10 秒事务超时与可恢复断连错误（`UnknownError`/`AbortError`/`InvalidStateError`/`TransactionInactiveError`/`TimeoutError`）自动重连重试，并新增 `SaveStorage.refresh()` / `SaveSlots.refresh()` / `subscribe()` + `BroadcastChannel` 跨标签页同步（保留搬迁失败的旧 `localStorage` 存档并在外部变化时自动重绘已打开的存/读档页），接入前台恢复、开存/读档页、读档与云备份/恢复前刷新；同步修复标题页删除弹窗暂停锁死、检查点致命错误页强制退回主菜单、标题页读档刷新与开新档竞态、后台跳过自动存档误清去抖定时及改名落盘中切后台丢失回调，更新 [save-and-cloud.md](save-and-cloud.md)。

---

## [2026-12-02] ingest | 编译角色战斗数值与成长装备经济数值两篇专题 Wiki 页

- **补齐单场战斗数值公式概念页**：新增 [character-and-combat-numbers.md](character-and-combat-numbers.md)，集中整理 60ms 逻辑帧与千分比/骰面约定、7 职业初始五维与主手武器折算系数、角色面板全套派生公式与上下限、物理/魔法 `0..999` 分段命中与 5 步减伤暴击乘区、双持副手换算、攻速/移速/冷却/耗蓝、1860ms 资源恢复脉冲、6 阶普攻附加触发链、异常状态帧龄、召唤物两套寿命截断及敌方仇恨账本公式。
- **补齐养成、强化与经济恢复数值概念页**：新增 [progression-and-economy-numbers.md](progression-and-economy-numbers.md)，集中整理 1–105 级升级经验曲线（含 100 级陡增墙）与候补/上阵经验分配、怪物精英与队伍人数缩放及等级差经验、15 种招募纹章权重与 6 职业 `Nd4`/`Nd5` 属性骰面、24 项佣兵团组队技能速查表（名册全员生效且不叠加）、15 档品级与万分比温和保底步长、卷轴强化加成与二段跳级概率表、混沌/深渊混沌加工与远古拔剑检定，以及铜币定价回收价、药水/复活卷轴/魔法药丸与 5 档恢复泉水/旅馆/治疗师报价。
- **路由与互链同步**：在 [index.md](index.md) 注册快速查询路由与子系统索引，并在 [combat-and-ai.md](combat-and-ai.md)、[items-and-economy.md](items-and-economy.md) 与 [src/domain/AGENTS.md](../src/domain/AGENTS.md) 建立双向互链。

---

## [2026-12-02] update | 重塑小队仇恨账本、抬分强制嘲讽、追击动态转火与 AI 嘲讽纪律

- **职业姿态倍率与账本折旧（`combat-threat.ts`、`combat-actor-stats.ts`、`combat-conditions.ts`）**：引入职业基础仇恨倍率（黑骑 `1600‰`、狂战/龙枪 `1300‰`、祭司 `1000‰`、忍者 `800‰`、猎手/黑魔导 `700‰`）与副手真盾 `+500‰`、板甲 `+200‰`、自身坦克防御姿态 `+400‰` 加成（`黑暗的守护者` 与 `圣徒之牺牲` 仅对施法者本人计入姿态加成，`>= 1500‰` 识别为坦克职责 `isTankRole`）；远程折算距离收紧至 `6` 格（`48px`），补齐治疗（`25%/18%`）与直接状态（`12×等级`）仇恨量纲，并在每 `1860ms` 资源脉冲对视距内正数仇恨做 `×88%` 温和折旧（保底 `1` 点不误脱战）。
- **抬分强制嘲讽、追击转火、复活清表与 AI 纪律（`combat-threat-system.ts`、`enemy-ai.ts`、`party-tactics.ts`、`world-combat-defeat.ts`）**：`taunt` 无视旧嘲讽门将施法者仇恨抬升至最高竞争者 `120% + 2×普攻缓冲`，并在嘲讽者存活未隐身的 `taunted` 期间（`lastActiveFrame = 60 / 35`）强制锁定目标（嘲讽者阵亡/潜行立即释放仇恨门控）；`EnemyController` 在追击途中支持有效硬嘲讽下一帧（`60ms`）立即回头与每 `300ms` 仇恨超车转火，当前目标倒地且仍有其他合法目标时直接交接而不清表，`reviveMember` 救起阵亡队友时同步清空其生前残留仇恨；取消召唤物无条件 `120%` 入场强抢（改为仅在非坦克主人被追击时护主，主坦持怪时抑制驯兽普攻挑衅与地狱之兵吼叫抢怪），约束非坦克 AI 禁放嘲讽技、副坦绝不抢主坦仇恨，同时保留 AI 主坦扛怪期间正常释放破甲/减益/群伤复合嘲讽技。同步更新 [character-and-combat-numbers.md](character-and-combat-numbers.md) 与 [combat-and-ai.md](combat-and-ai.md)。

---

## [2026-12-02] update | 建立统一地面攻击视线阻挡体系，根除跨高差崖壁与机关穿墙攻击

- **零分配地形与静态机关攻击视线（`src/domain/navigation.ts`、`src/domain/navigation-world.ts`）**：新增 `segmentBlockedByTerrain`（二维瓦片格精确步进 + `# .` / `. #` 对角线阶梯崖壁夹角拦截）与 `segmentBlockedByBox`（启用态静态中立 `content` 机关包围盒线段裁剪），在 `NavigationWorld.hasLineOfAttack` 统一判定地面脚底攻击视线，忽略敌我战斗单位与可破坏物，彻底解决盘山折返地形（`sameTerrainRegion` 为真但隔崖相邻）的隔山互打。
- **全链路命中、范围、位移与 AI 寻路收口（`src/domain/combat.ts`、`src/domain/combat-targeting.ts`、`src/domain/combat-hit-settlement.ts`、`src/domain/enemy-ai.ts`、`src/domain/party-ai.ts`、`src/domain/party-tactics.ts`、`src/domain/friendly-summon-ai.ts`）**：将 `hasLineOfAttack` 接入敌我普攻选敌、近战出手帧、追踪弹道抵达复核、敌对 `target-area`/圆形/直线/扇形/十字/前方圆范围结算、目标溅射与熔甲反伤溅射，以及 `rearLanding` 薄墙防穿墙瞬移；受控角色对受阻目标请求动作立即取消直线接近防止摇杆卡墙；常规主动怪感知及怪物/伙伴/召唤物 A\* `isGoal` 均要求射程与攻击视线同时满足，确保远程单位绕过短墙与盘山拐角后再停步出手。新增 `tests/combat-line-of-attack.test.ts` 并同步更新 [combat-and-ai.md](combat-and-ai.md)。

---

## [2026-12-02] update | 补齐原版纸娃娃剧情姿态（`wardrobe.storyPoses`）并修复演出装扮回退

- **衣柜内容契约与全部件覆盖（`public/content/wardrobe.json`、`public/assets/wardrobe/parts-1.png`、`domain/wardrobe.ts`、`item-catalog-validation.ts`）**：从原版 `i_player` 导出全部 11 类四向人形剧情姿态（44 个动作映射、新增 33 条帧序列与 `lie-side` 6×4 辅助图块 `cast-prop-2`）写入 `wardrobe.storyPoses` 并纳入 `parseWardrobe` 校验。
- **阻断隐式裸装回退与舞台按需单条补合（`outfit-pool.ts`、`wardrobe.ts`、`appearance-ownership.ts`、`story-stage-scene.ts`、`story-presenter.ts`）**：`OutfitPool` 合成穿戴外观时从 `base.clips` 剥离 `storyPoses` 静态原图（局部 `clipNames` 外观仅保留请求剪辑），杜绝播放未合动作时切回初始无装扮序列图；`StoryStageScene` 在 `showStage`、`refreshActorAppearance` 与 `prepareActorClip`（承接 `pose` 及保持姿态 `face` 转向）中按实时穿戴单条补合所需剧情姿态并经 `mergeAppearances` 组合不可变外观，保持日常战斗零额外显存占用并兼容 WebGL 上下文恢复。同步更新 [ui-and-rendering.md](ui-and-rendering.md) 与 [story-and-quests.md](story-and-quests.md)。

---

## [2026-12-02] update | 收紧攻击视线边界对称、发射起点复核与固定单位转火

- **贴墙平行射击与亚阈值穿格（`src/domain/navigation.ts`）**：`segmentBlockedByTerrain` 仅在起终点落在同一条格边时启用贴缝放行；起点与终点被亚阈值抖动分到缝两侧时按普通格步进检查，保留贴墙平行射击同时拦下斜擦薄墙的漏判。
- **静态机关分类与飞弹发射起点（`src/domain/navigation.ts`、`navigation-world.ts`、`movement-world.ts`、`combat.ts`、`combat-action-dispatcher.ts`、`combat-hit-settlement.ts`、`combat-unit-execution.ts`）**：新增 `actorBlocksLineOfAttack`，只让门、栅栏、路障、巨石、蛛网与未开宝箱等静态机关挡线，人物 NPC、泉水与地面开关放行；普攻与技能 `units` 记录出手瞬间 `launchOrigin`，目标躲入掩体后零伤害零受击特效，射手射后退入掩体仍正常命中，`stationary` / `position` 地面效果在落点按径向视线结算；纯召唤技不受目标视线阻挡，手动锁定的受阻目标不被静默改打，受阻接近用帧计数防止原地无限追击。
- **固定单位、伙伴与寻路（`enemy-ai.ts`、`party-ai.ts`、`party-tactics.ts`、`friendly-summon-ai.ts`、`flow-field.ts`、`target-charge.ts`、`skill-action.ts`）**：不可移动首领与定身伙伴在主仇恨目标进掩体时保留仇恨账本并转打可命中的次威胁（硬嘲讽期间保持嘲讽目标）；流场 0 距离种子环要求对目标具备 `hasLineOfAttack`，侧翼锚点追加精确末航点并用 0.5px 末航点保护避免墙角死锁；冲锋落点必须对目标可命中，队友增益按受术者自身视线评估，治疗不再要求施法者与敌人有视线。扩展 `tests/combat-line-of-attack.test.ts` 覆盖并同步 [combat-and-ai.md](combat-and-ai.md)。

---

## [2026-12-03] update | 舞台中段入队队员补合成实时外观

- **中段入队外观（`src/rendering/story-presenter.ts`、`src/scenes/story-stage-scene.ts`）**：`StoryPresenter.execute` 在每次非跳过动作前检查尚未合成外观的队员，经 `StoryStageScene.refreshPendingMemberAppearances` 复用 `refreshActorAppearance` 按当前穿戴补合成并替换裸装 `CharacterVisual`；新增剧情衣柜测试覆盖开场未入队、入队后第一次姿态即恢复面具与纸娃娃装扮。同步更新 [story-and-quests.md](story-and-quests.md) 与 [ui-and-rendering.md](ui-and-rendering.md)。

---

## [2026-12-03] update | 攻击视线屏障改为内容显式标记

- **去掉按实体 id 猜语义（`src/domain/navigation.ts`、`src/domain/content.ts`、`src/application/validation-primitives.ts`、`public/content/world.json`）**：`actorBlocksLineOfAttack` 不再用门/栅栏/巨石等 id 正则和 `enemy-`/`box-` 前缀推断，演员定义新增可选布尔字段 `lineOfAttackBarrier`，由内容为 62 个静态机关显式标记；校验器接受该字段，视线判定与原行为逐 id 等价。同步更新 [combat-and-ai.md](combat-and-ai.md)。

---

## [2026-12-03] update | 拆分 487 任务 E2E 为两条独立命令

- `tests/quest-e2e-campaign.test.ts` 拆为 `quest-e2e-quests.test.ts`（487 任务逐一独立闭环）与 `quest-e2e-continuous.test.ts`（一镜到底连续通关）。
- `tools/test.ts --all` 默认排除两条 487 E2E；新增 `npm run test:e2e:quests` 与 `npm run test:e2e:continuous`，`npm run audit:story:full` 串行调用两者。
- 同步更新 `tests/AGENTS.md`、根 `AGENTS.md`（`CLAUDE.md` 软链）与 [story-and-quests.md](story-and-quests.md) 的源锚点和命令。

---

## [2026-12-03] refactor | 场景演员身份统一为 ActorRef，authority 只在内容编译期解析

- **身份单源（`src/domain/actor-ref.ts`、`scene-snapshot.ts`、`scene-plan.ts`、`scene-delta.ts`、`actor-census.ts`）**：场景演员直接保存 `ref`，非 `world` 身份的写回目标另存 `placement`；计划/差量直接读 `ref`，重复检测按 `world`/`placement` 或 `ref` 计算占用键，删除运行时 `actorRefFromState` 适配器。
- **authority 编译期固化（`src/application/world-campaign-validation.ts`、`placement-authority.ts`、`domain/story-{world,commit,scene}.ts`、`scene-visit.ts`）**：`parseCampaign()` 为 `world`、`world-object`（含 `parallel` 嵌套）与舞台 cast 一次性写入 authority；运行时只读字段，不再按 ID 前缀兜底。
- **存档形状**：演员身份统一为 `ActorRef`；存档格式保持 1，版本号不区分形状，不写迁移代码。同步更新 [story-and-quests.md](story-and-quests.md) 与 [save-and-cloud.md](save-and-cloud.md)。

---

## [2026-12-03] update | 收口背包回滚通道并拆分敌人名册坐标

- **背包回滚闭包（`src/domain/bag.ts`、`session-state-snapshot.ts`、`session-transactions.ts`、`session.ts`）**：删除 `Bag.restoreUnchecked` 与会话级 `restoreUnchecked`；事务基线和读档失败回滚改为捕获闭包，只能原样回放已校验状态。相关测试改走 `restoreState` 并新增回滚可重复调用用例。
- **敌人名册坐标所有权（`battle.ts`、`enemy-roster.ts`、`world-combat-enemies.ts`、`world-combat-snapshot.ts`、`scene-visit.ts`）**：`PlacedEnemy` 改为只持有 `spawn` 落位点，删除 `moveEnemy` 与快照覆盖循环；捕获经 `positionOf` 读取实时坐标，存档 `x/y` 恢复时成为落位点。存档 JSON 形状不变。同步更新 [combat-and-ai.md](combat-and-ai.md) 与 [save-and-cloud.md](save-and-cloud.md)。

---

## [2026-12-03] fix | 云存档版本回退到 1 并修复状态行截断

- **存档格式（`src/domain/save-game.ts`）**：开发阶段 `SAVE_FORMAT` 回退为 1；演员仍按当前 `ref`/`placement` 形状读写，缺 `ref` 的旧记录由候选读档校验拒绝，版本号不再区分形状。
- **云存档数据**：`.cloud-save` 的 11 个槽位外层与内部版本都已是 1、内容已是当前形状，逐槽通过 `prepareSavedGame` 校验，无需改写文件。
- **云页状态行（`src/ui/cloud-save-layout.ts`、`src/ui/panels/cloud-save-panel.ts`、`src/ui/title-cloud-controller.ts`）**：失败原因按相同文案分组、连续槽位压成区间；状态行按滚动区视口高度展开并自动滚到可见位置，避免最后一行被裁掉一半。
- 同步更新 [save-and-cloud.md](save-and-cloud.md) 与 [index.md](index.md)。

---

## [2026-12-04] update | 状态上报迁至主菜单系统页并对所有玩家开放

- **共享状态上报模块（`src/application/status-report.ts`、`src/debug/gm-actions.ts`、`src/gm-session-bridge.ts`、`src/app.ts`、`src/application/ports.ts`）**：抽离状态摘要构建、11,000 字符预算裁剪与诊断端点上报逻辑，支持 `player-state`（不含 `gm` 字段）与 `gm-state`（含 GM 操作记录）。会话桥接始终挂载 `app.reportStatus`，退出或清理会话时清空。
- **界面调整（`src/ui/system-page.ts`、`src/ui/panels/gm-panel.ts`）**：主菜单「系统」页新增「上报当前状态」（带单飞锁、防跨会话迟到提示，经 `GameUI.showInstant` 反馈）；GM 调试状态页移除重复的「上报当前状态」与「脱困」按钮，将「立刻完成当前任务」「穿墙」「2倍速度」上移至 `y = 180`（控制台仍保留 `gm.report()` / `gm.rescue()`）。
- 同步更新 [debugging-and-diagnostics.md](debugging-and-diagnostics.md)、[ui-and-rendering.md](ui-and-rendering.md) 与 `src/application/AGENTS.md`。

---

## [2026-12-04] update | 把重复的文档规则收进 lint-code 并压缩根护栏

- `tools/lint-code.ts` 新增 `no-blocking-toast`、`no-feedback-text`、`no-hardcoded-service-url`、`no-direct-scene-load`、`no-nested-test-file`；`tests/*.test.ts` 现在也检查非可擦除语法。`tests/code-lint.test.ts` 补齐对应断言。
- 根 `AGENTS.md` 从 16.6 KB 压到 8.0 KB：删除与 `package.json` 重复的命令总表、与目录结构重复的文件说明，以及已由 `tests/domain-dag-and-session-collaborators.test.ts` 和 `tools/lint-code.ts` 强制的规则复述。
- 各目录 `AGENTS.md` 把已被测试或门禁强制的红线改成一行指针，只保留机器无法表达的时序、所有权与业务契约。
- 一次性排查报告移出 `docs/`，避免破坏 Wiki frontmatter 与索引约束。

---

## [2026-12-04] fix | 补 Phaser 4.2.1 Container 移除子对象时解绑销毁监听（P-004）

- **运行时补丁（`tools/patch-phaser.ts`）**：新增 P-004 幂等块，把 `Container.removeHandler` 中错误的 `off(Events.DESTROY, this.remove, this)` 改为解绑 `addHandler` 实际注册的 `onChildDestroyed`，修复对象池命中特效每回收一次就泄漏一个敌人容器监听的问题。
- **回归测试（`tests/phaser-container.test.ts`）**：从 dist 截取 `removeHandler`，用 `eventemitter3` 复现 `once('destroy', onChildDestroyed, parent)` 注册后调用移除，断言 `listenerCount` 归零；并断言重复执行补丁脚本后 bundle 不变。
- 同步更新 [patches.md](patches.md) 的 P-004 台账与 [ui-and-rendering.md](ui-and-rendering.md) 的对象池说明。

---

## [2026-12-04] fix | 删除两条未实现卷轴并保持存档格式

- **内容（`public/content/items.json`、`drops.json`）**：删除“潜力提升卷轴”“经验增幅卷轴”及对应的 `reservedItems`、`reservedDrops.entries` 条目；保留道具 219 条、保留掉落 234 条。
- **存档格式（`src/domain/save-game.ts`）**：保持 `SAVE_FORMAT=1` 以兼容现有云存档，不升版本；现有云档不含被删卷轴引用。
- 同步更新 [items-and-economy.md](items-and-economy.md)、[save-and-cloud.md](save-and-cloud.md)、[index.md](index.md) 与 [domain/AGENTS.md](../src/domain/AGENTS.md)。

---

## [2026-12-05] fix | 躺床人物按摆放点水平镜像

- **渲染（`src/rendering/characters.ts`）**：`clipMirrored` 原来只要存在 `idle-east` / `walk-east` 就把演员当成四向素材，导致躺床人物、灯和火把这类「四个方向复用同一张贴图」的素材忽略了摆放点 `flip`。现在只有东西两份素材确实不同才按朝向处理，同一张图仍由 `flip` 负责水平镜像；判断结果按角色对象缓存，避免热路径重复比较。
- **剧情摆放（`src/domain/story-scene.ts`、`src/domain/story-world.ts`、`src/application/world-campaign-validation.ts`）**：舞台 `place` 命令支持 `flip`，省略时沿用演员已有值；`public/content/campaign.json` 为躺在猎手茅屋床上的凯恩和浓雾村庄医生床上的多米尼克补上 `flip: true`。
- **回归测试**：`tests/story-pose-clip.test.ts` 覆盖同图四向素材仍按 `flip` 镜像；`tests/story-scene.test.ts` 覆盖剧情摆放的 `flip` 写入与省略保留。
- 同步更新 [story-and-quests.md](story-and-quests.md) 的镜像契约。

---

## [2026-12-05] fix | 普通宝箱、坟墓与平铺蜘蛛网不再阻挡攻击视线

- **视线判定（`src/domain/navigation.ts`、`src/domain/content.ts`、`src/application/world-campaign-validation.ts`、`src/rendering/movement-world.ts`）**：新增地图实体级 `lineOfAttackBarrier`，设置后覆盖演员定义；`placementBlocksLineOfAttack` 统一处理优先级。
- **内容（`public/content/world.json`、`public/content/maps/eternal-forest-4-b171b16c.json`）**：移除普通宝箱（4 种）、优质宝箱、坟墓和蜘蛛网的演员级遮挡标记；永恒之森4 中被剧情控制的两张蜘蛛网在实体级保留遮挡。BOSS宝箱、剧情旧箱子、小石块、坑、箱子等剧情物件继续阻挡。
- **测试**：`tests/combat-line-of-attack.test.ts` 覆盖普通宝箱/坟墓/蜘蛛网放行、剧情蜘蛛网实体级保留和覆盖优先级。

---

## [2026-12-05] docs | 写明掉落池空位与寻宝猎人的实际范围

- **文档（`docs/items-and-economy.md`、`docs/progression-and-economy-numbers.md`）**：写明 `pools` 权重总和小于 10000 时差值为空位；写明 `chest-quality` 只升级可破坏木箱，地图宝箱不受影响；补记紫装通道按来源等级和 15 级窗口判定，每个配置的紫装条目至少有一个来源等级能掉落。
- **清理（`src/domain/drops.ts`、`public/content/drops.json`）**：删除未参与计算的 `ChapterBand.maxItemLevel` 及 `specialDropEligibility` / `rollEnemyLoot` 的多余参数，来源等级仍决定掉落上限。
- **测试（`tests/drops-reachability.test.ts`、`tests/drops-epic.test.ts` 等）**：新增紫装可达性回归，确认普通池和保留池的每个紫装条目都有来源等级；同步更新删除参数后的调用和当前 201 条紫装池基线。
