---
type: subsystem
title: 剧情编排、任务状态机与电影舞台
updated: 2026-12-06
sources:
  - public/content/campaign.json
  - src/domain/campaign.ts
  - src/domain/story-scene.ts
  - src/domain/quest-book.ts
  - src/domain/quest-groups.ts
  - src/domain/story-runtime.ts
  - src/domain/story-director.ts
  - src/domain/story-event-watcher.ts
  - src/domain/story-presentation-driver.ts
  - src/domain/story-npc-interactions.ts
  - src/domain/story-world.ts
  - src/domain/actor-ref.ts
  - src/domain/actor-census.ts
  - src/domain/scene-snapshot.ts
  - src/domain/scene-delta.ts
  - src/domain/scene-plan.ts
  - src/domain/interaction.ts
  - src/domain/chests.ts
  - src/domain/navigation.ts
  - src/domain/story-commit.ts
  - src/rendering/story-presenter.ts
  - src/rendering/story-presenter-types.ts
  - src/rendering/characters.ts
  - src/scenes/story-stage-scene.ts
  - src/scenes/world-scene.ts
  - src/scenes/world-entry.ts
  - src/scenes/world-interactions.ts
  - src/scenes/world-checkpoint.ts
  - src/scenes/world-story-projection.ts
  - src/scenes/world-triggers.ts
  - src/application/content-validation.ts
  - src/application/validation-primitives.ts
  - src/application/battle-schema-validation.ts
  - src/application/battle-validation.ts
  - src/application/item-catalog-validation.ts
  - src/application/ui-skin-validation.ts
  - src/application/world-campaign-validation.ts
  - src/application/content-relations.ts
  - src/application/story-reference-validation.ts
  - src/application/story-performance-validation.ts
  - tests/quest-e2e-quests.test.ts
  - tests/quest-e2e-continuous.test.ts
  - tests/quest-e2e-mechanisms.test.ts
  - tests/story-wardrobe-poses.test.ts
related:
  - architecture.md
  - combat-and-ai.md
  - items-and-economy.md
  - ui-and-rendering.md
---

# 剧情编排、任务状态机与电影舞台

`public/content/campaign.json` 是全游戏剧情、任务、触发事件与永久世界摆放的唯一源文件（当前包含 487 个任务、230 个任务组、592 条触发事件与 678 段脚本）。

## 1. 一条剧情从触发到落地的完整链路

可以把剧情系统理解为一个“临时摄影棚与正式片场分离”的剧组：

```text
触发发生（start / map-entry / region / interaction / near / quest / inventory / choice / battle / event）
  │
  ▼
StoryDirector（联合 story-event-watcher.ts / story-presentation-driver.ts / story-npc-interactions.ts）判断资格并请求播放
  │
  ▼
StoryRuntime 定位脚本节点（保存运行游标、调用栈与遭遇等待）
  │
  ▼
StoryPresenter（契约定义见 story-presenter-types.ts）→ StoryStageScene（独立临时摄影棚播放 presentation：对白、走位、镜头、动作）
  │
  ▼
节点收尾提交：storyCommitCommands 编译显式 commands + 演员差量 → Session.applyStoryCommands（两阶段子系统快照事务 StoryCommitReceipt）
  │
  ▼
StoryDirector.project → WorldScene.projectStoryWorld()（委托 world-story-projection.ts）把永久世界结果投影回正式地图
```

**核心铁律**：
1. **舞台不直接改正式世界**：`StoryStageScene` 拥有独立的地图、移动世界、衣柜与纹理租约，演出跨图不改变正式地图的访问计数、宝箱或泉水状态；只有节点提交成功才修改 `Session` 与 `StoryWorldState`。真正切图必须通过节点的 `travel` 命令完成。
2. **任务完成看 `QuestBook`，不看演出是否播完**：节点需要先播放完 `presentation`，再同步提交 `commands` 与下一游标；状态需在两句对白之间改变时必须拆成两个节点。演出以伙伴入队或人物退场收尾并交还操作时，应在执行该动作的节点直接 `end`，让存档同时记住人物变化和事件完成。
3. **空结束节点自动折叠**：当 `next` 指向的目标节点没有 `presentation`、`commands` 和 `stage` 且出口为 `end`，同时当前无 `call` 调用栈时，`StoryRuntime` 在当前节点同一次提交内直接完成事件（有调用栈时不折叠，防止把弹栈返回误判为事件结束）。
4. **每张舞台写明具体地图**：`stage.map` 是演出的真实地图，舞台主角、演员和走位终点都按这张图校验；内容里不存在“沿用当前地图”的舞台，单图事件脚本均声明具体舞台（可在 4 间封印室任意顺序触发的 `event-400` 按 `world.map` 分支到 4 张具体房间舞台）。演出从声明地图准备场景，手动触发与自然触发播放同一张图；跨图触发（含 `retainPlayerPosition: true` 舞台）在交还控制权时统一将正式世界落到该舞台的 `stage.map`。静态走位校验与 `StoryStageScene` 的 `setGhost(visual, controlled)` 一致按地形判定（受控演员互不阻挡），且同时校验 `retainPlayerPosition` 回退坐标 `terrainFree`。全量核对用 `npm run audit:stage-maps`（725 张舞台、0 缺失地图、0 无舞台事件脚本、0 残留旧标记）。

## 2. 任务状态机（`QuestBook`）与 `campaign.json` 规范

任务生命周期为 `locked → available → active → ready → completed`（`QuestBookState` 版本 5，用按接取追加、完成时尾项替位的 `runningQuestIds` 维护运行池，任务掉落按此顺序逐任务尝试；跨章 `reset-side-quests` 只重置仍在池中的未完支线，已交付记录保留）。

| 关键字段 | 语义与规则 |
|---|---|
| `availableWhen` | 开放条件；`accepted` 表示已接取，`completed` 表示当前周期已结算，`settled` 表示曾结算过 |
| `completion` | `talk`（接取即待交付）、`all`（全部目标达成后交付）、`story`（由 `script-ready` 推进后交付）、`internal`（剧情内部进度，由 `script-complete` 直接结算） |
| `journal: false` | **日志外任务**：照常存档、计数、驱动剧情并在头顶/小地图显示任务图标（`Session.markerActor` 不按日志可见性过滤），但不进任务日志、不弹接取/完成面板、不发屏幕进度提示 |
| `repeat` | 可重复任务每次接取开启新周期，奖励收据每个任务只保留最新周期的一张防重 |
| `interactionEvent` | 确认门任务显式指定承接点击/靠近的近身事件；由 `script-complete` 结算，取消确认后保留再次进入资格 |
| `itemCompletion: "equipped-item-shortcut"` | 有序目标的穿戴快捷满足例外；常规物品目标随背包真实数量动态升降（数量减少可从 `ready` 退回 `active`） |
| `handoverItems` / `onAcceptItems` | 交付扣除（固定 `quantity` 或 `all-matching`）与接取发放；奖励按主角职业分支选择 |

- **标识稳定性**：任务 `id`、目标 `goals[].id`、事件 `id`、脚本名与节点 `id` 均写入存档恢复引用，正式内容只新增不改名；若改写标识或恢复口径必须递增 `SAVE_FORMAT`（见 [本地存档与云存档](save-and-cloud.md)）。
- **角色摆放条件必填**：`campaign.json` 中角色摆放的 `condition` 不得省略，常驻显示显式写 `{"type":"always","value":true}`；`mapEntryPlacements` 在每次进图时采样，满足条件的实体以 `scope: "visit"` 加入本次访问（如 489 号露娜评价任务），离图清理。
- **选择事件计数**：`choice` 事件按选择标识的**写入次数**（`choiceWriteRevision`）触发，同一选项再次选中仍产生新发生；一次选择只消费一条选择事件。
- **待交付人缺席释放**：任务进入待交付时自动解除交付人在本次进图的临时缺席并推进 `visitorReleaseRevision`，导演在交还操作权后补做一次世界投影把人物重建回场景（拾取触发任务就绪与事务回滚同步联动）。

### 任务组故事顺序与任务日志/筛选

`src/domain/quest-groups.ts` 的 `orderQuestGroups()` 是 GM 任务目录的故事顺序来源。它按任务第一次出现的剧情事件排序：遍历 `campaign.events` 与 `scripts`，优先取日志内任务第一次被 `accept` 的事件下标；支线没有自己的接取事件时，退到 `availableWhen` 里剧情位置最晚的那条主线任务的接取位置；再没有就按 `campaign.quests` 顺序找前一个主线组兜底。没有事件证据的任务排到所有事件之后。排序同位置时主线在前，再按组内最早任务位置和原始数组顺序兜底；结果按 `campaign` 对象缓存。

玩家任务日志（`ui/panels/quest-panel.ts`）保持原来的单列表：主线组在前、支线组在后，各自按任务在 `campaign.quests` 里的位置排列。GM 调试任务页（`ui/panels/gm-panel-quests.ts`）只保留“主线 / 支线”两个筛选，打开时跟随当前任务所在类别；支线每行显示解锁锚点；搜索只匹配任务名。

## 3. 演员身份（`ActorRef`）、来源（`authority`）与舞台隔离

`characterId` 只是“人物外观/角色编号”，不是唯一实例键（同图可有两个同编号士兵）。场景快照的每个演员直接携带 `ref`，由 `src/domain/actor-ref.ts` 按作用域编码：
- 地图实体：`world` + `map` + `entityId`
- 队伍成员：`party` + `memberId`（主角为 `player`，剧情伙伴为 `story-<伙伴ID>`）
- 战斗敌人：`combat` + `map` + `encounterId?`（静态怪省略）+ `enemyKey`
- 剧情临时演员：`story` + `runId` + `instanceId`

非 `world` 身份的演员需要把位置写回正式世界时，额外携带 `placement`（`map` + `entityId`）；身份与写回目标是两个字段，不再用 `worldEntityId` 兼任。`planScene()` / `diffSceneActors()` 直接读 `actor.ref`，不再逐层适配。

每个地图实体与舞台演员携带 `authority`（内容编译期在 `parseCampaign()` 按显式字段或旧 ID 约定解析一次；运行期只读字段，不再拼前缀判断）：
- `registered`：剧情位置登记（角色在本图的正式副本）
- `npc`：普通任务 NPC
- `story`：仅属于本次演出的临时演员（不写回正式世界；需永久改变正式实例时在 `stage.cast[]` 同时填 `worldEntityId`）
- `static`：地图原生静态物件

`planScene()` / `assertScenePlan()`（`scene-plan.ts`，导出 `PlannedActor`）从场景快照派生只读演员计划；`actor-census.ts` 的 `actorInstanceKey()` 把 `world` 身份或 `placement` 按世界实体算重复，其他身份按 `ref` 算，在舞台、检查点与读档边界强制拒绝重复可见实例。
- **舞台点名机制**：舞台只绘制主角与本幕 `cast` 显式点名的演员；正式世界的召唤物一律不进舞台，未被点名的佣兵和剧情伙伴留在正式世界。同时声明 `memberId` 与 `characterId` 时由队伍成员接管，收尾移除同图旧 NPC 副本；节点执行 `party-leave` 则保留为地图 NPC。
- **临时隐藏（`stageHidden`）**：`cast` 声明 `visible: false` 且本幕稍后有 `appear` / `show` 的角色，开场先在舞台快照中临时隐藏地图现成实例，出场时清除标记，绝不写回正式世界。
- **收放武器（`town-pose`）**：只覆盖主角站立/行走姿态并局部刷新主角外观（`refreshActorAppearance`），同图未设 `resetActors` 的分镜保留，真实换图或舞台声明 `resetActors: true` 时恢复地图默认。
- **左右镜像（`flip`）**：地图实体和舞台 `place` 实体的 `flip` 都表示「这个摆放点要水平镜像」。四向角色用它表达朝东；只有一张贴图的躺床人物、灯和火把则靠它真正翻转画面。演员定义的 `sharedFacingArt: true` 显式声明四个朝向复用同一张贴图，`clipMirrored` 只读这个标记，`parseWorld` 校验它与东西向 `idle`/`walk` 素材一致。剧情摆放省略 `flip` 时沿用演员已有值。
- **换装演员剧情姿态（`wardrobe.storyPoses`）**：主角与已入队伙伴在舞台执行 `look-around`、`cry`、`give`、`pick-up`、`fall-down`、`lie-down`、`lie-side` 等剧情姿态（含保持姿态期间 `face` 转向与跳过后 `flushStage` 补画）时，经 `StoryStageScene.prepareActorClip` / `showStage` 按当前实时装备单条合成纸娃娃贴图，全程保留头盔/面具、盔甲与披风装扮。开场后才入队的队员开场时只有基础外观，`StoryPresenter.execute` 会在其下一次非跳过动作前经 `refreshPendingMemberAppearances` 补合成实时穿戴，避免中段整段裸装。

## 4. 跳过剧情、世界交互与区域阻拦

- **跳过只省表现、不省逻辑**：按下跳过后，`StoryPresenter` 中止在途贴图/走位等待，后续节点只推进逻辑舞台快照（走位终点仍按真实舞台地形 `storyWalkOrigin` 解析，音乐切换与停音照常执行）；遇到 `choice` 或 `quest-popup` 前，先收起旧对白框、挂起跳过黑底（`setSkipBackdrop`，不遮挡弹窗层），调 `flushStage` 按逻辑快照补齐资源并画出当前帧，撤黑底后再弹出交互框。
- **世界交互距离与优先级（`domain/interaction.ts`、`domain/chests.ts`、`scenes/world-scene.ts`）**：
  - 交互前角色自动转向目标，**朝向不参与能否交互的判定**；
  - 距离门槛（由 `domain/chests.ts` 统一判定）：宝箱与古剑按脚点曼哈顿距离 `<= 24px`；其余人物与泉水先判脚点曼哈顿 `<= 24px`，超出且目标带碰撞盒时再按 16×16 玩家脚盒与目标碰撞盒的轴向间距和（`bodyGap`）判定——商店、旅店与神灯商人（`lamp`）隔柜台 `<= 32px`，普通人物与泉水贴身 `<= 8px`；开宝箱（`openChest`）与喝泉水（`drinkSpring`）还须满足脚盒间距 `canReachChest <= 48px`（直接点击宝箱只检 `<= 48px`，按键交互同时检 `<= 24px` 与 `<= 48px`）；
  - 选人先比距离，同距离比优先级档位：`0`（推进任务目标或待交付）> `1`（头顶有任务图标或存在就绪 `source: 'near'` 近身事件）> `2`（宝箱、泉水、古剑/可调查物件、普通服务/商店/闲聊）；
  - **近身事件（`source: 'near'`）对齐原版**：走路经过不自动弹窗（头顶显示 `minimap-talk` 对话气泡、小地图画交互圆环），由按键/点击 `WorldScene.interact()` 主动触发；多张地图共用同款人物或祭坛时，事件必须显式声明 `map` 防串图。
- **区域阻拦、出口重武装与舞台收尾（`navigation.ts` / `world-triggers.ts` / `story-commit.ts`）**：
  - 区域触发用闭线段扫掠脚底碰撞盒（`segmentOverlapsFootRect`，定义在 `domain/navigation.ts`），防掉帧大步长漏判 16px 窄条带；重叠区域中新剧情优先于已播过的可重复剧情；正式世界进图出口经 `ExitTrigger`（`domain/navigation.ts`，开启 `arrivalGuard`）累计走过 `80px` 重新武装，且 `WorldScene` 的 `entryInputGate` 要求方向键回中一次才触发；
  - `WorldScene.activeStoryRegions` 由 `world-scene.ts` 与 `world-combat.ts` 联合约束非受控队友与友方召唤物的跟随、追击、冲锋/背刺位移、召唤生成与复活落点，**严禁非受控单位提前踩入待触发剧情区或越过阻拦带**；
  - 常规舞台收尾交还控制权时默认归还 `'player'`（主角倒地时前置 10% 生命复苏命令，实现在 `domain/story-commit.ts` 的 `storyCommitCommands`），并由 `story-presenter.ts` 捕获的 `baselineLocation` 交 `WorldScene.projectStoryWorld` 判定阻拦回退点；
  - **首领战挂起结清**：含 `waitEncounter` 的首领战若被后续残血/击败/切图事件（如 `health-below-30:`、`defeat:`）接手收尾，`findSupersededWaitingEncounters`（`domain/story-runtime.ts`，由 `session.ts` 调用）在同一提交内按不动点自动以 `won` 结清挂起运行，防止残留 `waiting` 阻塞后续检查点。

## 5. 三层内容校验与 487 任务全闭环门禁

内容校验分三层递进（开发服务、测试与构建共用）：
1. `content-validation.ts`（统一编排门面，协同 `validation-primitives.ts`、`battle-schema-validation.ts`、`battle-validation.ts`、`item-catalog-validation.ts`、`ui-skin-validation.ts`、`world-campaign-validation.ts` 与 `domain/drops.ts` 的 `parseDrops`）：按领域分组完成单文件字段类型/枚举/数值范围、角色摆放必填 `condition`、锁定装备与 `storyEquipment` 精确相等、`interactionEvent`、物品/商店/衣柜/伙伴与掉落等基础跨表校验；
2. `content-relations.ts` + `story-reference-validation.ts`：跨文件地图、出口、人物、敌人、音效与剧情脚本引用一致性；
3. `story-performance-validation.ts`：全分支舞台演员可达性、走位落点合法性与并行动作汇合校验（调用深度上限同为 32 层）。

修改剧情或任务规则后按范围执行验证：
```bash
npm run validate:content                          # 静态三层内容与引用校验
npm run audit:story                               # 演员身份台账、舞台 cast 与全部舞台动作审计
npm run test:e2e:quests                           # 487 任务逐一独立闭环 E2E
npm run test:e2e:continuous                       # 487 任务一镜到底连续通关 E2E
npm run audit:story:full                          # 审计 + 上述两条 E2E 与 mechanisms 串行回归
npm run release:story                             # 发版门禁：校验 + 全闭环审计 + 存读档回归 + 生产构建
```
