# LLM Wiki 编译与巡检日志（Log）

本文件按时间顺序追加记录仓库知识库（`docs/` 与 `AGENTS.md` 体系）的编译（`ingest`）、结构更新（`update`）与一致性巡检（`lint`）事件。面向玩家的游戏版本更新说明维护在 `public/content/changelog.json`，单次代码修复细节记录在 Git 提交历史。

---

## [2026-12-26] fix | 剧情前自动拾取原子化、魔法宝石表现合并与诊断补齐

- **会话原子事务扩展（`src/domain/session-story-commands.ts`、`src/domain/session-transactions.ts`、`src/domain/session.ts`）**：将 `questItemGenerators` 纳入 `SessionCorePort` 与 `AtomicSubsystem`，使 `Session.atomic` 在回滚 `groundLoot` 后同步恢复任务生成点状态；`WorldLootCoordinator.collectAllOnMap` 改用 `Session.atomic` 替代非回滚的 `batchNotifications`，并在空图时前置早退避免无谓快照。
- **魔法宝石表现合并与诊断（`src/scenes/world-combat-actions.ts`、`src/scenes/world-combat.ts`、`src/scenes/world-loot.ts`、`src/scenes/world-scene.ts`）**：`collectMana` 支持 `options.present` 控制，使 `collectAllOnMap` 与 `collectNearby` 同批次回收多颗魔法宝石时全额回复蓝量并将 `energy-column` 特效与 `heal` 音效合并为最多触发 1 次；`collectAllOnMap` 补齐 `pickup`（`auto: true`）诊断记录。
- **注释、文档与测试同步（`src/domain/story-runtime.ts`、`docs/architecture.md`、`docs/items-and-economy.md`、`tests/world-story-loot.test.ts`）**：同步 `StoryRuntimePort.prepare` 注释与架构/掉落 Wiki 契约，并补充多颗魔法宝石表现合并、自动拾取诊断及中途抛错原子回滚单测。

---

## [2026-12-25] chore | 升级 Phaser 至 4.3.0 并退役上游已合入补丁

- **引擎升级与类型适配（`package.json`、`package-lock.json`、`src/application/game-timing.ts`、`tests/character-animation-reuse.test.ts`、`tests/multiple-shot-facing.test.ts`）**：Phaser 由 `4.2.1` 升级为 `4.3.0`；适配 4.3.0 `TimeStep#start` 返回值类型变为 `TimeStep | undefined`（去掉 `installFrameLimitClock` 对 `loop.start` 的显式 `: void` 注解），并为直接实例化 `AnimationState` 的两处测试替身补齐 4.3.0 新增的 `AnimationManager._animationStates` 集合。
- **逐项核验并退役已合入补丁**：
  - **P-001（部分退役）**：上游 `WebGLBufferWrapper` 已在 4.3.0 合入 PR #7420（`_gpuByteLength` / `_updateView` / 动态缓冲偏移 0 走 `bufferData`），删除 `tools/patch-phaser.ts` 对应 4 处锚点；`WebGLFramebufferWrapper` 构造期 `createResource()` 抛错仍未释放显存，保留该清理补丁作为 P-001。
  - **P-002（退役）**：上游 `WebGLRenderer.addBlendMode` 已在 4.3.0 直接返回新压入索引 `index`，简化 `src/rendering/weather-textures.ts` 的 `resolveColorDodgeBlendMode` 并更新 `tests/weather.test.ts`。
  - **P-003（保留）**：上游 `ImageFile.onProcess` 仍未在 `revokeObjectURL` / `onProcessComplete` 前调用 `img.decode()`，按 `4.3.0` 重新锚定保留。
  - **P-004（退役）**：上游 `Container.removeHandler` 已在 4.3.0 改为 `off(Events.DESTROY, this.onChildDestroyed, this)`，删除 `tools/patch-phaser.ts` 补丁块与专项测试 `tests/phaser-container.test.ts`。
- **文档与陷阱复核（`AGENTS.md`、`README.md`、`README.zh-CN.md`、`docs/patches.md`、`docs/architecture.md`、`docs/index.md`、`docs/ui-and-rendering.md`、`docs/audio-and-assets.md`、`tools/AGENTS.md`）**：同步引擎版本至 `4.3.0`，按 `node_modules/phaser/src/` 复核第 3 节 5 条引擎行为陷阱（含 4.3.0 `TimeStep.stepLimitFPS` 改用 `_limitDelta %= _limitRate` 的相位行为说明）并清理退役补丁引用。

---

## [2026-12-24] refactor | 内容规则全量字段化并与 TS 解耦（SAVE_FORMAT 102）

- **一次性硬编码迁移**：`quest-489` 礼包奖励改用奖励项 `allowReserved`；召唤物 AI 类型迁入 `battle.json` 的 `friendlySummonRole`；可破坏物敌人 ID 迁入 `drops.json.breakables[].enemyId`；删除舞台演员的 `enemy-` 前缀判断（世界绑定的敌人演员统一显式写 `enemyId`）；删除 `placement-authority.ts` 的 ID 前缀推断，要求摆放与 `worldEntityId` 舞台绑定显式声明 `authority`。
- **特殊道具与天气**：`supreme-elixir` 改为 `use.kind: "skill-point"`，复活卷轴以 `use.recoveryRate` 决定回复比例；387 张地图 JSON 增加 `climate` 字段，`weather-climate.ts` 删除地图 ID 清单，只保留判定规则。
- **战斗触发与残血捕捉**：116 条 `source: "battle"` 事件从 `key` 字符串迁为 `battleTrigger`；`targetChanges[].captureBelowPercent` 取代写死的 30%；残血捕捉目标由显式 `captureSourceId` 标识，不再解析 `quest-target:` 实例前缀。同步更新续篇编译器、工作台、地点推导与契约快照。
- **存档与夹具**：`SAVE_FORMAT` 由 101 升为 102；71 个 `tests/fixtures/story-saves/` 夹具解压改写格式后重新压缩，并刷新 `manifest.json` 的 `bytes` / `sha256`；刷新 `tests/fixtures/story-actor-ledger.json` 与 `tests/fixtures/story-contract-snapshot.json`。
- **防回退**：`tools/lint-code.ts` 新增 `no-content-id-literal`，禁止生产源码新增 `quest-*`、`event-*`、`npc-*` 与 `enemy-*-*` 形式的具体内容 ID 字面量。
- 验证：`npm run typecheck`；`npm run validate:content`；`npm run lint:code`；`npm run audit:story:fast`；`node tools/integrate-sequel.ts --check`；相关存档、工作台、天气、召唤物、掉落、道具、任务与剧情测试。

---

## [2026-12-24] test | 删除全任务剧情批量模拟测试与自动通关工具

- **删除（`tests/story-full-playthrough.test.ts`、`tests/campaign-playthrough.test.ts`、`tests/playthrough-oracle*.test.ts`、`tests/playthrough-planner-unit.test.ts`、`tests/story-oracle-calibration.test.ts`、`tests/story-playthrough-cli-contract.test.ts`、`tests/support/playthrough-*`、`tests/support/campaign-*`、`tools/run-story-playthrough.ts`、`tools/playthrough-simulation.ts`、`tools/generate-sequel-story-saves.ts`）**：整套全任务剧情批量自动通关模拟、独立断言器与覆盖矩阵下线；`package.json` 移除 `story:playthrough`、`test:story-playthrough`、`story:milestones`、`audit:story:matrix`。
- **保留与迁移（`tests/playthrough-save-persistence.test.ts`、`tests/story-ui-dom-playthrough.test.ts`、`tests/off-journal-runtime-e2e.test.ts`、`tests/main-story-presentation-batch3.test.ts`、`tests/sequel-story-saves.test.ts`）**：存档往返与 DOM 点击链测试去掉模拟标记继续默认执行；序章端到端测试改用 `createStoryTestRuntime`；主线演出测试保留契约快照断言；续篇存档夹具直接由测试校验清单哈希与 `SAVE_FORMAT`，`tests/fixtures/story-saves/` 与 `tests/helpers/story-playthrough.ts` 继续保留。
- **门禁与文档（`tools/test.ts`、`tools/test-affected.ts`、`tools/lint-code.ts`、`AGENTS.md`、`tests/AGENTS.md`、`tests/support/AGENTS.md`、`tools/AGENTS.md`、`docs/index.md`、`docs/story-and-quests.md`、`.agents/skills/story-testing-integrity/SKILL.md`）**：删除 `@playthrough-sim` 标记过滤与自动通关规划器/宿主相关扫描；保留 `createStoryTestRuntime` 与 `story-playthrough` 辅助驱动的剧情场景防造假门禁；同步更新文档与命令。
- 验证：`npm run typecheck`；`npm run typecheck:tools`；`npm run lint:code`（0 违规）；`npm run lint:wiki`；受影响测试与门禁 70 项通过（`off-journal-runtime-e2e`、`main-story-presentation-batch3`、`playthrough-save-persistence`、`story-ui-dom-playthrough`、`sequel-story-saves`、`test-runner`、`test-affected`、`test-affected-gate`、`lint-code-test-rules`、`code-lint`、`wiki-lint`、`domain-dag-and-session-collaborators`）；`npm run test:affected` 112 项通过。

---

## [2026-12-24] test | 清理旧剧情测试取巧前置，场景测试改为真实推进 + 规则/静态契约

- **测试拆分（`tests/main-quest-overhaul-*.test.ts`、`tests/main-story-presentation-batch*.test.ts`、`tests/quest-redesign-batch5.test.ts`、`tests/main-quest-overhaul-side.test.ts`）**：旧主线、演出、支线与任务段 E2E 中靠 `forceAvailable`/`forceProgress`、直接 `Session.accept`/`complete`、`adoptRuntime`、`item-give`、直改背包或瞬移准备前置的运行时用例，改为“对白/目标/奖励/脚本结构”的纯静态内容断言；唯一机制改由合成小世界规则测试覆盖（`quest-overhaul-phase12-rules.test.ts`、`quest-overhaul-phase34-rules.test.ts`、`quest-side-mechanics.test.ts`、`quest-environment-rules.test.ts`、`story-implicit-actors-rules.test.ts`、`story-payment-gates.test.ts`、`story-defeat-lock-scope.test.ts` 等），每条规则测试明确标注为规则测试并带反例。quest-184 演出场景从合法存档 `hook-5-rinoen-arrival` 继续真实触发。
- **规则与门禁（`tools/lint-code.ts`、`tests/lint-code-test-rules.test.ts`、`tools/lint-code-ratchet.json`）**：新增 `no-fake-story-state`，对使用 `createStoryTestRuntime`、`PlaythroughHarness`、`playthrough` 助手等场景驱动器的测试禁止 `Session.accept`/`complete`、`adoptRuntime`、`applyStoryCommands`、`recordQuestFact`、`director.notify`、`Session.mark` 与直接改背包/`runtimeState`；纯 API/规则/UI 测试必须在 `STORY_RULE_TEST_ALLOWLIST` 逐条登记理由。新增 `no-focused-or-skipped-test` 禁止 `test.skip`/`only`/`todo` 与 `{ skip: true }`。`force*` 棘轮从 20 个文件/100 次缩到 3 个 QuestBook API 契约单测文件/17 次，剧情场景测试与 support/helpers 配额为 0。
- **自证与门禁补强**：`story-quest-matrix.test.ts` 去掉与生产同源的 `moneyGain`，改用独立倍率常量并补齐金币/经验/奖励物品/职业分支坏种子；`quest-redesign-batch5.test.ts` 的旁白 completion 结构改用测试内独立 fade 遍历与 presentation 真值并加负例；`story-changes-workbench.test.ts` 删除对象引用恒等断言；`tools/audit-story-actors.ts` 与 fixture 新增全地图源文件 `sourceHash`，台账把 `ambiguous`/`multipleSelectors`/重复摆放改为硬断言并提供 `--update`；`story-oracle-calibration.test.ts` 去掉 `@playthrough-sim` 标记使纯校准与独立台账默认执行，真实宿主适配器用例移入 `playthrough-oracle.test.ts`；`tools/test-affected.ts` 支持 `tests/fixtures/story-saves/**` 逐级目录反向映射。
- **验证**：`npm run typecheck`；`npm run typecheck:tools`；`npm run lint:code`；`node tools/lint-code.ts`（0 违规）；改动与新增的 34 个非模拟测试文件 182 项通过；`tests/code-lint.test.ts`、`tests/test-affected.test.ts`、`tests/test-affected-gate.test.ts`、`tests/story-contract.test.ts`、`tests/quest-definition-contract.test.ts`、`tests/quest-places.test.ts`、`tests/story-ownership.test.ts` 51 项通过。`tests/main-quest-overhaul-*.test.ts` 等不再出现在已删旧 E2E 中，全部由静态断言、合成规则测试、快照或自动通关覆盖。

---

## [2026-12-23] feat | 独立断言器分层接入自动通关与 CLI 账目

- **专家评审与钢人论证结论**：采用“真实动作边界内联 + 稳定状态去重 + 必需观察缺失显式失败 + 场景/走位/跳过专项探针”分层方案，而不是在无头宿主伪造 13 项全量观测。规划器内联 `I-01`/`I-02`/`I-03`/`I-04`/`I-05`，显式 `oracleCoverageGate` 时路线结束核对 `I-13`；`I-06` 至 `I-12` 的舞台/走位/跳过/物理体/救援缺口列入 `oracle.unobserved`，部分观测缺口列入 `oracle.gaps`，必需观察缺失生成 `ORACLE_OBSERVATION_MISSING` 并使路线失败。
- **CLI 与报告（`tools/run-story-playthrough.ts`，`991d800a`）**：新增 `--oracle-coverage-gate`，战役报告新增 `oracle` 汇总并打印评估/缺失/未内联代码计数与问题数；`tests/story-playthrough-cli-contract.test.ts` 覆盖帮助与非法组合。
- 验证：`node tools/test.ts tests/playthrough-oracle-runtime.test.ts tests/playthrough-planner-unit.test.ts tests/story-playthrough-cli-contract.test.ts`；`npm run typecheck`；`npm run typecheck:tools`；`npm run lint:code`；`npm run lint:wiki`。

---

## [2026-12-23] test | 续篇进度默认走完兽人支线，结局边界用合法分支存档实跑

- **续篇进度与兽人支线（`tests/support/sequel-test-helpers.ts`、`tests/support/sequel-story-saves.ts`、`tools/generate-sequel-story-saves.ts`）**：`runSequelMainline` 默认在 #S32 后以真实接取、目标交互、遭遇战与 #S38 选择走完 #S33–#S38，再继续 #S39–#S69；新增 `orcBranch: 'skipped'` 显式变体，两套进度存档都由生成器产出（默认完成兽人支线并写入 `story:sequel:orc-alliance-secured`，跳过档保留 #S33 可接取且无该标记），`manifest.json` 记录变体与 sha256。
- **结局分支真实运行（`tests/sequel-endings.test.ts`、新增 `ending-*.json.gz` 结局前置档）**：用合法分支存档在真实 runtime 触发暗线低情义优先、冬季情义 2 压过真结局硬条件、自然低情义冬季、暗蚀 6 未站边无名守望、人心 4 边界无名守望、#S67 缺伸手与 #S68 分支台词；真/苦甜尾声断言兽人同盟文本，并覆盖红帽与贝思金尾声分支。纯规则矩阵只保留内容规则上不可达的空标记、站边低暗蚀（门槛暗蚀 >=3 且站边自身权重 3）与缺 `sword-reforged`（两选项都写且 #S50 必经）断言，并在测试名/注释写明内容证据。
- **夹具契约（`tests/sequel-story-saves.test.ts`）**：校验 25 份场景存档与 46 份续篇进度存档（23 个进度节点 × 完成/跳过两套）的 `SAVE_FORMAT`、兽人任务与标记状态，并运行生成器 `--check` 校验清单哈希。
- 验证：`node tools/generate-sequel-story-saves.ts --check`；`node tools/test.ts tests/sequel-story-saves.test.ts tests/sequel-endings.test.ts tests/sequel-early-hooks.test.ts tests/sequel-integration-e2e.test.ts tests/sequel-workbench.test.ts tests/lint-code-test-rules.test.ts tests/code-lint.test.ts`；`npm run typecheck`；`npm run typecheck:tools`；`npm run lint:code`；`npm run lint:wiki`。

---

## [2026-12-23] test | 续篇测试改用合法存档夹具并清零 Session.accept/complete 例外

- **合法存档夹具（`tests/fixtures/story-saves/`、`tests/support/sequel-story-saves.ts`、`tools/generate-sequel-story-saves.ts`）**：用真实 `CampaignPlaythroughPlanner` 从新局自然跑到 `quest-453`，在“哥布林厨师”“狼人的恢复”“刺杀盗贼团首领”“救出圣女”“前往雷顿之家”“前往罗尼恩/重返罗尼恩”“寻找被忘却的某物”“最后的记忆1/2”等节点捕获合法存档；再从合法中段存档以不同选择续跑出 8 份通关分支与 23 份续篇进度快照，gzip 存入 `tests/fixtures/story-saves/`，`manifest.json` 记录来源与 sha256，`--check` 校验 `SAVE_FORMAT` 与场景前置。
- **真实接取与交付（`tests/support/sequel-test-helpers.ts`、`tests/sequel-early-hooks.test.ts`、`tests/sequel-integration-e2e.test.ts`、`tests/sequel-endings.test.ts`）**：删除 8 个原版任务直连 `Session.accept` 与 `completeQuest453` 的 `Session.complete('quest-453')`；“最后的记忆1/2”从记忆层 4 真实事件链推进，击败 Boss 后与艾丽妮娅（npc-606）交互交付；“离开的狼人”由“狼人的恢复”完成事件自然接取；早期 Hook、续篇回调与自然结局测试从合法存档继续真实交互。
- **门禁（`tools/lint-code.ts`、`tests/lint-code-test-rules.test.ts`）**：续篇 `tests/sequel-*.test.ts` 与 `tests/support/sequel-test-helpers.ts` 的 `Session.accept`、`Session.complete` 配额归零，直接拦截；校准用例同步更新。

---

## [2026-12-23] feat | 自动通关规划器内联接入独立断言器

- **内联断言器运行时（`tests/support/playthrough-oracle-runtime.ts`、`tests/support/campaign-planner.ts`、`tests/support/playthrough-oracle-harness.ts`、`tests/playthrough-oracle-runtime.test.ts`）**：规划器在真实动作边界采集观测并调度 `I-01`/`I-02`/`I-03`/`I-04`/`I-05`，显式 `oracleCoverageGate` 时在路线结束核对 `I-13`；`CampaignPlaythroughResult.oracle` 汇总评估/缺失次数与未观测代码，必需观察缺失生成 `ORACLE_OBSERVATION_MISSING`，oracle 问题写入 `PlaythroughIssue` 与 `issues.jsonl` 并使路线失败；`observePlaythroughHarness` 不再硬编码开场角色与空 `fadingEntityIds`；`weaken-enemy` 使用敌人目录真实最大/当前血量。`I-06` 至 `I-12` 的无头宿主缺口继续由场景/走位/跳过/校准专项探针覆盖并列入 `oracle.unobserved`。

---

## [2026-12-23] fix | 昨夜至今改动评审修复：败退重试契约、规划器/断言器缺陷、门禁与 CLI

- **生产败退与检查点（`src/domain/story-defeat-settlement.ts`、`src/scenes/world-scene.ts`、`src/domain/session-checkpoint.ts`、`src/session-handover.ts`，`dab14bc1`）**：团灭只对存在明确败退重试契约的遭遇上报 `lost`，普通非重试遭遇恢复检查点回到战前重新挑战（修复 `event-4` 被完成导致软锁）；团灭面板读旧档不再合并当前局古剑/败退进度；合并只在事件确实完成时生效，结算失败不写入半成品。
- **自动规划器/宿主/覆盖台账（`tests/support/campaign-planner.ts`、`playthrough-harness.ts`、`campaign-coverage.ts`，`a1ce5c37`）**：修复 weaken 未触发死循环、coverNeededPlan 400 项截断、`saveLoadRoundtrip` random draws 未恢复、`replayActions` 不支持 `lose-encounter`、覆盖计数与成功前记账、分叉失败未进入 issues、分叉台账未按 baseline 取 delta；`repeatQuests` 只记 `quest.repeat` 任务，清理死代码与 `flagCountThreshold`。
- **独立断言器（`tests/support/playthrough-oracle*.ts`，`389a1ad8`）**：修复 I-05 合法等待恒真、I-02 头顶图标自证循环、遭遇 definitionId 观测丢失、脚本等待门禁、回血误报、无出口地图落点、requireCoverage 空观测；校准种子更新为 26 个；真实 planner 全检查点接入仍为后续项。
- **门禁与扫描（`tools/playthrough-simulation.ts`、`lint-code.ts`、`content-read-scan.ts`、`test-affected.ts`、`.githooks/`，`a35d6c29`）**：`@playthrough-sim` 完整前导注释/BOM/fail-closed 扫描，拒绝删除 lint ratchet，别名/命名空间导入与 for...of 内容扫描，生成器/地点审计传递依赖，pre-push 逐 ref 与 origin/main 优先，`.mjs/.js` 纳入 lint，debug override/prototype/browser 规则绕过修复，`test:story-playthrough` 自动发现标记测试。
- **分叉跟进与续篇测试去假状态（`tests/support/campaign-planner.ts`、`tests/playthrough-planner-unit.test.ts`、`tests/sequel-*.test.ts`、`tests/support/sequel-test-helpers.ts`、`tools/lint-code.ts`，`1c5b7ac3`、`291fab7e`、`9e2d940f`）**：分叉覆盖跟进失败汇总进入 `FORK_REPLAY_FAILED` 并使路线失败；续篇测试改用真实任务交互、战斗、事件与选择生成进度和结局，删除 `script-complete`/`setFlags`/`item-give`/`money-give`/`recordQuestFact`/`director.notify`，新增续篇范围 lint 门禁（`accept`/`complete` 仅留共享驱动最少例外）。
- **CLI、契约与文档**：`run-story-playthrough` 按 `success` 退出、选项组合与参数预检返回 2、移除死别名 `--side-quests-during-route`、新增 `--merge-report` 合并报告（`47e65ee6`）；事件 `priority` 纳入剧情行为契约快照（`59913a9c`）；清理过期设计文档、重复日志与叙述性注释（`9532aac4`）。

---

## [2026-12-23] update | 模拟真实游玩测试加 `@playthrough-sim` 标记，默认不自动运行

- **测试标记与默认跳过（`tools/playthrough-simulation.ts`、`tools/test.ts`、`tools/test-affected.ts`、六个体感游玩测试文件）**：`campaign-playthrough`、`story-full-playthrough`、`playthrough-oracle`、`story-oracle-calibration`、`story-ui-dom-playthrough`、`playthrough-save-persistence` 首行统一加 `// @playthrough-sim` 标记；`npm test` / `test:all` / `test:affected` / `audit:story:full` / `release:story` 默认跳过，只有用户明确要求时通过 `test:story-playthrough` 脚本或显式 `--allow-playthrough-sim` 运行；补 `tests/test-runner.test.ts` 与 `tests/test-affected.test.ts` 回归。同步 `AGENTS.md`、`tests/AGENTS.md`、`tools/AGENTS.md`、[story-and-quests.md](story-and-quests.md) 与防造假技能说明。

---

## [2026-12-23] feat | 剧情测试覆盖补齐：内容缺陷修复、覆盖模式与全事件选择覆盖

- **内容与规则根因修复（`public/content/campaign.json`、`tools/sequel-integration/sequel-world-patches.ts`、`tests/support/quest-e2e-navigation.ts`、`tests/support/story-test-runtime.ts`）**：`event-197` 条件从 `quest-107=active` 改为 `ready`；记忆层菜单 `event-453/454/455/469/470/471/494/495/496/513/514/515` 设 `priority:1` 避免被 `event-452/468/493/512` 清理事件抢跑；终末记忆 2 层钢门条件允许 `quest-482 ready` 重开，生成器与契约快照同步；区域事件可达性忽略自身推回守卫区域。同步刷新内容回归测试与 `tests/fixtures/story-contract-snapshot.json`。
- **覆盖模式与分叉补全（`tests/support/campaign-planner.ts`、`tests/support/campaign-coverage.ts`、`tools/run-story-playthrough.ts`、`tests/campaign-playthrough.test.ts`）**：`--cover-all-events`/`--max-cover-events` 优先触发纯演出、易失 placement 窗口、当前地图与瞬态 `ready`/`active` 窗口事件；`--forks` 在强制选择后有限跟进由选择解锁的 `source=choice` 与近身/区域事件；reset/skipHandover 按真实事件节点记账；`StateBoundFailureTracker` 把失败记录绑定语义状态并封顶总次数；跳过已完成 choiceEvent 与优先目标地图，消除 `event-596 → event-595 → quest-499` 循环与 `event-527` 永久堵塞。新增 `second-cycle` 覆盖 `event-547` 与第二周期终局。
- **全事件覆盖与防造假技能（`.agents/skills/story-testing-integrity/SKILL.md`）**：完整 `true --complete-side-quests --cover-all-events --forks` 新局一次完成 422/422 任务、105/105 支线、11/11 重复任务二周期、`issues = 0`；合并定向切片、第二周期、四条结局路线与七职业矩阵后，`events 859/859`、`choiceCases 254/254`、`encounters 191/191`、`reset 7/7`、`endings 4/4`、`classes 7/7`。把团灭败退、菜单优先级、覆盖循环与瞬态窗口等真实坑补进防造假技能。

---

## [2026-12-23] fix | 团灭按正式 lost 分支结算剧情遭遇并保留败退进度

- **战败结算与恢复（`src/scenes/world-scene.ts`、`src/domain/session-checkpoint.ts`、`src/application/saved-game.ts`、`src/session-handover.ts`）**：团灭时 `WorldScene.handleCombatDefeat` 对当前地图进行中剧情遭遇调用正式 `director.encounterResult(id, 'lost', 'result:<id>:lost')`，写入遭遇 `lost` 状态与 `battle-lost` 事件完成记账；`mergePreservedCheckpointProgress` 把战后败退结果合入内存检查点并在检查点恢复、团灭面板读档时保留，确保重试事件恢复后仍可见；补充 `tests/story-encounter-defeat-lost.test.ts` 并更新 `tests/story-world-projection.test.ts` 败退断言，同步 [save-and-cloud.md](save-and-cloud.md) 与 [story-and-quests.md](story-and-quests.md)。

---

## [2026-12-21] refactor | 人物显示与隐藏全链路收口、按需物化与舞台动作归一（SAVE_FORMAT 101）

- **唯一可见性真源与缺陷修复（`src/domain/world-entity-visibility.ts`、`src/domain/scene-visit.ts`、`src/scenes/world-story-projection.ts`、`src/scenes/world-combat-snapshot.ts`、`tests/world-entity-visibility.test.ts`）**：抽出纯函数 `isWorldEntityVisible` 收口正式世界 4 处重复手写的实体可见性判断，修复 `prepareSceneVisit` 漏判已拔古剑（`legendaryWeapons.isPulled`）、`refreshStateSignature` 漏追踪带物品/金币/队伍条件的地图变更，以及 `adoptStoryPositions` 将舞台 `leave` 传播给存活战斗单位的 3 处缺陷。
- **死代码清理与伙伴替身声明式隐藏（`src/domain/{story-world,session-quests,session,session-transactions,session-story-commands,story-director,story-commit,session-world-rules}.ts`）**：删除正式内容已无写入方的 `absent-actor-visit`、`releaseReadyActors`、`visitorReleaseRevision` 与 `visitorProjectionPending` 跨 6 文件链路；将 `story-commit.ts` 对在队剧情伙伴写入永久 `remove-character` 墓碑的副作用改为 `SessionWorldRules` 的 O(1) 声明式在队屏蔽，离队自动恢复且零 `flags` 污染。
- **内容规则归一与存档升档 101（`src/domain/save-format.ts`、`src/application/world-campaign-validation.ts`、`public/content/campaign.json`、`public/content/maps/mist-village-1b503cf0.json`、`tests/fixtures/{story-contract-snapshot,story-actor-ledger}.json`）**：`SAVE_FORMAT` 由 100 升至 101；将雾隐村 6 处静态实体条件迁入 `campaign.entityRules`、删死实体 `monica-6ffc2d17-009` 并在 `parseMap` 禁止静态地图 JSON 声明 `entity.condition`；清除 136 处与静态实体重叠的冗余 `authority: "npc"` 摆放（478 条摆放、159 条静态规则），重映射 30 处剧情引用并恢复 45 处原版 `flip: true` 朝向镜像；保留 `review-invitation-37` 于 `mapEntryPlacements`（交付后离图消失）。
- **按需物化、舞台动作归一与潜行更名（`src/scenes/world-entry.ts`、`src/scenes/world-story-projection.ts`、`src/rendering/{map-assets,character-stealth,story-presenter*}.ts`、`src/domain/{story-performance,story-scene}.ts`、`src/application/{story-reference,story-performance}-validation.ts`）**：正式世界进图仅物化当前可见实体并按需增量创建/销毁（首进训练场 1 实体 32 → 9、阿嫩城堡 1 层 24 → 5），同步收窄 `planMapVisuals` 预载；将舞台全部 285 条 `world-object` 动作归一为 `appear`（支持 `scenery`/`flip`）与 `leave` 并删去引擎/工具旧分支；将 `character-visibility.ts` 更名为 `character-stealth.ts`。
- **Wiki 文档一致性修正（`docs/architecture.md`、`docs/dialogue-style-guide.md`、`docs/story-and-quests.md`）**：同步今日重构后的架构描述，移除已删除的任务交付人释放与修订号口径，更正伙伴同图 NPC 副本的 `SessionWorldRules` 声明式屏蔽、舞台 `appear` 动作与 `SAVE_FORMAT` 101 说明。

---

## [2026-12-20] update | 以纯原版 7f5578b6 校准剧情对白风格指南、解禁续篇合法控制码并补齐反 AI 腔门禁

- **文档校准（`docs/dialogue-style-guide.md`、`docs/index.md`）**：清除此前被续篇 AI 腔污染的规则与 37 处非原版锚点，全部人物统计、称呼口径与实测锚点回锚至纯原版 `7f5578b6:public/content/campaign.json`；新增第 2 节「2012 原版韩式奇幻 RPG 译文腔正向写法」与第 4.9 节「禁止大模型 / 网文腔句式与黑话」，理顺 `~` 分级、`正好/顺便` 作用域与凯恩 `$G（...）$B` 内外反差口径，并同步第 7 节至 422 条任务与续篇编译同步链。
- **门禁与工作台渲染（`tools/warrior-viewer/sequel-model.ts`、`sequel-render.ts`、`sequel-audit.ts`、`tests/sequel-workbench.test.ts`）**：修复续篇工作台把合法 `$R/$S/$G/$B`、`&N`、`&P` 误判为控制码泄露的死锁（剧本正文走 `textRuns` 渲染与 `findUnexpectedMarkup` 校验，元数据与后日谈仍严禁控制码），并把 `——`、`这儿/那儿/哪儿`、`魔物`、`两清`、网文/特战黑话与虚构动态词接入 `sequel-audit.ts` 自动门禁。

---

## [2026-12-20] feat | 续篇战役正式合入游戏（SAVE_FORMAT 保持 100）

- **条件原语与存档格式（`src/domain/story-condition.ts`、`src/domain/save-format.ts`）**：新增纯无状态加权计数条件 `flag-count`（按 `flags[].weight` 合计并判断 `atLeast` / `atMost`），`SAVE_FORMAT` 保持 100 不变。
- **续篇内容合入（`public/content/campaign.json`、`public/content/maps/{sanctus-church,dark-space-b5a13a13}.json`、`tools/integrate-sequel.ts`）**：通过幂等编译器将 7 处原篇早中期抉择钩子（含 `#60` `event-141` 独自越狱菱形汇合、`#61/#62` `event-142`/`event-147` 禁复活分支与 `event-548` 衔接提示、11 段补丁脚本、15 个标记）与 70 条续篇任务（64 主线 + 6 支线、14 个任务组、187 条事件/脚本、42 场遭遇战、137 处声明式摆放、26 个标记、4 条互斥结局与 1370 句对白/旁白）编入正式战役；同步将 `event-360/361/370/371/546` 战斗事件绑定原图避免跨图劫持、为 `sanctus-church` ↔ `dark-space-b5a13a13` 建立双向空间裂隙出入口（门控 `quest-seq-67: settled`）、将 49 条通关捷径出口规则升级为 `quest-453: settled` 并对通关后放行终末记忆 2 层铁门；全战役规模更新为 422 任务（317 主线 / 105 支线）、199 任务组、859 事件、1198 脚本、1113 舞台与 181 剧情标记。
- **测试基线与文档同步（`tests/quest-workbench.test.ts`、`tests/story-ownership.test.ts`、`tests/story-playback-invariants.test.ts`、`tests/quest-places.test.ts`、`tests/story-quest-matrix.test.ts`、`tests/movement.test.ts`、`docs/story-and-quests.md`、`docs/index.md`、`docs/save-and-cloud.md`）**：升级 `movement.test.ts` 为按分支 CFG 走位校验，同步工作台/归属/演出不变式/地点/奖励矩阵基线计数并保持 `event-141` 防重守卫折叠，更新 Wiki 文档并通过 `lint:wiki` 与 `lint:code`。

---

## [2026-12-19] ingest | 新增剧情对白风格指南与禁用约束文档，完成全量对白清理与工作台分支汇合

- **新增治理文档（`docs/dialogue-style-guide.md`）**：提炼本轮累计 400 余条剧情对白与旁白清理的经验，沉淀 4 条核心铁律、凯恩人设与称呼口径、八大硬性禁止项（含真实正反例）、高频警戒词速查表、旁白与 NPC 编写规范、多文件同步清单与提交前自检项；同步登记至 `docs/index.md` 与 `docs/story-and-quests.md`。
- **同步完成的专项修复**：全局清理凯恩复读/顺路/硬补收尾台词（180 + 7 + 70 条）、清理虚构地图物体与无法呈现的场景描写（105 条）、清理攻略黑话（23 条）、接手复查并清理鲤鱼仙人（`quest-246`）之后全部 131 条改动任务的 138 处违和对白，以及修复 `tools/warrior-viewer/quest-script.ts` 菱形汇合与幂等任务守卫折叠。

---

## [2026-12-19] fix | 统一哥布林监狱 2/3 接取对白并归入艾泽林的家属任务组

- **对白与分组归属（`public/content/campaign.json`、`tools/quest-dialogue-packs/batch4a-side-early.ts`、`tests/fixtures/story-contract-snapshot.json`）**：将「哥布林监狱3」（`offer:quest-34`）接取对白改为与「哥布林监狱2」（`offer:quest-33`）一致；将 `quest-33` 与 `quest-34` 的 `groupId` 并入「艾泽林的家属」（`native-group-32`）并删除空组 `native-group-31`（任务组 186 → 185，存档格式 `SAVE_FORMAT` 保持 100）。同步 `docs/story-and-quests.md` 与 `tests/story-ownership.test.ts`。

---

## [2026-12-18] fix | 修正 11 条事件的任务与世界归属，并同步剧情改动基线

- **全量归属核查与修正（`public/content/campaign.json`）**：排查全部 143 条 `storyQuestIds` 与 82 条 `storyRole: 'world'` 事件，修正 11 条归属：`event-0`（开场白）归入「刺杀格里普顿伯爵」（`grafton-mission`）；`event-119`/`event-120`（礼堂变异修道院院长战与战后）归入「前往人类领地」（`quest-129`）；`event-444`（第 9 章确认拒绝）与 `event-390`（第 11 章确认拒绝）归回「第三个结界石」（`quest-262`）与「消失的艾尔凡」（`quest-339`）；`event-249`/`event-250`（眼球怪栖息地 3 开关）归回「治疗药的材料2」（`quest-216`）；4 条跨任务章节路障（`event-204`、`event-205`、`event-449`、`event-262`）移入 `storyRole: 'world'`。世界事件总数保持 82，存档引用标识不变（`SAVE_FORMAT` 保持 100）。
- **基线提取器与工作台同步（`tools/generate-story-changes-baseline.ts`、`tools/warrior-viewer/story-changes-baseline.ts`、`tools/warrior-viewer/quest-model.ts`、`tests/fixtures/story-contract-snapshot.json`）**：重构前事件 diff 归属改优先读取当前 `head.events` 并移除 `cardinal-summons` 硬编码特判，刷新剧情契约快照与改动基线（仅接入完成台词任务 53 → 54，总改动任务保持 271）；更新 `world-misc` 世界组标题说明。

---

## [2026-12-17] update | 标题页入口重命名与动态布局同步

- **标题页导航与布局（`src/ui/title-menu-controller.ts`、`src/ui/title-cloud-controller.ts`、`src/ui/panels/cloud-save-panel.ts`、`src/session-lifecycle.ts`、`src/application/ports.ts`）**：移除「挑战模式」占位按钮，改为「新的征程 / 重拾旧忆」按是否有本地存档动态布局（无存档时中间为「新的征程」、右侧放「云存档」直达云页；有存档时中间为「重拾旧忆」打开存档槽、右侧为「新的征程」）。云存档关闭按来源返回标题主页或存档槽（下载成功后跳存档槽）；标题页空存档槽不可创建/读取；选职页统一返回标题主页；`saves.subscribe()` 同步触发标题主页重绘。
- **存档契约与文档（`docs/save-and-cloud.md`）**：`SAVE_FORMAT` 保持 100 不变；同步更新 `saves.subscribe()` 自动重绘范围与云存档入口路径说明。

---

## [2026-12-16] fix & chore | 修复全量测试 31 项失败并落地代码级受影响测试同步门禁

- **测试基线修复（17 个测试文件 + `tests/fixtures/story-actor-ledger.json`）**：排查并修复 `npm run test:all` 暴露的全部 31 处失败——补齐 `798f41df` 引入的剧情归属必填字段夹具（4 文件 13 例），同步地图裁剪（`84db76e9`）、挑战模式新增出口（`00ae0003`）、51 任务回滚与单次支线重构（`5e356d69`/`ed53af8b`/`4d4f9661`）、声明式世界规则迁移（`1553cc98`/`b3e998a1`/`3d4ba7e8`）与 batch2 对白变更的 12 个内容/行为测试预期，并将 `tests/composition-services.test.ts` 中 `installDisplayResumeRecovery` 的真实时钟 `setTimeout` 竞态改为确定性 `t.mock.timers`。
- **代码级测试同步门禁（`tools/test-affected.ts`、`tools/setup-hooks.ts`、`.githooks/pre-commit`、`.githooks/pre-push`、`tools/lint-code.ts`、`tools/test.ts`、`tools/deploy.ts`、`src/application/world-campaign-validation.ts`）**：用自动化静态逆依赖图、符号级 `public/content/` 桶映射（含动态 `world.maps[].file` 与夹具/工具引用）和 Git 钩子替代 `AGENTS.md` 纯文字约定——`pre-commit` 自动跑增量 `lint:code`、类型/内容/Wiki 校验与受影响测试，`pre-push` 与 `deploy` 强制跑 `--mode=full` 无延后全集；同时导出 `parseTypedCampaign(value: ParsedCampaign)` 防止强类型夹具漏填归属字段。
- **门禁自测与历史回放验证（`tests/test-affected.test.ts`、`tests/code-lint.test.ts`、`tests/test-runner.test.ts`）**：验证全部 `public/content/*.json` 与 `tests/` 内容读取 helper 注册无遗漏、历史破坏性提交（`798f41df`、`00ae0003`、`84db76e9`、`5e356d69`）100% 命中对应测试，并在临时工作树中实测 `.githooks/pre-commit` 拦截未同步测试的提交并在补齐测试后放行。

---

## [2026-12-16] feat | 新增「剧情改动工作台」标签页，双栏对照原版与当前剧情改动

- **确定性基线提取器与只读数据层（`tools/generate-story-changes-baseline.ts`、`tools/warrior-viewer/story-changes-types.ts`、`story-changes-baseline.ts`、`story-changes-notes*.ts`）**：从原版基线（`7f5578b6`）与重构前基线（`5e356d69`）对比当前 `public/content/` 生成 271 条任务改动与 5 项世界机制迁移的只读基线快照（精确归因 38/38 条防重刷新规则、48/48 项任务道具掉率调整、1 处敌人名称勘误与 2 张地图 11 处退役地面拾取点清理），并为 129 条重构任务与 3 条支线第 5 批任务补齐 132 条以 `HEAD` 实情为准的人工原版/现版对照摘要。
- **双栏对照界面与统一工作台导航（`tools/warrior-viewer/story-changes.{html,css}`、`story-changes-model.ts`、`story-changes-main.ts` 及全部 5 个工作台 HTML `.workbench-tabs`）**：在动作、任务剧情、天气与地图连接工作台顶部统一接入第 5 个标签页「剧情改动工作台」（`http://localhost:4003/tools/warrior-viewer/story-changes.html`）；提供 6 类筛选、关键词搜索、`含仅接入完成台词（+53）` 开关、双栏「原版是啥」vs「现在咋改的」实时对照卡、可折叠新增/改写剧本卡片及一键跳转 `quests.html#<序号>`。
- **回归测试与文档同步（`tests/story-changes-workbench.test.ts`、`tools/warrior-viewer/AGENTS.md`、`docs/index.md`、`docs/story-and-quests.md`）**：覆盖全量 271 条任务与 5 项世界机制迁移的零内部 ID/控制码泄露、132 条人工摘要全覆盖、代表性改动核验及 5 个工作台 `.workbench-tabs` 一致性断言；`node tools/generate-story-changes-baseline.ts --check`、`npm run typecheck`、`npm run typecheck:tools`、`npx tsc --noEmit -p tools/warrior-viewer/tsconfig.json`、`npm run lint:code`、`npm run lint:wiki` 与工作台单测全部通过。

---

## [2026-12-15] refactor | 存档格式定为 100，删除旧档迁移

- **存档（`src/domain/save-format.ts`、`src/domain/save-game.ts`）**：`SAVE_FORMAT` 改为 100，读档只接受这一版本；小于 100 的记录按过旧处理，本地槽位为空、云端恢复报错，大于 100 的记录提示先更新游戏。删除 `save-migrations.ts` 与只服务旧版本的任务改造迁移文件，历史存档不再升级。
- **契约门禁（`tools/audit-story-contract.ts`）**：删改存档引用标识或已有任务目标仍需递增 `SAVE_FORMAT`，升版本时不再要求迁移链，直接更新基线即可。
- **测试**：删除迁移专项测试，改写存档、云端和标题页断言，确认 100 可读写、99 与 16 不被升级、101 被拒绝。
- 验证：`npm test -- tests/save-game.test.ts tests/saved-game.test.ts tests/cloud-save.test.ts tests/cloud-save-sync.test.ts tests/title-save-entry.test.ts tests/story-contract.test.ts`（108/108）；`npm run typecheck`、`npm run typecheck:tools`、`npm run lint:code`、`npm run lint:wiki` 通过。

---

## [2026-12-15] feat | 单次支线 43 条去刷子化重构与融合器台词润色并升档 SAVE_FORMAT = 16

- **内容（`public/content/campaign.json`、`public/content/drops.json`、地图 JSON）**：完成方案第五节 43 条单次支线——30 条转为单场锁区遭遇战（`StoryEncounter` + `barriers`，败退撤墙可重打），其中 `quest-171`/`quest-300`/`quest-470` 战后原地结清、`quest-303` 战斗胜利直发 3+3 修剑材料；13 条改为原生精英/1 至 2 目标短猎或保留 `targetChanges` 的低频残血活捉（`quest-92` 2 只、`quest-94` 1+2、`quest-231` 1 只、`quest-282` 1+1）；`quest-37/66/69/72/89/130/132/279` 修正活动图并配置精英/普通必掉或换敌目标；`quest-170/171/181/225/477` 移除 `KNOWN_REMOVALS` 旧登记；新增 7 条 `enemyRules` 防双精英并在离开任务后恢复；清理矿山地下2层 6 处与黑帽仓库 5 处退役 `questItemSpawns`。第六节 9 条可重复融合器支线只润色 `offer` 台词，目标、奖励、`completeText` 与 `repeat` 机制不变。
- **存档与测试（`src/domain/quest-overhaul-batch7-v16.ts`、`tests/main-quest-overhaul-side.test.ts`、`tests/save-migrations.test.ts`）**：`SAVE_FORMAT = 16`，登记严格幂等 `saveMigrationV15ToV16`（29 个 story 任务清空目标、短猎/活捉数量收束并转 ready、换敌任务进度归零、清退 20 种退役支线任务物品与 11 个退役生成器、收束进行中任务道具余量并归零事件索引）；新增 43 条任务静态契约与全量遭遇战/短猎 E2E，同步对话包（119 条幂等）、契约快照与演员台账。
- 验证：`npm run validate:content`、`npm run story:audit`、`npm run audit:stage-maps`、`node tools/wire-complete-text.ts --check`、`node tools/apply-quest-dialogues.ts --check`、`node tools/derive-quest-places.ts --check`、`npm run audit:story:fast`、`npm test -- tests/main-quest-overhaul-side.test.ts tests/save-migrations.test.ts tests/quest-redesign-batch5.test.ts`、`npm run typecheck`、`npm run lint:code` 通过。

---

## [2026-12-15] feat | 终局三组大型任务链 14 个任务重构并升档 SAVE_FORMAT = 15

- **内容（`public/content/campaign.json`、`public/content/drops.json`）**：重构 `quest-490` 至 `quest-503` 三组终局任务链，目标压缩为短猎/单场遭遇战，修正活动图与 `completeText`，删除重复的 `next:quest-498:quest-502` 链式脚本并让 `complete:quest-498` 直接弹层收尾；提高狼牙、粘液怪之结晶、蝙蝠翼、坚硬头骨与黑汁掉落阈值至 100。
- **存档与测试（`src/domain/quest-overhaul-batch6-v15.ts`、`tests/main-quest-overhaul-endgame.test.ts`）**：`SAVE_FORMAT = 15`，登记 `saveMigrationV14ToV15`（终局 14 任务目标上限收束、清退退役脚本运行、归零 `pendingOccurrences`）；新增 14 任务静态断言与三条链/循环重置 E2E，同步对话包与契约快照/演员台账。
- 验证：`npm run validate:content`、`npm run audit:story:fast`、`npm test -- tests/main-quest-overhaul-endgame.test.ts tests/save-migrations.test.ts`、`npm run lint:code` 通过。

---

## [2026-12-15] feat | 凯恩的记忆 25 个任务重构并升档 SAVE_FORMAT = 14

- **内容（`public/content/campaign.json`、`public/content/drops.json`、`public/content/battle.json`）**：记忆 25 任务目标数量与描述、12 组入口对白与祭坛旁白/凯恩回应、怪物与 Boss 名称修正；1/3 层碎片阈值上调至 100，2/4 层补充原生怪 100% 保底；`battle.json` 修正「变异的丧尸」名称。
- **存档与测试（`src/domain/quest-overhaul-batch5-v14.ts`、`tests/main-quest-overhaul-memory.test.ts`）**：`SAVE_FORMAT = 14`，登记 `saveMigrationV13ToV14`（25 任务目标上限收束，已达标 active 转 ready）；覆盖静态断言、掉落/采集点与灵界祭坛全流程 E2E。
- 验证：`npm run validate:content`、`npm run audit:story:fast`、`npm test -- tests/main-quest-overhaul-memory.test.ts tests/save-migrations.test.ts`、`npm run lint:code` 通过。

---

## [2026-12-15] feat | 主线任务去刷子化 Phase 4（第 8 章至终章 8 个任务）并升档 SAVE_FORMAT = 13

- **内容（`public/content/campaign.json`）**：重构第 8 章至终章 8 个主线任务，新增 11 条遭遇战事件（含 `quest-285` 两波守点、`quest-317` 两步取木+桥头护工），修正「解毒魔法」错译与「忘却之屋」错字。
- **存档与测试（`src/domain/quest-overhaul-batch4-v13.ts`、`tests/main-quest-overhaul-phase4.test.ts`）**：`SAVE_FORMAT = 13`，登记 `saveMigrationV12ToV13`（清空 8 个 story 目标、清退 10 种退役物品），新增 8 个 E2E。
- 验证：`npm run validate:content`、`npm run audit:story:fast`、`npm test -- tests/main-quest-overhaul-phase4.test.ts tests/save-migrations.test.ts`、`npm run lint:code` 通过。

---

## [2026-12-15] feat | 主线任务去刷子化 Phase 3（第 7 章共 10 个任务）并升档 SAVE_FORMAT = 12

- **内容（`public/content/campaign.json`）**：重构第 7 章 10 个主线任务，新增 9 条遭遇事件与 4 条 `enemyRules`，`quest-248`/`quest-261` 保留 `targetChanges` 并把目标压缩至 2。
- **存档与测试（`src/domain/quest-overhaul-batch3-v12.ts`、`tests/main-quest-overhaul-phase3.test.ts`）**：`SAVE_FORMAT = 12`，登记 `saveMigrationV11ToV12`（清空 story 目标、压缩活捉数量、清退 11 种退役物品），更新 `story-capture-target` 为单趟 2 只并保留 7 只合成夹具不变量测试。
- 验证：`npm run validate:content`、`npm run audit:story:full`、`npm run test:content-build`、`npm run lint:wiki`、`npm test -- tests/main-quest-overhaul-phase3.test.ts tests/save-migrations.test.ts` 通过。

---

## [2026-12-14] refactor | 删除旧挑战压测模式并保留标题页入口占位

- **删除范围**：移除旧挑战模式（`pressureMode` 压测）的独立生命周期、随机刷怪、阵亡自动复活、场内调试面板和专属领域模块（`src/domain/pressure-enemies.ts`、`src/pressure-lifecycle.ts`、`src/ui/pressure-debug-panel.ts`、`tests/pressure-mode.test.ts`）；同步清理会话/存档/检查点守卫、`SaveWorldReason` 的 `pressure` 分支、战斗奖励与敌人最大生命覆盖字段，以及标题页隐藏连点计数。
- **保留与边界**：标题页「挑战模式」按钮保留并改为可用的空操作入口，供后续重做接入；GM 调试、`debugOnly` 职业规则、竞技场地图内容与主线行为保持不变，`SAVE_FORMAT` 不变。
- **验证**：`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki`、相关单测与 `npm run build` 通过。

---

## [2026-12-14] feat | 主线任务去刷子化重构 Phase 2（第 4–6 章共 11 个任务）并升档 SAVE_FORMAT = 11

- **主线重构范围（`public/content/campaign.json`）**：延续凯恩冷峻人设、零换皮假道具、零修改 `drops.json`/`items.json`/地图 JSON 与严丝合缝衔接原版过场的红线，完成第 4–6 章全部 11 个主线「击杀/收集」任务重构——「雷顿的委托」（`quest-102`，封锁地下城 2 夺封存药匣并埋雷顿异样伏笔）、「打通地下训练场的路」（`quest-105`，出口通道击溃骷髅头领封锁小队并屏蔽同图野生头领防双怪）、「降灵术的材料」（`quest-109`，赤草林地速猎黑狼红蛇群取凝血祭材）、「怪人的剑」（`quest-117`，神秘之泉击败传说银狼夺整块高纯钛金母矿并屏蔽野生银狼）、「装扮成骨之兽人」（`quest-119`，沼泥熊巢战并完整保留 `event-104`/`105` 哨所拦路）、「肉身的碎片」与「灵魂碎片」（`quest-175` / `quest-176`，灵界双容器前生死试炼战）、「野草莓」（`quest-183`，艾多伦丛林莓丛护摘战）、「黑帽盗贼团根据地的战斗」（`quest-188`，根据地前场伏兵围杀战直连 `event-213`）、「蝎子地狱」（`quest-196`，亡者迷宫 2 毒蝎突围战直连 `event-424`）、「解毒剂的材料」（`quest-197`，100% 保留 v8 `event-quest-198-well` 古井打水并新增蓝毒蛛护根战，打水与讨伐双顺序自由汇合）。全战役扩展至 618 事件（536 任务 + 82 世界）、958 脚本、775 舞台、429 摆放、91 条 `enemyRules`、90 个标记与 95 场锁定遭遇（628 条 `barriers`）。
- **对白包与基线同步（`tools/quest-dialogue-packs/batch3-main-accept.ts`、`tests/fixtures/`）**：同步 `quest-102` 与 `quest-105` 接取对白包，保持 120 条数据包幂等且工作台缺口为 0；更新 `story-contract-snapshot.json` 与 `story-actor-ledger.json`，并从 `tests/quest-enemy-story-removals.test.ts` 移除不再存在的 6 条 `quest-102`/`quest-109`/`quest-188` 旧清场登记。
- **`SAVE_FORMAT = 11` 迁移与回归覆盖（`src/domain/save-format.ts`、`src/domain/main-quest-overhaul-v11.ts`、`src/domain/save-migrations.ts`、`tests/main-quest-overhaul-phase2.test.ts`）**：登记严格幂等的 `saveMigrationV10ToV11`（复用 `v10`/`v9` 通用清退与补水工具将 11 个任务目标全部对齐 `{}` 并保留原状态，`quest-197` 处于 `ready` 且缺水时自动补发 1 桶 `pure-water`，清退 14 种已退役独占物品的背包、快捷栏与地面掉落/生成器 `dropId` 同时保留 `pure-water`，并将 `pendingOccurrences.nextEventIndex` 归零），补齐全部 11 个任务（含败退重打与 `quest-197` 双顺序）无头 E2E 测试。

---

## [2026-12-14] feat | 主线任务去刷子化重构 Phase 1（序章至第 3 章共 8 个任务）并升档 SAVE_FORMAT = 10

- **主线重构范围（`public/content/campaign.json`）**：以贴合凯恩暗杀者人设、零换皮假道具、严丝合缝衔接原版过场与保留全部核心奖励为红线，完成序章至第 3 章全部 8 个主线「击杀/收集」任务重构——「贝勒塞骑士团的制服」（`knight-uniform`，地下训练场 2 失控试验体试炼战）、「孤立的格鲁曼」（`quest-11`，坡口狼王围攻现场破围，败退可重打）、「哥布林厨师」（`quest-29`，亮刀逼供护卫战 / 1 银币买路双手段交涉，缺钱回环不锁死）、「艾伦尼士兵的奇袭」（`quest-39`，城堡侧翼警卫队长合围斩首战，`event-51` 改由战后触发防中途断战）、「升降机的动力」（`quest-49`，矿坑工棚电极箱守卫战）、「尼罗妮蒂的妙招」（`quest-58`，荒野仙人掌母株速战并屏蔽同图野生 Boss 防双怪）、「被抢的交易品」（`quest-76`，德罗斯洞穴真假魔箱突袭并埋红帽盗贼团押运签伏笔）、「击退黛罗斯沼泽蛇」（`quest-77`，保留 `event-131` 密谋并在湿地 2 荒废商道清剿蛇巢识破贝恩拖延）。全战役扩展至 606 事件、946 脚本、752 舞台、423 摆放、77 条 `enemyRules` 与 85 个标记；`drops.json`、`items.json` 与全部地图 JSON 零改动。
- **对白包与完成台词同步（`tools/quest-dialogue-packs/batch3-main-accept.ts`、`tools/complete-text-wiring.ts`）**：移除 `quest-29` 的普通接取包条目，同步 `quest-11` 与 `quest-49` 接取对白，登记 `quest-11`/`quest-29` 为 `drop-covered`；全部 120 条数据包幂等且工作台缺口为 0。
- **`SAVE_FORMAT = 10` 迁移与回归覆盖（`src/domain/save-format.ts`、`src/domain/main-quest-overhaul-v10.ts`、`src/domain/save-migrations.ts`、`tests/main-quest-overhaul-phase1.test.ts`）**：登记严格幂等的 `saveMigrationV9ToV10`（保留 `knight-uniform`/`quest-49`/`quest-58`/`quest-76`/`quest-77` 的 `ready`，重置 `quest-11`/`quest-39` `ready → active` 与 `quest-29` `active|ready → available`，清退 7 种退役专属任务物品的背包与地面掉落并解绑生成器 `dropId`，清退退役脚本运行并将 `pendingOccurrences.nextEventIndex` 归零）；刷新契约与演员台账基线并补齐全部 8 个任务的无头 E2E 测试。

---

## [2026-12-14] refactor | 全量回滚 51 个改造任务至原版玩法与剧情并升档 SAVE_FORMAT = 9

- **范围与保留边界**：回滚全部 51 个历次任务改造（26 个主线任务 + 25 个支线任务及邻接 `quest-275`）至原版玩法、目标与剧情，同时完整保留后续架构与非改造层——三层声明式世界模型、显式剧情归属、`derive-quest-places`、`wire-complete-text`、`migrate-lit-narration`、v8 日志外任务退役（352 条正式任务 + 82 条世界事件）、主线节拍对白补全及 `tools/quest-dialogue-packs/` 哑巴接取/交付对白包（仅微调 8 条引用回滚玩法的文案，并补齐 7 个回滚支线与 `next:quest-94:quest-95` 的普通哑巴接取对白，保持 121 条数据包幂等且工作台缺口为 0）。
- **内容与资产恢复（`public/content/{campaign,items,drops}.json`、`public/content/maps/*.json`）**：恢复 `roderick-s-gold` 物品、`drops.json` 4 处任务掉落与 3 张地图刷怪点；`campaign.json` 清理 61 条改造事件（`658 -> 597`）、63 处改造摆放（`483 -> 420`）、2 条静态显隐规则（`162 -> 160`）、4 场改造遭遇战、95 个改造标记（`177 -> 82`）与 33 个改造选择，脚本重接后收敛至 940 段（734 张舞台）。
- **`SAVE_FORMAT = 9` 与防软锁迁移（`src/domain/save-format.ts`、`src/domain/quest-rollback-v9.ts`、`src/domain/save-migrations.ts`、`src/application/saved-game.ts`）**：升级 `SAVE_FORMAT` 至 `9` 并登记严格幂等的 `saveMigrationV8ToV9`，重置 31 个目标变更任务回原版目标与状态，针对「解药」(`quest-214`)、`quest-216`、`quest-192` 与 `quest-224` 实施防软锁物品补发与战中/战后非重复遭遇恢复，保护 `quest-93/94/95` 分支进度并清退全部退役事件/脚本节点/摆放/遭遇/标记/选择与 `q76-trace-2` 宝箱消耗记录；移除 `saved-game.ts` 中失效的 `CONTENT_GOAL_RESETS`。
- **契约、测试与文档同步**：刷新 `tests/fixtures/story-contract-snapshot.json` 与 `tests/fixtures/story-actor-ledger.json`；删除 7 个失效改造专属测试，更新 11 个相关测试并新增 v8→v9 软锁恢复与幂等回归；同步更新 [AGENTS.md](../AGENTS.md)、[src/domain/AGENTS.md](../src/domain/AGENTS.md)、[tools/warrior-viewer/AGENTS.md](../tools/warrior-viewer/AGENTS.md)、[index.md](index.md)、[save-and-cloud.md](save-and-cloud.md) 与 [story-and-quests.md](story-and-quests.md)。

---

## [2026-12-14] feat | 雨雪降水天气接入正式游戏运行时并统一工作台渲染源

- **416 张地图气候归类与降水共存规则（`src/domain/weather-climate.ts`、`src/domain/weather-precipitation.ts`、`src/domain/weather.ts`）**：基于全量 416 张地图底图视觉与结构核验，显式划分 47 张雪地室外地图（`SNOW_MAP_IDS`，常驻下雪）、106 张非沙漠/非测试室外地图（`OUTDOOR_RAIN_MAP_IDS`，正式探索进图以 `0.35` 概率随机下雨，剧情舞台关闭随机下雨保持确定性）与 263 张室内/洞穴/地下/沙漠/测试地图（不下雨雪）。新增 `weatherPlacementAllowedWithPrecipitation` / `filterWeatherPlacementsForPrecipitation`：下雨时抑制同图 `sunbeam` 与 `sunspot`，保留 `fog`、`shade`、`lantern-glow`、`cloud-shadow` 共存；下雪保留原有环境摆放。不改地图内容 JSON，不升 `SAVE_FORMAT`。
- **共享程序化降水渲染层与场景生命周期（`src/rendering/depths.ts`、`src/rendering/weather-precipitation.ts`、`src/rendering/map-weather.ts`、`src/scenes/world-entry.ts`、`src/scenes/world-scene.ts`、`src/scenes/story-stage-scene.ts`）**：将雨丝/四帧地面溅射水花与冷蓝镶边四帧飘雪/三层景深摇曳/落地轻融提升为游戏与工作台共用的程序化粒子层；下落粒子画在 `MAP_WEATHER_PRECIPITATION_DEPTH = 10000.6` 并按地图边界裁切防止黑边溢出，地面溅射与轻融画在 `MAP_WEATHER_GROUND_DEPTH = -9999` 位于物件、角色与树冠之下；`WorldScene` 在失控与剧情遮挡（`setStageOccluded`）时暂停天气推进，`WorldEntry` / `StoryStageScene` 按 `mapWeather.active` 订阅 `displaySettings.weather` 实现延迟物化与实时显隐。
- **工作台去重与回归覆盖（`tools/warrior-viewer/weather-model.ts`、`weather-preview.ts`、`weather-main.ts`、`tests/weather.test.ts`、`tests/weather-workbench.test.ts`）**：工作台直接复用 `src/domain/weather-precipitation.ts` 与 `src/rendering/weather-precipitation.ts`（删除约 700 行重复实现），补齐 416 地图气候目录、共存规则、延迟物化与遮挡暂停回归测试，同步更新 [ui-and-rendering.md](ui-and-rendering.md)、[audio-and-assets.md](audio-and-assets.md) 与目录级 `AGENTS.md`。

---

## [2026-12-14] feat | 工作台统一分类选项卡并新增天气效果预览页

- **统一顶部选项卡（`tools/warrior-viewer/index.html`、`quests.html`、`weather.html`、`style.css`）**：动作工作台、任务剧情工作台与天气效果工作台顶部改为同一排 `.workbench-tabs` 链接选项卡（动作工作台 / 任务剧情工作台 / 天气效果工作台），当前页用 `aria-current="page"` 高亮，替换原来两页之间的文字跳转链接。
- **天气效果工作台（`tools/warrior-viewer/weather.html`、`weather.css`、`weather-model.ts`、`weather-preview.ts`、`weather-main.ts`）**：新增只读预览页 `http://localhost:4003/tools/warrior-viewer/weather.html`，在雪原、浓雾森林、草原与纯色背景上实时预览天气。雾、云影、阳光光束、阳光光斑、灯光、阴影六种原版效果直接复用 `src/domain/weather.ts` 与 `src/rendering/weather-textures.ts` 的纹理、混合方式与漂移速度，保证与游戏内一致。
- **雨雪粒子原型与参数调节**：雨、雪在工具内用 Phaser 粒子程序化生成纹理与运动，支持强度、大小、不透明度、风力与下落速度实时调节；雨雪只存在于天气预览层，不接入游戏运行时，不改 `src/domain/weather.ts`、`src/rendering/map-weather.ts`、`src/rendering/weather-textures.ts`，不新增内容字段，`SAVE_FORMAT` 保持不变。
- **文档同步**：更新 [tools/warrior-viewer/AGENTS.md](../tools/warrior-viewer/AGENTS.md) 与 [audio-and-assets.md](audio-and-assets.md)。

---

## [2026-12-14] feat | 任务剧情工作台全量同步 v8 剧情架构（世界事件、语义标记与游玩时间线）

- **语义标签与剧本渲染（`tools/warrior-viewer/quest-format.ts`、`tools/warrior-viewer/quest-script.ts`）**：建立遭遇战元信息表与全量 177 个剧情标记（`flag`）的内容图谱自动推导，彻底消除「这个剧情印记」「一个剧情印记」「战斗中触发」「世界状态符合要求」「场景物件发生了变化」「一段前置剧情」等退化文案；补齐 `waitEncounter` 地图/敌人/场地封锁、`source: 'near'` 地图名与同图多机关消歧编号、`world.map` 地图条件及 `remove-enemy` / `actor-appearance` / `party-buff` 即时世界命令的可读中文翻译。
- **世界剧情组与掉落规则建模（`tools/warrior-viewer/quest-model.ts`）**：将全部 82 条 `storyRole: 'world'` 世界事件聚合成 9 个主题世界剧情组（终局与片尾、凯恩的记忆入口与 1–5 层、流放之地 6–7 层机关、其他世界机关与确认拒绝分支），按事件条件自动关联 3 条 `campaign.itemDropRules` 钥匙掉落规则，与 352 条正式任务（主线 253、支线 99）合计 100% 覆盖 `campaign.events` 全部 658 条事件。
- **游玩时间线与页面交互（`tools/warrior-viewer/quest-model.ts`、`tools/warrior-viewer/quests.html`、`tools/warrior-viewer/quests-main.ts`、`tools/warrior-viewer/quests.css`）**：任务详情「一眼看全」补齐可接取 / 进行中 / 待交付三段地点，事件按依赖拓扑与自然序号排布为「接取剧情 → 途中推进与关卡事件 → 交付剧情 → 交付后剧情」并区分「推进事件」「关卡场景」「可重复」徽章；左栏新增 `世界剧情` 筛选（`全部 / 主线 / 支线 / 世界剧情`，`全部` 态搜索同时命中世界剧情组），支持 `#1..#352` 与 `#world-<组键>` 哈希路由及世界剧情组详情页。
- **门禁覆盖与文档同步**：`tests/quest-workbench.test.ts` 覆盖 658 事件与 3 条 `itemDropRules` 全覆盖、零退化文案、零内部 ID 泄露及代表性时间线与机关断言；清除文档中过时的 487 任务与日志外口径，同步更新 [tools/warrior-viewer/AGENTS.md](../tools/warrior-viewer/AGENTS.md)、[story-and-quests.md](story-and-quests.md) 与 [index.md](index.md)。

---

## [2026-12-13] refactor | 彻底退役全部 135 条日志外任务并升档 SAVE_FORMAT = 8

- **根因与架构收束**：历史导出的 135 条 `journal: false` 日志外任务把关卡伏兵/Boss 计数（57 条）、路障/铁门/开关/确认门/对话触点（31 条）与剧情/记忆层/问答开关（47 条）伪装成任务条目，导致领域模型充斥 `journal`/`internal` 特判、剧情归属割裂（如「刺杀格里普顿伯爵」被拆成 4 条任务）且多图路障易串图。
- **最小原生引擎原语**：
  - `StoryCondition` 新增 `{ type: 'encounter', encounter, status }`（按 `encounterRevision` 缓存并同步支持 `instanceId` 与 `definitionId` 可重复遭遇）；
  - `StoryCommand` 新增 `{ type: 'exp-give', amount }`（与 `QuestBook` 共享经验发放口径并纳入 `['hero', 'skills', 'party']` 原子回滚）；
  - `Campaign` 新增声明式 `itemDropRules`（`exile-door-1..3-key`），由 `SessionQuestCoordinator.questDropRequirements` / `questItemPickupRemaining` 与校验器统一消费。
- **全量内容迁移与 `SAVE_FORMAT = 8`**：建立单一事实源 `src/domain/off-journal-migration-v8.ts` 与确定性迁移脚本 `tools/eliminate-off-journal-quests.ts`，全量改写 `public/content/campaign.json`（任务 `487 -> 352`、分组 `230 -> 186`、事件 `653 -> 658`、脚本 `997 -> 998`、舞台 `799 -> 804`、跨组事件 `211 -> 96`、新增 80 个单布尔语义 `story:*` 标记）；全部原属日志外任务的途中演出、拆路障与战斗事件归入所属真实任务的 `storyEventIds`（记忆层与放逐之地标为 `storyRole: 'world'`）。递增 `SAVE_FORMAT` 至 `8` 并登记 `saveMigrationV7ToV8`（涵盖击杀瞬间 `ready` 自动续播战后事件、不覆盖 `active` 遭遇、`pendingOccurrences` 索引归零防越界与排除 `waiting` 事件）。
- **彻底删除旧抽象与门禁刷新**：从 `src/domain/`、`src/application/`、`src/ui/` 与 `tools/`（含任务工作台 `tools/warrior-viewer/`）移除 `journal?: boolean`、`completion: 'internal'`、`questInJournal`、`journalVisible`、`deliverablesFor` 与 `TERMINAL_LANDMARKS`，校验器严格拒绝未定义字段 `journal`；刷新 `story-contract-snapshot.json` 与 `story-actor-ledger.json`；新增 `tests/off-journal-runtime-e2e.test.ts` 与 `tests/save-migrations.test.ts` v7→v8 全场景回归，并在 `tests/story-negative-matrix.test.ts` 新增近身路障/门/开关跨图隔离矩阵（负向矩阵 4）。同步更新 [AGENTS.md](../AGENTS.md)、[story-and-quests.md](story-and-quests.md)、[save-and-cloud.md](save-and-cloud.md)、[tools/AGENTS.md](../tools/AGENTS.md) 与 [tools/warrior-viewer/AGENTS.md](../tools/warrior-viewer/AGENTS.md)。

---

## [2026-12-13] fix | 按剧情阶段与世界可达性收窄 144 处跨阶段任务地点并纳入快速门禁

- **根因**：`public/content/campaign.json` 中历史生成的 `quest.places.available` / `places.ready` 把跨章节迁徙 NPC（如卓拉德、费罗赛普妮、亚努斯、贝恩、雷顿、艾伦尼追击队长等）在全战役出现过的所有地图以及事件前置的多余地图全部汇总进了 `alternatives`，导致工作台显示未来阶段地图、运行时 `session-quests.ts` 交付/接取门禁过宽（如 `quest-230`/`quest-233` 原本可在第 2 章警卫哨所 3 层跨图触发）、`story-entry.ts` 预热无关剧情脚本。
- **结构化工具与门禁（`tools/derive-quest-places.ts`、`tests/quest-places.test.ts`）**：新增幂等推导与审计工具（`--report`/`--check`/`--apply`），基于地图出口与 `exitRules` 连通、战斗刷怪/遭遇战、事件/选择/标记、同 NPC 优先交付规则与同步 `source: 'quest'` 支配闭包，以三值逻辑过滤 `campaign.placements` 与 `entityRules`，并按脚本控制流（CFG）定位完成/接取命令的真实执行舞台同时过滤已激活空操作事件。全量收窄 144 处跨阶段地点后，487 个任务的 `ready` 多图数从 89 归零，`available` 多图数从 55 归零（`SAVE_FORMAT` 保持 7 不变）。
- **测试、基线与文档**：`tests/quest-places.test.ts` 含多图与错误单图反作弊种子测试并接入 `npm run audit:story:fast`；刷新 `tests/fixtures/story-contract-snapshot.json`（仅 `quest.*.places` 变更，`saveIdentity` 零改动）；同步更新 `tests/quest-remodel-batch1.test.ts` 中 `quest-230`/`quest-233` 到真实地图罗尼恩村、`tests/quest-ready-map-gate.test.ts` 用合成战役测试多图交付门禁并锁定 `quest-115` 仅在守备哨所亮起，并在 `tests/quest-workbench.test.ts` 锁定「刺杀格里普顿伯爵」待交付地点为「黑暗骑士团营地」；同步更新 [story-and-quests.md](story-and-quests.md) 与 [tools/AGENTS.md](../tools/AGENTS.md)。

---

## [2026-12-13] feat | 全量补齐 123 处任务工作台对白缺口（487 个任务缺口清零）

- **对白注入工具与数据包（`tools/apply-quest-dialogues.ts`、`tools/quest-dialogue-packs/`）**：新增幂等对白注入工具（`--check`/`--apply`），按完整对白字段（正文、说话人、演员、立绘、表现模式）校验幂等，拒绝控制码非法、内部 ID 泄露、节点部分重叠重复追加、脚本覆盖冲突、缺发布人/交付人、日志外 `quest-popup` 与终态路标脚本注入。按五批（Batch 2 静默交付与日志外接取、Batch 3 全部 28 个主线接取、Batch 4a 29 个早中期支线、Batch 4b 31 个中后期与链式支线、Batch 4c 12 个巴文迪猎人与 11 个保留说话人「融合器」的系列支线）共登记并注入 123 条对白数据包。
- **按幕布状态结构化判定旁白（`tools/migrate-lit-narration.ts`、`tools/wire-complete-text.ts`）**：移除手写黑幕白名单，改为按脚本节点图实时推进 `fade.opacity > 0` 状态判定 `'screen'` / `'narration'`（保留 `$D` 黑字场景），自动修正 5 处黑幕下被误迁为底部旁白的结算台词与 1 处亮地图残留 `screen`，并将 `quest-168` 结算台词归还卓拉德 NPC 对白；最终黑幕/白幕旁白 69 处、亮地图系统旁白 79 处均保持幂等。
- **工作台与校验加固（`tools/warrior-viewer/quest-model.ts`、`src/application/story-performance-validation.ts`）**：收紧 `postCompleteEvents` 仅匹配单一任务 `completed` 且无其他汇聚门控的即时后续事件，并同步纳入 `completeScriptNames` 以对齐 `CompleteTextStatus`；校验器收紧 `line.portrait == null` 拒绝空串立绘。
- **内容与契约基线（`public/content/campaign.json`、`tests/fixtures/story-contract-snapshot.json`、`tests/fixtures/story-actor-ledger.json`）**：总脚本数从 914 增至 997（舞台保持 799，存档格式 `SAVE_FORMAT` 保持 7 不变）；487 个任务的工作台缺口由 123 降至 0（顺序违例 0）。
- **测试与文档**：更新 `tests/quest-workbench.test.ts`、`tests/story-performance.test.ts`、`tests/quest-redesign-batch5.test.ts`、`tests/formal-ui-narration.test.ts` 并新增 `tests/apply-quest-dialogues.test.ts`，同步 [story-and-quests.md](story-and-quests.md) 与 [tools/AGENTS.md](../tools/AGENTS.md)。

---

## [2026-12-13] feat | 底部系统旁白能力、72 处亮地图旁白迁移与任务工作台缺口口径升级

- **类型与校验（`src/domain/content.ts`、`src/application/world-campaign-validation.ts`、`src/application/story-performance-validation.ts`）**：`DialogueLine.presentation` 扩展为 `'screen' | 'narration'`；`story-performance-validation.ts` 校验所有 `dialogue` 与 `choice.options[].lines`，强制 `'screen'` 与 `'narration'` 旁白必须满足 `actor === null`、`!portrait` 且 `speaker === ''`。
- **底部系统旁白渲染（`src/ui/formal-ui-view.ts`、`tests/formal-ui-narration.test.ts`）**：`presentation: 'narration'` 兼容复用现有底部对话框（原 `#f5eedf` 字色、24px、无立绘左对齐 `{ x: edges.left + 30, y: 478, width: usable - 60, lines: 3 }`），与角色对白共享 `'box'` 外壳避免切换时重建黑框，并显式隐藏立绘与说话人；`'screen'` 黑幕无框 28px 居中样式保持不变。
- **亮地图旁白迁移（`tools/migrate-lit-narration.ts`、`tools/wire-complete-text.ts`、`public/content/campaign.json`）**：新增幂等迁移工具 `--check`/`--apply`，保留 16 个黑幕脚本/节点共 65 处 `presentation: 'screen'`，将其余 72 处亮地图旁白迁为 `presentation: 'narration'`；`wire-complete-text.ts` 的 `keep-narration` 同步输出 `presentation: 'narration'`。
- **任务工作台（`tools/warrior-viewer/quest-model.ts`、`quest-script.ts`、`quests-main.ts`）**：缺口列表不再计入纯日志外任务与 5 个日志外终态路标（仍保留日志外徽章/提示与交付卡片说明）；新增 `postCompleteEvents` 索引，将 15 个交付后立即触发 `source: 'quest'` `completed` 后续事件的任务归入交付卡片「完成后触发」（且不在推进剧情重复显示），不再误报交付缺口；`CompleteTextStatus` 新增 `'narration'`（已作为系统旁白写入交付剧情）并将 `'screen-narration'` 更新为「已作为黑幕旁白写入交付剧情」，剧本说话人标签区分「系统旁白」「黑幕旁白」与「旁白」。当前 `workbench.total.withGaps === 123`。
- **测试与文档**：同步 `tests/formal-ui-narration.test.ts`、`tests/story-performance.test.ts`、`tests/quest-redesign-batch5.test.ts`、`tests/quest-workbench.test.ts`，以及 [story-and-quests.md](story-and-quests.md) 与 [tools/warrior-viewer/AGENTS.md](../tools/warrior-viewer/AGENTS.md)。

---

## [2026-12-13] feat | 完成台词接入交付剧情与删除未使用文本

- **分类清单（`tools/complete-text-wiring.ts`）**：为 487 个任务的作者完成台词登记唯一处理方式：`already-wired` 147、`keep-npc` 31、`keep-narration` 23、`drop-covered` 33、`drop-title` 120、`drop-journal` 133。
- **写入工具（`tools/wire-complete-text.ts`）**：提供 `--report` 逐条审阅、`--apply` 按清单写入或删除、`--check` 确认分类完整且幂等。`keep-npc` 用交付人写成 NPC 对白；`keep-narration` 用 `speaker: ""`、`actor: null`、`portrait: null`、`presentation: "screen"` 的屏幕旁白。对白和旁白都插在完成弹层之前。
- **内容结果（`public/content/campaign.json`）**：删除 286 条不再展示的 `completeText`；新建 29 个 `complete:<questId>` 脚本，向已有或新建的完成脚本插入 38 处对白/旁白。脚本总数从 885 变为 914，舞台仍为 799。
- **内容模型（`src/domain/campaign.ts`、`src/application/world-campaign-validation.ts`）**：`CampaignQuest.completeText` 改为可选字段，缺失时校验器通过。
- **任务工作台（`tools/warrior-viewer/quest-model.ts`、`quests-main.ts`）**：完成台词区分五种状态：已作为 NPC 对白写入交付剧情、已作为屏幕旁白写入交付剧情、原文未逐字出现使用改写版、没有登记完成台词、尚未接入；缺口列表不再统计完成台词，日志外任务仍保留单独标记。
- **测试**：`tests/quest-redesign-batch5.test.ts` 改为从清单读取，分别断言 NPC 对白和屏幕旁白；`tests/quest-workbench.test.ts` 覆盖五种状态且缺口不含完成台词；`tests/text-markup.test.ts`、`tests/quest-delivery-text-consistency.test.ts` 与 `tests/fixtures/story-contract-snapshot.json` 同步可选字段和脚本基线。
- **文档**：同步 [story-and-quests.md](story-and-quests.md)、[index.md](index.md) 与 [tools/warrior-viewer/AGENTS.md](../tools/warrior-viewer/AGENTS.md)。
- 验证：`node tools/wire-complete-text.ts --check`、`npm run validate:content`、`npm test -- tests/quest-redesign-batch5.test.ts`、`npm test -- tests/quest-workbench.test.ts tests/text-markup.test.ts`、`npm run test:quest-contract`、`npm run audit:story:contract`、`npm run audit:story:fast`、`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki`。

---

## [2026-12-13] feat | 新增任务剧情工作台

- **页面（`tools/warrior-viewer/quests.html`、`quests.css`、`quests-main.ts`）**：新增独立的只读任务页 `http://localhost:4003/tools/warrior-viewer/quests.html`，按 `campaign.quests` 正式游玩顺序展示全部 487 个任务。左栏列表提供任务名、人物名和对白正文搜索，全部/主线/支线筛选与「隐藏日志外任务」开关；右栏详情用可折叠剧本卡片显示任务头、接取方式、目标、推进剧情、交付对白、奖励、任务链与缺口提示。
- **模型（`tools/warrior-viewer/quest-model.ts`、`quest-format.ts`、`quest-script.ts`）**：`quest-model.ts` 是不依赖 DOM 的纯数据模型，读取 `campaign.json`、`world.json`、`items.json` 与 `battle.json`，扫描脚本命令反查接取和交付来源，生成任务摘要、触发文案、只读剧本、缺口与统计；`quest-format.ts` 负责任务、人物、地图、物品、敌人与条件文案，`quest-script.ts` 负责对白、选择、演出、分支和结果命令卡片。
- **展示口径**：页面只读，不修改内容 JSON，也不影响游戏运行时；任务、人物、地图、物品和条件都使用玩家可读名称，不显示 `quest-*`、`event-*`、`npc-*` 等内部 ID。改内容仍编辑 `public/content/campaign.json`。
- **测试（`tests/quest-workbench.test.ts`）**：覆盖任务数量、标题和顺序与 `campaign.quests` 一致，前置/后续任务方向无违例，区域触发接取、前置任务自动接取、与发布人对话接取、选择与分支剧本、交付剧情，以及详情文本不出现内部 ID。
- **文档**：更新 [story-and-quests.md](story-and-quests.md)、[index.md](index.md) 与 [tools/warrior-viewer/AGENTS.md](../tools/warrior-viewer/AGENTS.md)。
- 验证：`npm test -- tests/quest-workbench.test.ts`、`npm run lint:wiki`。

---

## [2026-12-12] fix | 奇异之书改为击杀目标并升 SAVE_FORMAT 7

- **内容（`public/content/campaign.json`）**：`quest-130`「奇异之书」的目标从 `interact` 抓书改为 `defeat` 击杀 `enemy-bizarre-flying-book-1`，数量仍为 5；删除只服务于交互捕获的 `targetChanges`。任务仍是一次性（`repeat: false`），交付 NPC、奖励、任务组与归属字段不变。
- **存档（`src/domain/save-format.ts`、`src/domain/save-migrations.ts`、`tests/save-migrations.test.ts`）**：`SAVE_FORMAT` 升至 `7`，新增原样透传的 `saveMigrationV6ToV7`；目标 id 与数量未变，旧档中的抓取计数按击杀计数沿用。
- **契约基线**：`npm run audit:story:contract -- --update` 将 `saveFormat` 更新为 7，`quest-130` 的目标指纹更新为 `defeat:enemy-bizarre-flying-book-1x5`。
- **文档**：同步 `AGENTS.md`、[save-and-cloud.md](save-and-cloud.md)、[story-and-quests.md](story-and-quests.md) 与 [index.md](index.md) 中的存档格式版本与迁移说明。
- 验证：`npm run typecheck`、`npm run validate:content`、`npm run lint:code`、`npm run lint:wiki`、`npm run audit:story:contract`、`npm run test:quest-contract`、`npm run test:quest-scenarios`，以及存档迁移与任务定义相关单测。

---

## [2026-12-12] feat | 拆分共用脚本并补剧情归属

- **脚本拆分（`public/content/campaign.json`）**：`complete:quest-93` 新增 `accept-95` / `popup-95` 节点，`link-95` 直接接取 quest-95，不再借 quest-94 的 `next:quest-94:quest-95`；`complete:quest-94` 与 `next:quest-94:quest-95` 各自只保留一个归属，共用脚本归零。
- **剧情归属（`StoryEvent.storyQuestIds` / `CampaignQuest.storyEventIds`）**：和机械引用 `questIds` / `eventIds` 分离；机械引用由条件和脚本自动计算，剧情归属由内容作者逐条标注，两边双向一致且不重叠。没有任务归属的世界事件写 `storyRole: "world"`。
- **审计与查询（`tools/story-map.ts`）**：`story:audit` 把剩余提示改叫“结构统计”，只有归属矛盾才失败；`story:map` 分“推进”和“剧情”两段，mermaid 用虚线表示剧情归属。
- **内容**：87 条无任务事件逐条补剧情归属，确实只是环境演出的场景标 `world`；跨组事件保留为结构统计，不拆事件。
- **文档**：在 [story-and-quests.md](story-and-quests.md) 写明 12 条世界事件的名称与内容，以及用 `jq` 查完整清单的方法。
- 验证：`npm run validate:content`、`npm run story:audit`、`npm test -- tests/story-ownership.test.ts`、`npm run audit:story:fast`、`npm run lint:wiki`。

---

## [2026-12-12] feat | 剧情归属改为内容内显式字段并提供查询与审计命令

- **内容模型（`public/content/campaign.json`）**：`CampaignQuest` 新增必填 `groupId`、`eventIds`、`nextQuestIds`，`StoryEvent` 新增必填 `questIds`，`StoryScript` 新增必填 `owner`（`event` / `quest` / `quest-chain` / `shared` 四种形态）；没有关联时显式写空数组。演出继续以 `脚本名/节点名` 为身份，不新增实体。
- **迁移与校验**：一次性迁移脚本从现有引用与脚本名前缀生成归属字段；新增 `src/application/story-ownership-validation.ts`，在内容加载与构建时强制 `event.questIds` ↔ `quest.eventIds`、`quest.groupId` ↔ `questGroups[].questIds`、`quest.nextQuestIds` ↔ `next:` 链式脚本，以及脚本 owner 与脚本名、父级 `event.script` / `quest.offerScript` / `quest.completeScript` 一致。本次不改存档引用 ID，`SAVE_FORMAT` 不变。
- **查询与审计（`tools/story-map.ts`）**：`npm run story:map -- --quest quest-301` 打印组、关联事件、后续任务、接取/完成脚本与节点演出；同类入口有 `--event event-5`、`--script complete:quest-301`、`--group native-group-152`，`--format mermaid` 输出可粘贴的 `graph TD` 图；`npm run story:audit` 只跑归属校验，断链时退出码为 1。
- **文档**：更新 [story-and-quests.md](story-and-quests.md)、[index.md](index.md)、[tools/AGENTS.md](../tools/AGENTS.md) 与 [src/application/AGENTS.md](../src/application/AGENTS.md)，记录字段表、双向一致性规则与命令用法。
- 验证入口：文档改动跑 `npm run lint:wiki`；内容与归属改动跑 `npm run validate:content`、`npm run story:audit`。

---

## [2026-12-12] cleanup | 删除 26 个改造任务的段场景测试

- **删除**：`tests/quest-segment-scenarios.test.ts`。它按 `src/domain/quest-redesign-v3.ts` 的 26 个任务逐个跑接取、目标和交付，但前置全部由段驱动合成，只断言“这一段自己能走完”；任务定义是否达标仍由 `quest-definition-contract.test.ts` 与 `quest-redesign-v3-manifest.test.ts` 静态检查。
- **保留**：`tests/quest-segment-save.test.ts` 继续验证任务段存档往返；`tests/support/quest-segment.ts` 仍被存档测试与主线演出批次测试使用。
- **同步**：`package.json` 的 `test:quest-scenarios` 只剩存档文件，更新 `AGENTS.md`、`tests/AGENTS.md`、`tests/support/AGENTS.md` 与 `docs/story-and-quests.md` 的“段场景”表述。
- 验证：`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki`、`npm run test:quest-scenarios`。

---

## [2026-12-12] cleanup | 删除全量任务段场景覆盖测试

- **删除**：`tests/quest-segment-coverage.test.ts`。它把 332 个可独立执行的任务逐个交给段驱动跑一遍，但只断言“不抛错”和数量门槛，其余 155 个任务按静态理由排除；段驱动会跳过 `resolveInteraction` 等真实交互分支，可能像 quest-76 那样掩盖内容冲突，给出虚假通过。
- **保留**：`tests/quest-segment-scenarios.test.ts` 与 `tests/quest-segment-save.test.ts` 继续跑指定任务的段场景；全量任务定义仍由 `tests/quest-definition-contract.test.ts` 静态契约、奖励矩阵与负向门禁覆盖。
- **同步**：`package.json` 的 `test:quest-scenarios` 移除该文件，`tools/test.ts` 删除单独排除逻辑，更新 `AGENTS.md`、`tests/AGENTS.md` 与 `docs/story-and-quests.md`。
- 验证：`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki`、`npm run test:quest-scenarios`。

---

## [2026-12-12] cleanup | 删除已无调用方的任务跳转规划器

- **删除**：`src/debug/quest-jump.ts`、`quest-jump-derivation.ts`、`quest-jump-replay.ts`、`quest-jump-visibility.ts`、`quest-jump-history.ts`，以及无人引用的 `tests/helpers/quest-jump-fixture.ts` 和 `tests/quest-remodel-batch1.test.ts` 中唯一一条 `planQuestStart` 用例。2026-12-08 的清理把这批代码留给“487 E2E harness”和契约审计；当前仓库里该 harness 已不存在，规划器的外部调用只剩这一条单任务断言。
- **保留**：`src/debug/quest-jump-index.ts`、`story-headless-content.ts`、`story-headless-parity.ts`。它们仍支撑指定任务的段场景回归、任务定义静态契约与 `tools/audit-story-contract.ts`。
- **同步**：更新 `src/debug/AGENTS.md`、`tests/helpers/AGENTS.md`、`tools/lint-code.ts` 复杂度棘轮与 `docs/{index,architecture}.md`。
- 验证：`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki`、`npm test -- tests/quest-remodel-batch1.test.ts tests/quest-definition-contract.test.ts tests/declarative-world-state.test.ts`。

---

## [2026-12-12] fix | 修复 quest-76 空掉的宝箱被普通宝箱劫持并补交互边界门禁与 v5→v6 存档恢复

- **诊断根因**：玩家在德罗斯洞穴（`delos-cave-9172c82a`）上报的状态 `gm:1797002801614`（会话 `mxj4vyfs-gpqzlu3r`）显示 `quest-76`「被抢的交易品」只剩目标 `trace-2`（检查空掉的宝箱 / `q76-trace-2`）未完成。会话时间线 `3:20` 显示 `q76-trace-2` 使用了带 `chest: "ordinary"` 的宝箱演员 `treasure-box-a0caef88`，导致交互命中 `resolveInteraction` 的 `'chest'` 分支并因 `authority: "story"` 被 `isOneTimeChest` 记入 `session.chests.consumed`、渐隐 `alpha=0` 后跨访问与读档永久隐藏。此外 `story-test-runtime.ts`（硬编码 `chest: false, spring: false`）与 `quest-segment.ts`（跳过 `resolveInteraction` 检查）掩盖了该冲突。
- **内容、校验与同步修复**：
  - `public/content/campaign.json`：将 `q76-trace-2`、`quest-76/trace-2`、`event-q76-trace-2` 及同名脚本事实目标共 4 处引用替换为外观像素完全一致的无宝箱演员 `treasure-box-5ea1dd1f`。
  - `src/application/story-reference-validation.ts`（`validateInteractiveFacilityBoundaries`）：在内容加载与构建双端禁止近身事件、`interact`/`talk` 任务目标、任务发布/交付或实体 `objective` 绑定可开启宝箱（`actor.chest`）与泉水（`spring: true`）。
  - `src/domain/map-placement.ts`（`withoutReplacedStatic`）与 `src/scenes/world-story-projection.ts`（`WorldStoryProjectionSync.refreshState`）：序列化摆放读档同步活表非泉水 `actor`；非渐隐中的可见实体同时恢复残留 `alpha = 1`。
  - `src/domain/save-format.ts` / `src/domain/save-migrations.ts`：`SAVE_FORMAT` 升至 `6`，新增幂等 `saveMigrationV5ToV6` 撤销 `delos-cave-9172c82a:q76-trace-2` 误消费记录并将 `q76-trace-2` 残留演员与可见度/透明度恢复为 `treasure-box-5ea1dd1f`。
- **测试、基线与文档**：收紧 `tests/support/story-test-runtime.ts` 与 `tests/support/quest-segment.ts` 交互分流核对，在 `tests/declarative-contract-validation-review.test.ts`、`tests/map-placement.test.ts`、`tests/declarative-projection-review.test.ts` 与 `tests/save-migrations.test.ts` 补齐回归测试；刷新 `tests/fixtures/story-contract-snapshot.json` 并更新 `docs/{story-and-quests,save-and-cloud,index}.md` 与 `src/domain/AGENTS.md`。

---

## [2026-12-11] fix | 清理边境关口过场误升格的圣女与商贩摆放并升 SAVE_FORMAT 5

- **诊断根因**：玩家在国境关口（`border-gateway-67e044a2`）上报的状态 `gm:1796998736444`（会话 `mxj291ov-lcjcia4q`）显示地图上多出一名圣女（尤希娅 `story-eara-e221699c` / `npc-58`）。提交 `6594d34f` 曾误把 `event-125:scene-2` 中仅作 `scope: "visit"` 过场演出的 3 名角色（`story-character-npc-58` 圣女、`story-character-npc-2` 杂货商人、`story-object-125-22` 黑点奸商）连同 3 名真实常驻角色一起以 `authority: "registered"` + `always: true` 写进 `campaign.placements`；Wave 5（`4492eacc`）删掉 `remove-character` 并启用 `skipStageBindings: true` 后，`event-126` / `event-127` 不再能移除圣女，且 `tests/declarative-placement-phases.test.ts` 跳过了 `always` 条件而掩盖了与 `story-npc-58--p5` 的相位冲突。
- **内容修复（`public/content/campaign.json`）**：删除 `story-character-npc-58`、`story-character-npc-2`、`story-object-125-22` 三条过场误升格摆放并去掉 `event-125:scene-2` 中多余的 `appear.worldEntityId`；将 `story-npc-223`/`224` 条件收窄为 `event-125 completed`，将 `story-npc-240` 收窄为 `event-125 completed && !event-126 completed`。
- **结构门禁与读档清理**：
  - `src/application/story-reference-validation.ts`（`validateDeclarativeWorldContract`）：禁止 `authority: "registered"` 使用无条件 `always` 以及在 `appear` 动作中绑定 `worldEntityId`。
  - `src/domain/map-placement.ts`（`withoutReplacedStatic`）：投影时剪除已从 `campaign.placements` 删除的非静态序列化摆放。
  - `src/domain/save-format.ts` / `src/domain/save-migrations.ts`：`SAVE_FORMAT` 升至 `5`，新增幂等 `saveMigrationV4ToV5` 清理旧档与进行中舞台对这 3 个退役标识的残留引用。
- **基线、文档与测试**：更新 `tests/fixtures/story-contract-snapshot.json` 与 `tests/fixtures/story-actor-ledger.json`（`placeIds: 484`）；同步更新 `docs/story-and-quests.md`、`docs/save-and-cloud.md`、`docs/index.md` 与 `src/domain/AGENTS.md`；在 `tests/near-event-interaction.test.ts`、`tests/declarative-placement-phases.test.ts`、`tests/declarative-contract-validation-review.test.ts`、`tests/map-placement.test.ts` 与 `tests/save-migrations.test.ts` 补齐正反例回归测试。

---

## [2026-12-11] fix | 拦截 iPhone Safari 异常坍缩 visualViewport 并收敛回前台 WebGL 强刷

- **实测根因**：真机 iPhone Safari（`mxj0ol07-k7kl4y5d` `#203` `display-resume-check`）捕获显示回前台时 WebGL 上下文健康（`rendererContextLost: false`、`glContextLost: false`，约 60 FPS），真正异常的是 `window.innerWidth/innerHeight = 852×393` 而 `#game-frame` 被 `fitViewport()` 写成了 `frameHeight: 1`（`canvasHeight: 2`）。原代码用 `viewport?.height ?? innerHeight` 仅在 `null`/`undefined` 时回退，当 iPhone Safari 在切后台回前台/转屏后把 `visualViewport.height` 报成 `0` 时，被 `Math.max(1, 0)` 夹成 `1px`，连同已自动打开的 `system` 系统菜单与 WebGL 画布一起裁进顶部 1px 细线。
- **视口与恢复调整（`src/ui/viewport.ts`、`src/ui/dom/prompt-shell.ts`、`src/rendering/webgl-recovery.ts`、`src/rendering/phaser-internals.ts`、`src/application/browser-lifecycle.ts`、`src/main.ts`）**：
  - 新增并导出 `resolveVisualViewport()`：当 `visualViewport.width`/`height` 非正或低于 `min(64, 0.5 × fallback)` 时整体回退窗口/文档尺寸并归零偏移；`fitViewport()` 与 `placePrompt()` 统一复用。
  - 按实测证据移除正常路径下每次回前台强行重建画布缓冲与 `glWrapper.update(undefined, true)` 的 `refreshWebGLSurface` 及相关未导出渲染器字段；`createDisplayRecovery` 的 `probe` 新增 `innerWidth`/`innerHeight`、`visualViewport` 原始矩形与 `layoutCollapsed` 纳入 `healthy` 判定，`installDisplayResumeRecovery` 对非 WebGL 上下文丢失的瞬时异常在宽限期内补排一次排版自愈；`onResumeFromBackground` 在打开系统菜单前先同步视口与画布。
- **文档与测试**：同步更新 `docs/ui-and-rendering.md`、`src/rendering/AGENTS.md`、`src/ui/AGENTS.md`；在 `tests/viewport.test.ts`、`tests/prompt-shell.test.ts`、`tests/composition-services.test.ts` 与 `tests/wardrobe.test.ts` 补齐坍缩回退与自愈重试单测。
- 验证：`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki` 与关联单测全数通过。

---

## [2026-12-11] fix | 未完成 talk/interact 任务目标改显对话气泡与小地图交互圆环

- **问题**：悲鸣要塞 2 层号角（`quest-121`「悲鸣之要塞」）等未完成 `talk` / `interact` 任务目标此前由 `Session.marker()` 返回 `'active'`，导致头顶显示暗灰 `?`（`minimap-active`）并进入小地图任务图标，而不是 `minimap-talk` 对话气泡与 `minimap-interact` 交互圆环。
- **领域与渲染（`src/domain/content.ts`、`src/domain/session-quests.ts`、`src/domain/session.ts`、`src/rendering/quest-marker.ts`、`src/scenes/world-interactions.ts`、`src/scenes/world-story-projection.ts`）**：
  - 新增 `ActorMarker = 'available' | 'active' | 'ready' | 'talk'`，收窄 `SessionQuestCoordinator.marker()`、`Session.marker()` 与 `MARKER_STATUSES` 类型。
  - `SessionQuestCoordinator.marker()` 调整为 `ready` / `available` > `talk`（`activeGoalMarker`）> `active` 优先级。
  - `hasQuestIcon` 仅识别 `available` / `active` / `ready`；`WorldInteractionCoordinator.showsInteractionMarker` 与 `WorldStoryProjectionSync.refreshState` 让 `'talk'` 目标显示 `minimap-talk`（`assets/ui/minimap/talk.png`）与小地图 `minimap-interact` 交互圆环，目标完成后清除或回落到 `active` 任务槽。
- **文档与测试**：更新 `docs/story-and-quests.md`；更新 `tests/session.test.ts`、`tests/quest-progress.test.ts`、`tests/world-minimap-interactions.test.ts`（补齐测试会话桩缺失的 `isActorVisible` / `isOneTimeChest`），并在 `tests/world-quest-marker.test.ts` 新增悲鸣要塞 2 层号角真实内容集成测试。
- 验证：`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki` 与 61 项关联测试全数通过。

---

## [2026-12-11] fix | 切后台恢复前台画面自愈、健康探测与自动暂停系统菜单

- **现象**：iPhone Safari 切后台再切回前台后，主循环（约 60 FPS）与音频恢复运行但画布空白；回前台链路缺少渲染表面/合成层重触、静默上下文丢失探测及 `visibilitychange` 排版调度，且 `OutfitPool` 在后台收到 `restorewebgl` 时会立即向离屏帧缓冲重绘。
- **渲染恢复与探测（`src/rendering/phaser-internals.ts`、`src/rendering/webgl-recovery.ts`、`src/rendering/outfit-pool.ts`、`src/application/browser-lifecycle.ts`、`src/main.ts`）**：
  - `installViewportLayoutScheduler` 新增 `visibilitychange` 可见时补排视口布局。
  - `OutfitPool` 在 `document.hidden` 期间收到 `restorewebgl` 仅置挂起标记，切回可见前台后再执行 `redrawCached()`。
  - 新增 `probeWebGLDisplay`、`markSilentWebGLContextLost`、`refreshWebGLSurface` 与 `installDisplayResumeRecovery`：回前台下一帧重置绘图缓冲、强制刷新 `glWrapper` 状态并轻触画布合成层，200 ms 后记录 `display-resume-check` 诊断；对未派发事件即失效的静默上下文丢失补齐 `renderer.contextLost`；超过 2500 ms 仍未恢复则记 `display-context-unrecovered` 并在纯 DOM 遮罩提供「重新加载」（游戏中额外提供「返回菜单」先打开系统页）。
- **切后台恢复自动打开系统菜单暂停**：`installPageSuspensionLifecycle` 区分真切后台（`document.hidden` / `pagehide`）与前台竖屏误触；经 `canOpenResumeMenu` 确认处于可操作游戏世界后，回前台自动打开 `system` 系统菜单并持 `'story-menu'` 锁暂停世界与战斗逻辑，音乐照常恢复播放。
- **文档与测试**：更新 `docs/ui-and-rendering.md`、`src/application/AGENTS.md`、`src/rendering/AGENTS.md`；在 `tests/composition-services.test.ts` 与 `tests/wardrobe.test.ts` 新增 6 项单元测试。
- 验证：`npm run typecheck`、`npm run lint:code`、`npm run lint:wiki` 与 250 项关联测试全数通过。

---

## [2026-12-11] fix | 补齐遭遇战等待期实体/敌怪互斥规则并加静态结构门禁

- **问题**：狼人巢穴诊断 `gm:1796986985680`（`quest-46`「打退狼人」、`event-60` 等待战斗）中场内同时存在 NPC 狼人与遭遇 BOSS，且全战役排查出共 6 处同类首因漏洞：启用 `skipStageBindings: true` 后第三层舞台 `leave` 不回写第一层正式世界，少数未带显隐命令的遭遇战未补全 `not(event waiting)` 互斥条件；此外旧档会把 `campaign.placements[].condition` 固化进 `save.world.generatedEntities` 导致更新内容后旧档仍沿用旧条件。
- **内容修复（`public/content/campaign.json`）**：
  1. 狼人巢穴（`quest-46`「打退狼人」/`event-60`）：`placements -> story-npc-197` 补充 `not(event-60 waiting)`。
  2. 红帽盗贼团首领室（`quest-78`「刺杀盗贼团首领」/`event-134`）：`entityRules` 新增 `entity-vis:redhoods-boss-room-c9f73fd1:npc-261`，在 `event-134 waiting` 期间隐藏静态头领。
  3. 警卫哨所三层（`quest-80`/`quest-98`「潜入警卫哨所」/`event-140`）：`entityRules -> entity-vis:guardpost-floor-3-de2fa89d:npc-205` 在 `event-141 completed` 前补充 `event-140 waiting` 隐藏。
  4. 艾尔顿森林 3（`quest-209`「追寻鑫迪」/`event-242` 与 `quest-224`「决心」/`event-264`）：`placements -> story-npc-56` 补充 `event-242 waiting` 隐藏；`placements -> q224-chasers-adjutant` 改为 `all[quest-224 active, not(event-264 waiting)]`。
  5. 暗影森林西（`event-11`）：`enemyPlacements -> story-located-enemy-berkel-soldier-3/-4/-5` 去掉 `event-11 waiting`，仅保留 `event-11 completed`，消除等待战斗期间额外多刷 1 名贝勒塞士兵。
- **读档自愈与结构门禁**：
  - `src/domain/map-placement.ts`（`withoutReplacedStatic` / `resolveMapActors`）：加载地图实体时用 live `campaign.placements[].condition` 同步旧档已序列化的摆放条件，保留泉水随机滚动结果且不改动 `SAVE_FORMAT = 4`。
  - `src/application/story-reference-validation.ts`（`validateEncounterDeclarativeExclusivity`）：在 `validateDeclarativeWorldContract` 中静态强制检查舞台 `worldEntityId` 离场实体、战前接取任务相关摆放及同图同 `enemyId` 的 `enemyPlacements` 在 `waitEncounter` 事件 `waiting` 期间的互斥条件。
- **测试（`tests/encounter-actor-exclusivity.test.ts`）**：覆盖 6 处遭遇战运行期互斥（含胜/负结算恢复）、旧档条件同步及校验器正反例 7 项测试；同步刷新 `tests/fixtures/story-contract-snapshot.json`（8 处规则变更，无 `saveIdentity` 删改）。
- 验证：独占测试 7/7、`validate:content`、`typecheck`、`typecheck:tools`、`lint:code`、`lint:wiki`、`audit:story:fast`、`test:quest-contract` 及核心关联单测全数通过。

---

## [2026-12-10] fix | 清理 quest-232 死脚本节点并升 SAVE_FORMAT 4

- **问题**：quest-232 改为现场结清后，`complete:quest-232` 脚本入口 `settle` 已无任何调用者；`settle` 里的 `quest:complete` 若被重新接入会对已完成任务抛错。全量脚本扫描显示这是 885 个脚本里唯一入口无人调用的脚本。
- **内容（`public/content/campaign.json`）**：删除 `settle`、`reward-popup`、`link-0` 三个不可达节点，`entry` 改为 `done`，保留 `next:quest-232:quest-233` 仍在使用的终态节点。
- **存档（`src/domain/save-format.ts`、`src/domain/save-migrations.ts`）**：删除脚本节点引用必须递增 `SAVE_FORMAT`；升到 4，新增 `saveMigrationV3ToV4` 原样返回记录，旧档读取后写回当前格式。
- **结构测试（`tests/story-script-reachability.test.ts`）**：校验每个脚本入口都有事件、任务或摆放脚本调用，且每个节点都能从入口到达；加入 `audit:story:fast`。修复前 `complete:quest-232` 报入口无人调用。
- 验证：脚本可达性 2/2、存档/迁移测试、`validate:content`、`audit:story:fast`、`typecheck`、`lint:code`、`lint:wiki` 通过。

---

## [2026-12-10] fix | 静态契约按运行时语义识别事件交付与选择完成

- **交付现场（`tests/quest-definition-contract.test.ts`、`tests/support/quest-definition-index.ts`）**：交付人检查只在任务确实需要 NPC 交付时执行，`completion: "story"`/`"internal"` 和声明 `interactionEvent` 的任务不再要求交付人实体落在 `places.ready`。任务有完成事件时，完成事件的触发地图、声明落点或脚本舞台覆盖 `places.ready` 即视为在交付地点结清。`authority: "registered"` 的剧情迁徙摆放按运行时规则豁免地图门禁，索引补齐该字段。
- **选择事件完成**：`interactionEvent` 脚本本身没有完成命令时，沿脚本写出的选择值查找 `source: "choice"` 的后续完成事件，命中 `script-complete` 或 `script-ready` 即视为结算。选择 id、选项值和完成事件条件必须对得上，避免无条件放过。
- **基线**：15 条已知警告清零；新增选择链破坏、完成事件地图破坏和 `registered` 豁免测试，确认放宽只对合法路径生效。
- 验证：静态契约 5/5，`VERBOSE_CONTRACT=1` 输出 0 条警告；`npm run typecheck`、`npm run audit:story:fast` 通过。

---

## [2026-12-10] refactor | 聚焦测试迁移到无求解器运行时

- **运行时拆分（`tests/support/story-test-runtime.ts`）**：旧 E2E 运行时改名为通用测试运行时，删除递归补前置、任务闭环求解、合法物品来源搜索和遭遇自动结算，只保留 `Session`、导演、舞台、交互、触发和正式存档。新增 `winActiveEncounters`：真实结算遭遇内敌人、收取敌人脚下掉落，再把遭遇判胜。`interactByIdentity` 在目标不在当前地图时沿已开启出口走到可达地图，不再依赖跨图解锁求解器。
- **测试迁移**：`main-story-presentation-batch3` 的 `meet-portia` 与 `quest-184` 改用段场景；`quest-redesign-wave3` 改用 `winActiveEncounters`；`quest-mechanisms` 改用干净运行时，并用只认识合成世界的 `completeMiniQuest` 替代通用 `fulfillQuestGoals`。其余演出、波次、变体、Batch 5 与 remodel 测试继续使用干净运行时。
- **删除**：`quest-mechanism-runtime.ts`、`story-headless-repair.ts`。旧运行时和递归求解器不再留在仓库。
- 验证：聚焦测试 53/53、`audit:story:full` 串行门禁、`typecheck`、`typecheck:tools`、`lint:code`、`lint:wiki` 通过。

---

## [2026-12-10] test | 任务测试改为定义契约 + 段场景，删除 487 E2E

- **问题**：旧 487 任务 E2E 递归反推前置、替玩家完成前置任务、清背包、传送、直接结算击杀、遭遇一律判胜、全图拾取、钱不够直接发钱，测出来的“通过”不能证明玩家按真实流程能玩；此前还漏掉了对话任务旧档卡死和 `quest-216` 跳过女王战。
- **静态契约（`tests/quest-definition-contract.test.ts`、`tests/support/quest-definition-index.ts`）**：按任务定义检查这一段自己的目标来源、交付人摆放、完成出口、对话分支、日志外任务和可重复任务。目标生产者区分 `interact` 的实体/捕捉来源、`talk` 的命令来源、`defeat` 的地图刷点/剧情刷怪、`item` 的掉落/采集/发物/奖励/商店/接取赠品。新增反作弊自证：删掉发布人、击杀来源或物品来源时必须报错。全部 487 个任务通过，只有 4 条已登记的 `planQuestStart` 历史例外。
- **段场景（`tests/support/quest-segment.ts`、`tests/quest-segment-scenarios.test.ts`、`tests/quest-segment-save.test.ts`、`tests/quest-segment-coverage.test.ts`）**：直接把任务摆到这一段自己的状态和地图，只跑本段接取、目标、交付；不补前置、不递归求解、不补钱、不自动打赢、不全图拾取。捕捉目标优先真实地图刷点，其次触发剧情刷怪与残血捕捉；被门控任务挡住时只接取门控任务。全量覆盖 332 个可独立执行的任务，其余 155 个按记忆层、战斗路标、融合系统、交付人摆放和特殊来源登记静态例外并写明原因。静态契约当时另有 15 条已知警告（8 条交付人不在声明地图、7 条 interactionEvent 未检出完成命令），由清单测试锁定，新增或消失都会失败。段场景存档往返比对任务簿、剧情世界、背包、金币、任务事实序号和已完成事件。
- **删除**：`tests/quest-e2e-quests.test.ts`、`tests/quest-e2e-continuous.test.ts`、`tests/support/quest-e2e-playthrough.ts`、`tests/quest-redesign-v3-e2e.test.ts`（26 个任务由段场景接管）。旧底座保留给聚焦演出与机制测试，不再承担 487 内容覆盖。
- **门禁**：`npm run test:quest-contract` 进入 `audit:story:fast`；`npm run test:quest-scenarios` 由 `audit:story:full` 串行运行；删除 `test:e2e:quests` / `test:e2e:continuous`。
- 验证：静态契约 2/2、段场景 29/29（含 26 个改造任务与存档往返）、全量段场景覆盖 1/1（约 100 秒）、`validate:content`、`audit:story:fast`、`typecheck`、`typecheck:tools`、`lint:code`、`lint:wiki`。

---

## [2026-12-10] feat | 主线刷子任务改造第一批：26 个任务、八种推进方式

- **范围与口径（`public/content/campaign.json`、`src/domain/quest-redesign-v3.ts`）**：按“非记忆主线、可见任务、单目标数量≥8 或总数量≥16 或目标数≥3”统计出 35 个高刷任务，本批改其中 23 个，再加鑫迪药链的 `quest-214/216` 和陷阱段 `quest-192`，共 26 个，覆盖 66% 的高刷任务。记忆层、首都枢纽和日志外战斗收尾不在本批。
- **八种推进方式**：剧情对话/交易 6 个（`quest-102/183/243/246/249/314`，`goals: []`，用 `completeScript` 写 5 句以上对白、3 个选择和 flag）、调查/取样 3 个（`quest-214/215/237`）、交易取舍 1 个（`quest-197`）、机关/解谜 6 个（`quest-49/58/192/196/274/317`）、指名对峙 3 个（`quest-77/216/224`）、潜入 3 个（`quest-39/76/188`）、护送/求生 2 个（`quest-105/307`）、仪式 2 个（`quest-109/238`）。26 个任务的目标全部改为 `interact`/`talk` 或空目标，`handoverItems` 清空，奖励、任务 ID、衔接和故事走向不变；`quest-216` 增加 `event-253` 女王战前置，避免不打女王直接拿魔力袋；共享道具用唯一 `characterId` fact 隔离，避免串任务。
- **存档（`src/domain/save-format.ts`、`src/domain/save-migrations.ts`、`tests/save-migrations.test.ts`、`tests/saved-game.test.ts`）**：`SAVE_FORMAT` 升到 3，新增由 `QUEST_REDESIGN_V3` 驱动的 v2→v3 迁移。`active`/`ready` 的改造任务换成新目标并从 0 开始，非对话任务回到 `active`，对话任务回到 `ready`，`completed` 保持完成，`dialogueOnly` 写空目标；只移除清单里列出的任务专属旧物品，共享物品不动；缺少 `runningQuestIds` 时按全部进行中任务重建。存档/迁移测试 33/33。
- **契约与测试**：契约基线刷新为 quests=487、events=653、scripts=885、stages=797；演员台账、播放不变式和 `quest-enemy-story-removals` 的旧击杀登记同步更新。新增 `tests/quest-redesign-v3-manifest.test.ts`（26 个任务的目标、奖励、方式分布、对话任务守卫）和 `tests/quest-redesign-v3-e2e.test.ts`（26 个任务真实接取/完成）；`quest-216` 增加女王战前置，`quest-109` 的仪式点收拢到雷顿之家，E2E 不再用多地图传送兜底。
- **规则（`AGENTS.md`、`src/domain/AGENTS.md`、`docs/story-and-quests.md`、`docs/save-and-cloud.md`、`docs/index.md`）**：主线允许在不改故事走向、任务链和核心奖励的前提下替换推进方式，但必须同批升 `SAVE_FORMAT`、登记迁移并刷新契约基线；能靠剧情对白完成的任务不硬塞操作；同一批改造必须覆盖多种推进方式。
- 验证：`npm run validate:content`；`npm test -- tests/quest-redesign-v3-manifest.test.ts` 1/1；`npm test -- tests/quest-redesign-v3-e2e.test.ts` 1/1；存档/迁移 33/33；`npm run audit:story:fast` 29/29；`旧 487 任务逐任务 E2E` 231/231；`旧一镜到底连续通关 E2E` 1/1；`npm run typecheck`、`npm run typecheck:tools`、`npm run lint:code`、`npm run lint:wiki` 通过。

---

## [2026-12-10] feat | 主线第三批：补六处关键节拍对白

- **内容（`public/content/campaign.json`）**：给六个主线场景补 16 句对白，只插 `presentation`，不动 `commands`、`exit`、目标、奖励和任务链。`meet-portia` 的初次见面补费罗赛普妮与凯恩的试探；`event-168`/`event-169` 补博鲁扎男爵的可疑交易与跟丢后的判断；`event-209` 补罗尼恩村的异常安静；`event-220` 补凯恩第一次怀疑圣女为何不停；`event-340` 把雪原发现人迹和圣女体温下降绑在一起。`event-28`、`event-280` 继续保持无对白转场。
- **选择口径**：只看主线里没有击杀/收集目标、没有大段后续事件、完成时刻不超过 3 句的节点；不选首都枢纽刷子和日志外门槛。
- **测试（`tests/main-story-presentation-batch3.test.ts`）**：`meet-portia` 与 `quest-184` 跑真实接取/触发/完成/奖励闭环；六处场景锁新台词、原台词、命令与出口，`event-169` 仍为无命令的纯演出转场。
- **文档（`docs/story-and-quests.md`）**：主线表现形式新增“把独白变成对话”，有在场角色时优先补回应，没有时补具体感受。
- 验证：`npm run validate:content`；`npm run audit:story:fast` 29/29；`旧 487 任务逐任务 E2E` 231/231；`旧一镜到底连续通关 E2E` 1/1；`npm run lint:code`、`npm run lint:wiki` 通过。

---

## [2026-12-09] fix | 存档迁移补齐墓碑与门禁覆盖

- **迁移（`src/domain/save-migrations.ts`、`tests/save-migrations.test.ts`）**：v1→v2 现在同时改写 `removed-entity` / `removed-placement` 墓碑 flag 里的实体 ID，并按目标 ID 去重，避免旧事件重播 `show`/`place` 时把已永久移除的 NPC 复活；迁移运行器改为使用每步 `migrate()` 返回的记录，不再丢弃返回新对象的迁移步。两条都先以失败测试复现（`permanent-removal flags...`、`migration runner advances...`），修复后 10/10 通过。
- **契约门禁（`tools/audit-story-contract.ts`、`tests/story-contract.test.ts`、`tests/fixtures/story-contract-snapshot.json`）**：`saveIdentity` 新增 `enemy-placement`、`flag`、`choice` 三类存档引用；新增敌怪落点、flag、choice 改名未升格式的拒绝测试。快照指纹从 8,476 条增至 8,563 条（敌怪 16、flag 29、choice 42）。
- **文档（`docs/save-and-cloud.md`、`docs/story-and-quests.md`、`AGENTS.md`）**：修正 `peek` 只读摘要、不迁移；写明墓碑 flag 会改写、普通 flag/choice 不改；门禁覆盖范围与稳定标识清单补上摆放、敌怪落点、flag/choice；存档 Wiki 的 sources 补上契约工具与测试。
- 验证：存档/云/契约/检查点 191/191；`npm run audit:story:fast` 26/26；`npm run typecheck`、`npm run typecheck:tools`、`npm run lint:code`、`npm run lint:wiki` 通过。

---

## [2026-12-09] feat | 存档格式升至 2，加入版本化迁移与引用标识护栏

- **迁移核心（`src/domain/save-format.ts`、`src/domain/save-migrations.ts`、`src/domain/save-game.ts`、`src/application/saved-game.ts`）**：`SAVE_FORMAT` 从 1 升到 2，新增按源版本索引、强制 `to = from + 1` 的迁移注册表。格式 1 标记为 `migratable`，`readSaveRecord` 在结构校验前迁移，`prepareSavedGame` 走同一入口；格式 0 或缺少完整迁移链的旧格式仍按空槽，未来版本仍拒绝。标题页摘要只读外层字段，不为列 11 个槽位克隆整档；`inspect` 返回迁移后的记录，`readRaw`/`writeRaw` 统一成当前格式。
- **v1→v2 迁移（`saveMigrationV1ToV2`）**：把 `quest-npc-located-npc-*` 实体 ID 与 `entity:` 舞台句柄改成 `story-npc-*`，覆盖 `session.storyWorld.entities`、`world.generatedEntities`、`world.scene`（含 `visit.generatedEntities`）、`world.triggerContacts.characters`、`session.runtime.runs[].stage.scene/scenes/cast/bindings`、`runtime.pendingOccurrences[].occurrence.entity` 与 `removed-entity`/`removed-placement` 墓碑 flag；新旧 ID 同时存在时按目标 ID 合并，并保留 `removed` 的单调事实。普通 `flags`、`choices`、`summary`、运行 ID 与任务/脚本引用不改。
- **写回与云（`src/domain/save-game.ts`、`src/application/cloud-save-sync.ts` 及其测试）**：预览只读摘要、不迁移；读档只在内存迁移；覆盖保存、改名、云备份与云恢复写当前格式。云恢复接受格式 1 并在落盘前迁移，格式 0 仍按“过旧”拒绝；云备份上传当前格式。
- **代码约束（`tests/save-migrations.test.ts`、`tools/audit-story-contract.ts`、`tests/story-contract.test.ts`）**：迁移测试要求每个低于当前版本的格式都有连续迁移，并覆盖旧档改名合并、幂等、失败不改输入与投影去重。契约快照新增 `saveFormat` 与 8,563 条存档引用指纹（摆放、敌怪落点、任务/目标、事件、脚本/节点、舞台演员与世界实体绑定、flag/choice）；`audit:story:contract -- --update` 在引用 ID 被删除/改名而格式未升时拒绝写入，升格式时必须存在完整迁移链。规则同步到 `AGENTS.md`、`src/domain/AGENTS.md`、[本地存档与云存档](save-and-cloud.md)、[剧情与任务](story-and-quests.md) 与 [补丁管理](patches.md)。
- 验证：`npm test --` 存档/云/契约相关 171 条、存档页面/自动存档/检查点 53 条全部通过；`npm run audit:story:fast` 23/23；`npm run typecheck`、`npm run typecheck:tools`、`npm run lint:code`、`npm run lint:wiki` 通过；487 任务 E2E 231/231、连续通关 E2E 1/1 通过。

---

## [2026-12-09] feat | 主线表现第二批：8 个节拍补 20 句对白

- **内容（`public/content/campaign.json`）**：给 3 个纯文本完成节点补交付前对白，`quest-100` 原本没有完成脚本，新建最小的 `complete:quest-100`（3 句对白、`quest complete`、保留原有完成弹窗）并挂到 `completeScript`；`quest-323`、`quest-104`、`quest-214`、`quest-335` 只在实际交付脚本里插对白。`event-563`、`event-190`、`event-313` 在同一场景的既有对白后补 2–3 句，命令、分支条件与出口不动。`event-28` 与 `event-280` 是无对白转场，保持静默。
- **基线（`tests/fixtures/story-contract-snapshot.json`、`tests/fixtures/story-actor-ledger.json`、`tests/story-playback-invariants.test.ts`）**：脚本数 832→833，契约快照记录 `quest-100.completeScript` 与新脚本；演员台账 `reportHash` 同步；播放不变式标题改为 833 段脚本，舞台仍为 746。
- **验证**：新增 `tests/main-story-presentation-batch2.test.ts`（quest-100/quest-323 运行时完成、奖励与重复交互，8 个节点的命令/出口结构守卫，event-28/280 保持无对白）；`npm run validate:content`、`npm run audit:story:fast`、`npm run lint:code`、`旧 487 任务逐任务 E2E`（487 任务逐任务闭环）、`旧一镜到底连续通关 E2E`（一镜到底通关）通过。

---

## [2026-12-09] fix | 撤回防御墙转场的新增对白

- **内容（`public/content/campaign.json`）**：event-280 原本是防御墙消失的纯转场，没有对白；删除本次新增的两句凯恩对白，保留淡入、镜头、`item-take` 与两处 NPC 移除。
- **测试（`tests/main-story-presentation-batch1.test.ts`）**：移除 event-280 的对白断言，结构守卫继续锁住命令、移除与出口。
- 验证：`npm run validate:content`；定向测试通过；`npm run audit:story:fast` 通过。

---

## [2026-12-09] fix | event-502 东侧路障少一块巨石

- **内容（`public/content/campaign.json`、`tests/fixtures/story-contract-snapshot.json`）**：`event-502-battle` 的东侧出口列有 5 格，巨石只有 5 块，最后一块碰撞止于 `y=304`，最下面出口 `y=304..320` 空出可走通道；补第 6 块 `boulder3-dc017f0f@(472,312)`，契约快照同步为 `+b(6)`。
- **验证**：新增 `tests/encounter-barrier-seals.test.ts`（event-502 先失败后通过 + event-27 静态封死）；`npm run validate:content`、`npm run audit:story` 通过。

---

## [2026-12-09] fix | 区域扫掠不再穿透实体障碍误触发

- **触发（`src/domain/navigation.ts`、`src/scenes/world-triggers.ts`）**：单帧区域扫掠命中的每个采样点，若玩家 16×16 脚底矩形正压在可见实体障碍碰撞盒里，就不再算踏入；正常穿过空地上的 16px 薄触发带仍会触发。修复蜘蛛女王战西侧栅栏贴右下角斜走一帧扫过 `event-29` 触发带、把玩家送去监狱剧情从而跳过 Boss 的绕过。
- **验证**：新增 `tests/story-barrier-trigger-sweep.test.ts`（真实 Phaser 物理复现切角扫掠）；`region-barrier-party-bypass`、`quest-mechanisms`、`movement*`、`story-exit-gates` 等 51 条用例通过。

---

## [2026-12-08] refactor | 删除游戏内任务剧情调试入口

- **GM 面板与交接（`src/ui/panels/gm-panel.ts`、`src/ui/debug-page.ts`、`src/ui/story-ui*.ts`、`src/gm-session-bridge.ts`、`src/app.ts`、`src/application/{ports,session-auto-save}.ts`、`src/scenes/world-checkpoint.ts`）**：移除“任务”子页、任务搜索、剧情跳转预览与 `storyJumpActive` 门控；调试页只保留状态、人物、道具三页。
- **调试实现（`src/debug/gm-actions.ts`、`src/debug/story-headless.ts`、`story-headless-load.ts`、`story-headless-items.ts`、`quest-catalog.ts`、`src/ui/panels/gm-panel-quests.ts`、`src/ui/dom/quest-search-input.ts`、`tools/test-quest.ts`；`package.json` 的 `test:quest` / `audit:story:jump`）**：删除游戏内任务跳转/完成/无头推进实现与对应测试；`quest-jump*`、`story-headless-content.ts`、`story-headless-parity.ts` 保留为测试装配。
- **验证**：`npm run typecheck`、`npm run typecheck:tools`、`npm run lint:code`、`npm run lint:wiki`、`npm run audit:story:fast`、相关 265 条用例与生产构建通过；`tests/checkpoint-rewrite.test.ts` 存在一条在上一提交即已失败的 `StoryDirector` 投影断言，与本次删除无关。

---

## [2026-12-08] refactor | 全战役 487 任务 / 703 脚本三层声明式世界归属解耦（方案 B）

- **声明式世界引擎与 O(1) 索引（`src/domain/{campaign,session-world-rules,session,story-world,world-enemies,story-director,story-commit,story-scene,scene-visit}.ts`、`src/scenes/{world-scene,world-story-projection,world-interactions}.ts`、`src/rendering/map-assets.ts`）**：落地三层世界归属架构并保持 `SAVE_FORMAT = 1` 不变：第一层（进度驱动声明式状态）新增 `campaign.entityRules`、`campaign.enemyRules` 与通用条件 `campaign.enemyPlacements`，通过 `SessionWorldRules` 提供 O(1) 可见性、刷怪可用性、一次性宝箱与条件化 `registered` 摆放门禁；第二层（遭遇作用域阻挡）新增 `StoryEncounter.barriers`，随激活遭遇自动投影并在胜负/结清时自动撤除；第三层（纯舞台瞬态）在 `StoryDirector` 提交节点时启用 `skipStageBindings: true`，阻止演出差量反写 `StoryWorldState`，并在语义提交与事件完成时自动调度世界投影。
- **全战役 703 脚本分波迁移（`public/content/campaign.json`、`tests/fixtures/{story-contract-snapshot,story-actor-ledger}.json`）**：Wave 1 迁移全部 75 场剧情遭遇战共 437 条阻挡至 `StoryEncounter.barriers`；Wave 2 迁移 26 条 `enemy-location` → 16 条 `enemyPlacements` 与 141 条 `enemy-availability` → 75 条 `enemyRules`；Wave 3 迁移 204 条 `actor-visibility` → 157 条 `entityRules` 与 29 条 `npc` 摆放条件；Wave 4B 迁移 277 条持久 `world:place`（13 个 BOSS 宝箱、34 处机关路障、80 名单点 NPC、39 组多点迁徙 → 132 条互斥分阶段摆放）、171 条 `world:remove`、1 条 `world:hide`、434 条 `quest-npc-located-*` 标记及 3 处乌格栖息地拉杆；Wave 5 晋升 10 处锁区巨石与 12 处火焰/火炬并清理全部 991 条 `scope: "visit"` `world:place` 与 574 条 `remove-character`（脚本 `placeIds` 从 963 降至 0，`ambiguous` 保持 0；全脚本仅留 45 条 `remove-enemy`、10 条 `actor-appearance`、18 条 `party-buff`）。
- **静态校验防回流门禁与调试同步（`src/application/{story-reference-validation,content-relations,content-bootstrap,world-campaign-validation,placement-authority}.ts`、`src/debug/{quest-jump*,story-headless*}.ts`、`tests/support/quest-e2e-indexes.ts`、`tests/declarative-world-state.test.ts`）**：新增 `validateDeclarativeWorldContract` 挂载至构建校验与运行时启动双端，静态拒绝回流已迁移的 8 类命令式世界命令以及 `quest-npc-located-*` 标记和实体/舞台绑定标识；全部 246 处 `quest-npc-located-npc-*` 摆放与 71 处舞台绑定语义化重命名为 `story-npc-*`；收口 `WorldEnemyRosterSessionPort`、`openSessionChest` 与场景层会话端口为必选契约并移除旧可选回退；同步更新 [story-and-quests.md](story-and-quests.md) 写明内容契约与引擎底层保留原语的边界。

---

## [2026-12-08] fix | GM 完成/跳转的内容加载、警告与事务收尾

- **内容加载（`src/debug/story-headless-content.ts`、`src/debug/story-headless-load.ts`、`src/gm-session-bridge.ts`）**：任务链地图之外再扫描地图刷怪表与任务物品生成点，补上捕捉目标、目标敌人和任务物品所在地图；返回给引擎的仍是子集，任务链引用的地图在 `world.json` 缺失时直接报错。
- **警告与收尾（`src/debug/gm-quest-completion.ts`、`src/debug/gm-actions.ts`）**：无头推进 warnings 合并进完成返回原因；完成弹窗抛错按警告处理，仍释放触发器并补存档；脱困走同一把 `storyBusy` 互斥锁；跳转与完成都用事务开始时的 `before.session` 作为推进源状态。
- **残血捕捉（`src/debug/story-headless-parity.ts`、`src/debug/story-headless.ts`）**：用敌人真实最大生命值把目标打到 25%，先写入会话血量再通知导演。
- **验证**：`tests/story-headless-gm-complete-gaps.test.ts` 新增 bridge 子集加载 + 真实会话状态完成 quest-282、缺失地图报错与捕捉血量断言；`tests/gm-complete-rewards.test.ts` 覆盖 warnings 合并；`tests/gm-complete-current-quest.test.ts` 覆盖弹窗抛错收尾与脱困互斥。`npm test` 70 条与 GM 完成样本 100 条通过。

---

## [2026-12-08] refactor | 跳转与完成收敛到同一条无头推进，等价性验证独立

- **契约文档（`docs/debugging-and-diagnostics.md`、`src/debug/AGENTS.md`、`docs/architecture.md`）**：`planQuestStart` 只做预览和阶段判定，跳转与「完成任务」都调用 `advanceStoryHeadless` 从当前存档向前推进。跳转不播放接取演出，只推进目标任务链，不主动触发路线外环境事件。完成任务成功后补播正式完成弹窗，推进期间全局互斥，购买任务物品的补足金币写入返回的 warnings。
- **验证章节（`docs/story-and-quests.md`）**：Tier 2 在 Tier 1 矩阵上叠加 487 GM 完成通道全扫。
- **验证**：`npm run lint:wiki`、`npm run typecheck`、`npm run lint:code` 通过。

---

## [2026-12-08] refactor | 生产层只剩一个剧情推进引擎

- **调试代码（`src/debug/quest-jump.ts`）**：`applyQuestStartPlan` 及其 `zeroGoals` / `fullGoals` / `patchedProgress` 移出生产代码；`planQuestStart` 保留为只读预览和 GM 跳转阶段判定。
- **测试夹具（`tests/helpers/quest-jump-fixture.ts`）**：旧静态写入原样迁入测试 helper，仅用于单测搭起点；`tools/test-quest.ts` 的 available 阶段改走 `advanceStoryHeadless`。
- **矩阵门禁（`tests/story-jump-matrix.test.ts`、`package.json`）**：删除只验证旧静态写入的 487×3 矩阵，`audit:story:matrix` 移除对应条目；跳转等价性由 `tests/story-jump-equivalence.test.ts` 覆盖。
- 同步更新 [story-and-quests.md](story-and-quests.md)、`src/debug/AGENTS.md` 与 `tests/helpers/AGENTS.md`。
- **验证**：`npm run typecheck`、`npm run typecheck:tools`、`npm run lint:code` 通过；剧情跳转/无头相关 5 个测试文件 92 条用例通过。

---

## [2026-12-07] fix | 跨图调试演出黑幕、任务跳转现场重放与可接取任务地图门禁

- **跨图演出黑幕（`src/domain/{story-performance,story-presentation-driver}.ts`、`src/rendering/story-presenter.ts`、`tests/{story-presenter,story-director-core}.test.ts`）**：跨图开场自动生成的加载黑幕不再一律留到演出结束。导演检查首幕后同一节点是否还有显式 `fade 0`：有则黑幕归脚本节奏，保留到淡入；没有则只当加载遮罩，首幕画完即抬起。脚本显式要求的 `initialCurtain` 不变，正常跨图区域事件的延迟揭示不受影响。
- **任务跳转现场重放（`src/debug/quest-jump-derivation.ts`、`public/content/campaign.json`、`tests/quest-jump-history.test.ts`）**：接取首幕的 `cast` 依赖世界现有实例（`unpositioned` / `inheritPosition`）且脚本后面不会重新定位时，重放写入口 `choice` 的前置事件；其他任务仍走轻量历史。`quest-75` 的可接取落点从边境关口南侧出口移到 `event-125` 演出交还控制权时的 `(72,232)`。
- **可接取地图门禁（`src/domain/session-quests.ts`、`tests/quest-ready-map-gate.test.ts`、[story-and-quests.md](story-and-quests.md)）**：`available` 状态的任务与 `ready` 一样按 `places.available` 过滤地图，同名 NPC 的复制图不会再在任务未声明接取的地图亮可接取任务槽；剧情亲手放置的实例保持原有例外。
- **露娜评价任务收敛到首都（`public/content/campaign.json`、`tests/{quest-ready-map-gate,fixtures/story-contract-snapshot}`）**：quest-489 原来在 9 张地图各有一条 `mapEntryPlacements` 与完整的 available/active/ready 地点列表，导致露娜和任务在 9 张图同时出现。现在只保留 `berkel-capital` 的摆放与三个阶段的单条地点，其余 8 张图不再生成露娜副本。

---

## [2026-12-07] update | 剧情条件扩展（金币/物品门槛与免交付结算）及 18 条支线任务交互重制

- **Wave 0 领域与校验契约扩展（`src/domain/{content,story-condition,quest-book,session}.ts`、`src/application/{world-campaign-validation,story-reference-validation}.ts`、`src/debug/quest-jump.ts`、`tools/audit-story-contract.ts`、`tests/quest-condition-and-handover.test.ts`）**：为 `StoryCondition` 新增 `money`（原始铜币 `atLeast`）与 `item`（物品持有数 `atLeast`）两类条件及依赖增量刷新；为 `QuestCommand` 的 `script-complete` 新增可选 `skipHandover?: boolean` 跳过常规 `handoverItems` 扣除（保持 `SAVE_FORMAT = 1` 不变），同步接入静态校验、行为契约快照格式化与调试跳转，并更新 [story-and-quests.md](story-and-quests.md)。
- **Waves 1–4 共 18 条支线任务玩法与演出重制（`public/content/{campaign,drops}.json`、`public/content/maps/{mine-undergrounds-b4-c02a1615,redhoods-hideout-basement-6ad1e625,sealed-dungeon-3-2-c961dc79}.json`、`tests/fixtures/{story-contract-snapshot,story-actor-ledger}.json`、`tests/{quest-redesign-variants,quest-redesign-wave3,quest-redesign-wave4,quest-enemy-story-removals}.test.ts`）**：分四波升级多分支交付与世界增益（`quest-71/131/89/169/483`）、战场自动结算与就地超度（`quest-42/226/477`）、环境调查/伏击/对决及 `reset-side-quests` 恢复与遭遇去重（`quest-65/74/87/360`）、多路线解法与残血逼供（`quest-37/93/94/95/476/478`，`quest-476` 改为 `interact` + `targetChanges` 并同步 `tests/quest-enemy-story-removals.test.ts` 覆盖 `targetChanges` 目标怪）；全战役扩展至 601 事件、703 脚本、745 舞台。

---

## [2026-12-07] update | 全量 416 张地图无损 WebP 转换与 Web 端 INPK 资源包本地缓存体系

- **416 张地图底图无损 WebP 转换（`tools/convert-maps-webp.ts`、`public/content/maps/`、`tests/asset-keep.test.ts`）**：以确定性 `sharp` 参数（`lossless: true, exact: true, effort: 6`）转换全部 416 张地图共 832 张 `ground`/`canopy` 图并逐像素断言 RGBA 一致，总大小从 60.78 MiB 降至 16.13 MiB（节省 44.65 MiB / -73.46%），同步更新地图 JSON 路径并提供 `--check` 校验模式。
- **Web 端 INPK v1 资源包构建、Service Worker 拦截与主线程启动同步（`src/application/{web-pack-format,web-pack-sw,web-asset-cache,content-loader}.ts`、`tools/{build-web-packs,build}.ts`、`src/main.ts`、`src/ui/{game-ui,formal-modal-view,title-menu-controller}.ts`）**：新增零依赖 INPK v1 二进制封装与确定性分包器（`build.ts` 在写完 Android 热更清单后编译独立 IIFE `dist/sw.js` 与 `dist/_packs/`，动态拆桶控制单包 `<= 5.5 MiB`）；主线程仅在 Web 生产构建执行 3 并发流式预下载、SHA-256 校验、逐包断点写 IndexedDB、离线复启、失败「重试 / 在线模式继续」双按钮兜底及标题设置页缓存清理；SW 同步加载 `active-index` 与 `previous-index` 支持多标签页旧版 `?v=` 零断链读取与异常透明回退网络。
- **静态服务缓存头、部署验收与 Android 隔离（`tools/{serve-built,deploy,update-manifest,verify-apk}.ts`、`tests/{serve-built,update-manifest,web-pack-format,build-web-packs,web-pack-sw,web-asset-cache}.test.ts`）**：`serve-built.ts` 补齐 `.inpk` 的 `application/octet-stream` 非压缩输出与 `/_packs/manifest.json`（`no-store`）、`/_packs/<id>-<hex16>.inpk`（`immutable`）、`/content-manifest.json?v=`（`immutable`）、`/sw.js`（`no-cache`）策略；`deploy.ts` 扩展资源包与 SW 验收；`update-manifest.ts` 与 `verify-apk.ts` 确保 Android OTA 与 APK 零泄漏 `_packs/`，同步更新 [audio-and-assets.md](audio-and-assets.md)、[deployment-and-endpoints.md](deployment-and-endpoints.md)、[android-and-update.md](android-and-update.md)、[src/application/AGENTS.md](../src/application/AGENTS.md) 与 [tools/AGENTS.md](../tools/AGENTS.md)。

---

## [2026-12-07] feat | 按背包图标选择性描边与锐度比例收细全部 14 把长枪 420 张手持切片

- **方案 1A 选择性描边与全线收细重绘（`tools/warrior-viewer/prototypes/spear/held-slices/style-01-basic.ts` 至 `style-14-sovereign-dragon.ts`）**：移除自动 4 邻域全周暗边包裹导致的 `+2px` 钝化膨胀，改为与 32×32 背包图标一致的选择性描边（受光面与枪尖前段纯亮锋直接切背景、仅在背光侧与根部保留 `D`/`w` 暗边），杆身统一由 `4px` 收窄为 `2–3px`，全部 14 把长枪枪头宽度严格对齐图标 `1.0×~1.2×` 比例（细针/红缨/骑兵/破甲 `3–4px`、柳叶/曲刃 `4–5px`、终局神枪主锋 `3–4px` 叠加镂空翼/月牙/三叉 `8–11px`），正式纸娃娃图集 `parts-2.png` 进一步紧凑至 `1017×495` 并同步重编无损 WebP 图集。
- **枪尖锐度与宽度预算门禁（`tools/warrior-viewer/prototypes/spear/{slice-contract,verify-spear-slices}.ts`）**：新增 `SPEAR_HEAD_BUDGETS` 与 `measureTipAndShaftProfile`，在 `verifySpearSlices` 与 `tests/warrior-viewer.test.ts` 中对全部 420 张切片无豁免强制校验距尖 4px 锐度、枪头最大总宽与中段杆宽上限。

---

## [2026-12-07] feat | 重绘全部 14 把长枪共 420 张人物动作手持像素切片并移除运行时算法生成

- **废除浮点投影与参数采样、切换手绘多角度像素图章组装的静态网格（`tools/warrior-viewer/prototypes/spear/held-slices/style-01-basic.ts` 至 `style-14-sovereign-dragon.ts`、`weapons.ts`、`weapon-styles-{early,mid,endgame}.ts`、`source.ts`）**：删除 `buildAngledSpear`、`buildIconProjectedSpear`、`sampleProjectedIconPixel` 与自动描边函数，保留 14 枚 32×32 背包图标不变，按 4 组手绘方向像素图章（水平、垂直、2:1 等轴、45° 对角）配合整数阶梯微倾移位组装 14 把长枪的枪头、吞口、尾铁与软饰，固化为 420 张静态 ASCII 像素切片（叶形红缨、尖叶青铜、四棱精铁、双倒钩猎矛、十字横耳精钢、双波丈八蛇矛、弯钩蓝绶龙牙、护手圆盘三角旗骑枪、四棱破甲锥配重锤、镂空月牙青绶银月、血槽双翼龙血、三叉紫绶破天、三齿骨节深渊、青核金翼苍龙），统一打包进单张 `parts-2.png` 并同步重编角色无损图集。
- **像素质量与握持校验门禁（`tools/warrior-viewer/prototypes/spear/{slice-contract,verify-spear-slices}.ts`、`tests/warrior-viewer.test.ts`）**：固化 420 张切片的单连通块、零 1×1 封闭针孔、零死黑描边、2.5D 左上顶光截面明暗受光法则、摆动帧软饰动态差异、91 组两两剪影唯一性、全动作手掌握杆距离与北向裆部零漏像素断言，更新 [lancer-balance.md](lancer-balance.md) 与 [tools/warrior-viewer/AGENTS.md](../tools/warrior-viewer/AGENTS.md)。

---

## [2026-12-07] feat | 建立剧情与任务三层自动化校对门禁与可读行为契约快照

- **单一真源世界变更提取（`src/domain/scene-delta.ts`、`src/rendering/story-presenter.ts`、`tests/support/quest-e2e-stage.ts`、`tests/helpers/story-playthrough.ts`）**：提取共享纯函数 `collectStoryWorldChanges`，消除演出器与两处无头测试替身各自抄写 `getWorldChanges` 导致的参数漂移（同步消除替身漏滤 `actor.removed` 隐患）。
- **可读行为契约快照（`tools/audit-story-contract.ts`、`tests/fixtures/story-contract-snapshot.json`、`tests/story-contract.test.ts`）**：锁定全部 487 任务、592 事件、678 脚本与 727 舞台的行为契约（前置条件、交付图、分职业奖励、`script:`/`event:` 后续接取链、舞台地图与坐标、走位终点及关键命令），纯对白文本润色零噪音，意外改歪任一项立即输出精确字段级差异。
- **全量行为矩阵与演出不变式（`tests/story-{quest,gm,negative,jump}-matrix.test.ts`、`tests/story-playback-invariants.test.ts`、`package.json`）**：固化 487×7 职业奖励矩阵、487 条 GM 完成通道与交付物回滚矩阵、跨图负向门禁/取消重入/缺前置早点交互保护矩阵、678 脚本跳过终态等价与跨图落图契约及 487×3 跳转无旧章残留矩阵（每套均带历史缺陷种子反作弊自证），并按 `audit:story:fast` / `audit:story:matrix` / `audit:story:full` 分层接入 [story-and-quests.md](story-and-quests.md)。

---

## [2026-12-07] fix | 任务与剧情演出全量代码审查、精简去冗与 487 任务根源性修复

- **任务核心与世界交互根因修复（`src/domain/{quest-book,quest-groups,story-world,session-quests,session,session-story-commands,interaction,story-npc-interactions,scene-visit,session-settlement}.ts`、`src/scenes/{world-interactions,world-story-projection}.ts`）**：修复 `QuestBook.forceProgress` 遗漏 `runningQuestIds` / 周期字段与无变化命令未清除覆写的问题并新增 `clearForcedProgress`，`plan()` 改为固定点刷新避免 `active ↔ ready` 漏解锁依赖任务；将 `StoryWorldState.isPlaced(id, map)` 严格按地图、非静态 `authority`、未移除与本轮访问计数收敛，修复 203 处跨图同名静态 ID 穿透 `places.ready` 的问题；`interactionEvent` 非事件地图直接拦截不再回落 `places.ready`；`Session.npcQuestSlot`/`marker`/`markerActor` 统一支持显式 `mapId` 与 `nearEvent` 对齐；修复 `SessionQuestCoordinator.refresh` 漏释放待交付人缺席、`releaseReadyActors` 遗漏原生 NPC 与误复活非交付发布人，并清理重复缓存键与冗余遍历。
- **剧情导演、舞台表现与 GM 调试闭环修复（`src/domain/{story-director,story-presentation-driver,story-runtime,story-scene}.ts`、`src/rendering/story-presenter.ts`、`src/scenes/story-stage-scene.ts`、`src/debug/{gm-actions,quest-jump*}.ts`、`src/ui/panels/gm-panel*.ts`）**：`StoryDirector.questNotice` 与 `runSessionQuestCompletion` 统一纳入 `run()` 生命周期持锁并延后后续自动剧情；修复 `canTrigger` 误锁 7 个可重复 `interactionEvent` 任务、外层包裹任务在剧情遭遇等待中返回失败、完成阻断时临时交付物泄漏与 `forcedProgress` 滞留、无前置完成事件（`quest-187` 等）缺少回退、`StoryPresenter` 跳过跨图返回覆盖逻辑舞台、`refreshPendingMemberAppearances` 中途跳过丢动作、`StoryStageScene` 释放中止时临时衣柜泄漏、`GmQuestTabController` 滚动重置被覆盖及 `quest-jump-replay` 死代码与 `reset-side-quests` / `not` 条件误判。
- **全战役 487 任务与 592 事件内容核对修复（`public/content/campaign.json`）**：补齐 `quest-223`（`event-263`）触发前置与地图防未接前置时崩溃；为 `event-175` 补 `repeat: true`；将 `event-299`（逐个击破）改造为按 `world.map` 分支东/西/北三岔口具体舞台（总舞台 `725 → 727`，同步 `tests/fixtures/story-actor-ledger.json`）；收敛 7 条 `places.ready` 宽泛地图漏判（`quest-50/122/154/198/252/295/287`）并补齐 `event-241` 清理；修正 11 处过时 `waitEncounter.map`、5 处伊琳妮亚多图未限域 `near` 事件（`event-452..455/479`）、2 处不可达 `done` 节点（`event-90/92`）、8 条任务残留不可达/测试地图及 13 处无效世界命令。
- **静态校验补盲与测试加固（`src/domain/story-script.ts`、`src/application/{world-campaign-validation,story-reference-validation,story-performance-validation}.ts`、`tools/audit-stage-maps.ts`、新增 `tests/{story-director,story-presenter,story-stage-scene}.test.ts`）**：统一 `flattenStoryActions` 并递归展开 `parallel`，把职业分支全职业覆盖、多图 `near` 作用域、`mapFromStage` 遭遇图一致性、未定位世界演员走位路径、不可达脚本节点与 `world-object place` 边界校验全部沉淀进共享校验器；同步修复连续 487 任务 E2E 跨图探测传参并更新 [story-and-quests.md](story-and-quests.md) 与 [debugging-and-diagnostics.md](debugging-and-diagnostics.md)。

---

## [2026-12-07] fix | 将 5–105 级长枪手持切片改为基于 32×32 背包图标的逆映射投影

- **背包图标单一真源驱动手持切片（`tools/warrior-viewer/prototypes/spear/source.ts`、`export.ts`、`tools/build-spear-class.ts`）**：移除原先用参数化 `Math.sin` 近似绘制进阶刃型的分支，改为对 5–105 级全部 13 把长枪直接从各自已通过验收的 32×32 背包图标网格做带 45° 细线保连的逆映射投影（投射枪头、吞口、倒钩/横挡/月牙/风翼/龙翼与尾锤），中间衔接无锯齿直杆，吞口处叠加随动作飘摆的动态红缨/飘带/三角旗，并按实际像素包围盒留 1px 安全边紧裁并同步调整锚点（握点零偏移且 `parts-2.png` 保持单张紧凑图集）。1 级红缨铁枪 `spear-style-1` 保持像素级完全一致。
- **地面掉落图收窄对齐（`weapon-styles-{early,mid,endgame}.ts`）**：同步收窄其余 13 枚 16×16 地面掉落图的枪头与杆身比例，并完成全部 14 把长枪的背包/掉落/南向/西向/北向/城镇背枪/平刺视觉复核。

---

## [2026-12-06] update | 按狂战士对应等级原版武器色阶重绘全部 14 把长枪配色

- **全线 14 套调色板对齐原版狂战士双手武器（`tools/warrior-viewer/prototypes/spear/weapons.ts`、`weapon-styles-{early,mid,endgame}.ts`、`source.ts`）**：从原版狂战士对应等级双手武器（`basic-greatsword`、`angurvadel`、`bulova`、`double-crescent-blade`、`zwei-hander`、`dragon-tooth-2`、`great-sword`、`giant-extreme-sword`、`silver-sword`、`giant-genocide-sword`、`lance-of-longinus`、`destruction-scepter`、`giant-sword-of-truth`）采样真实像素 RGB 重建全部 14 套调色板，收敛高饱和度色彩为《艾诺迪亚4》暗调冷金属与古旧材质基调，并保留小面积宝石/旗帜点缀。
- **文案与产物同步（`tools/build-spear-class.ts`、`public/content/items.json`、`public/assets/wardrobe/parts-2.png`、`public/assets/ui/menu-icons.webp`）**：同步 8 处武器描述中的颜色词使其与新配色一一对应，重新导出 420 张手持切片与 464 帧图标图集，并完成 14 把长枪与对应狂战士原版武器的逐行视觉对照复核。

---

## [2026-12-06] feat | 补齐龙枪武士全部 14 把长枪独立像素图标、地面掉落图与手持外观并校对文案

- **武器命名与文案校对（`tools/build-spear-class.ts`、`public/content/items.json`）**：将 5 级「民兵长枪」更名为「青铜战矛」（保留内部 ID `militia-spear`），清理「龙牙长枪」测试标注与重复句及「蛇形长枪」开发备注，统一润色 1–105 级全部 14 把长枪描述使其与材质、刃型及视觉特征一致。
- **14 套独立像素武器资产与手持几何引擎（`tools/warrior-viewer/prototypes/spear/weapons.ts`、`weapon-styles-{early,mid,endgame}.ts`、`source.ts`）**：以代码像素网格与 14 套独立调色板为其余 13 把长枪补齐 32×32（@2× = 64×64）背包图标、16×16（带 `#181c18` 落地投影）地面掉落图与 30 切片手持外观（`spear-style-1` 至 `spear-style-14`，共 420 切片打包为单张 `1022×607` 的 `parts-2.png`，`menu-icons.webp` 更新为 464 帧）；同步完成 14 把武器的全量视觉复核与高阶刃型镂空/边缘防裁切修正。
- **测试与文档**：更新 `tests/spear-class-integration.test.ts`、`tests/warrior-viewer.test.ts`、[lancer-balance.md](lancer-balance.md)、[audio-and-assets.md](audio-and-assets.md) 与 [tools/warrior-viewer/AGENTS.md](../tools/warrior-viewer/AGENTS.md)。

---

## [2026-12-06] fix | 调试状态页按当前任务逐个展示完整任务名按钮并在空列表时隐藏

- **状态页多任务完成与滚动区（`src/ui/panels/gm-panel-quests.ts`、`src/ui/panels/gm-panel.ts`）**：删除 `nextAvailableMainQuest` 与无进行中任务时自动“跳到下一个任务”的回退分支；新增 `statusCompletableQuests` 提取日志内进行中/待交付任务（主线在前、支线在后，保留完整可读任务名）。状态页在 `[穿墙]`/`[2 倍速度]` 下方渲染 2 列可滚动区域 `gm-status-quests`，为每条任务提供独立完成按钮并调用 `completeCurrentQuest(questId)`；当前任务列表为空时隐藏整个完成区域。
- **测试与文档**：更新 `tests/gm-quest-panel.test.ts`、`tests/story-menu-interactions.test.ts` 与 [debugging-and-diagnostics.md](debugging-and-diagnostics.md)。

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
- `tools/test.ts --all` 默认排除两条 487 E2E；当时新增逐任务闭环与一镜到底连续通关两条命令，`npm run audit:story:full` 串行调用两者。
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

---

## [2026-12-06] feat | 持续增益循环地层放置与长枪三项主动增益表现更新

- **领域与渲染契约（`src/domain/battle-buff-types.ts`、`src/application/battle-schema-validation.ts`、`src/domain/combat-conditions.ts`、`src/rendering/buff-loop-renderer.ts`、`src/rendering/characters.ts`）**：`BattleBuffEffect.loopEffects` 新增可选 `placement`（`'above-characters'` | `'ground'`）；`BuffLoopRenderer` 将 `'ground'` 循环置于角色容器前段、`'above-characters'` 置于末尾；`characters.ts` 导出 `groundBuffLoopCount` 与 `characterTopLayerIndex`，`replaceLayers`、后像与附着战斗特效统一按地层前缀偏移插入，确保地层光环始终位于人物背后且无单帧闪烁。
- **长枪主动增益表现（`tools/warrior-viewer/prototypes/spear/effects-source.ts`、`export.ts`、`tools/build-spear-class.ts`、`public/content/battle.json`）**：移除凝锋、游龙步、疾风枪势的 `appearanceColors` 人物染色；凝锋移除原 `starburst-gold` 竖枪拖影与 `flash-gold`，替换为 10 帧双层循环金芒特效 `spear-focus-edge-back`（地层）+ `spear-focus-edge`（顶层）；三项主动增益全部接入 `loopEffects`，在增益持续期内无缝循环播放施放特效。
- **回归测试**：`tests/buff-loop-renderer.test.ts`、`tests/warrior-viewer.test.ts` 与 `tests/spear-class-integration.test.ts` 覆盖地层/顶层循环排序、附着特效层序、凝锋像素质量、无变色校验与运行时循环衔接。
- 同步更新 [ui-and-rendering.md](ui-and-rendering.md)。

---

## [2026-12-06] fix | 待交付任务只在 places.ready 声明的地图亮起

- **任务槽门禁（`src/domain/session-quests.ts`）**：`ready` 状态的任务按 `places.ready` 过滤地图；声明了 `interactionEvent` 的任务仍以事件地图为准。每座城都摆着的同款 NPC（如路障）只在交付剧情所在地图出现任务图标，交互后不会再被后续剧情拉回原地图。
- **内容（`public/content/campaign.json`）**：`quest-381/467/474` 的 `places.active/ready` 从全部原生摆放收敛到各自交付剧情地图（`shadow-forest-east` / `blackhoods-hideout-86afa206` / `drow-s-soul-district-1-0a15bce1`）。
- **回归测试（`tests/quest-ready-map-gate.test.ts`）**：覆盖首都路障不接丛林任务、三张交付地图各自命中，以及多地图合法交付（`quest-115`）不被误伤。
- 同步更新 [story-and-quests.md](story-and-quests.md)。验证：`npm run validate:content`；相关任务、菜单与跳转测试 342 条通过。

---

## [2026-12-06] fix | GM 完成任务改走正式完成脚本与事件

- **完成通道（`src/debug/gm-actions.ts`）**：删除 `questCompletionEvents`、`installQuestReady`、`armReadyStoryEvent`。完成任务按正式 NPC 交付顺序解析 `interactionEvent` → `completeScript` → `quest-jump-index.ts` 的 `completers`（已排除任务完成后的后续事件），只补接取、交付物和目标条件；结算、扣交付物、发奖励、接取下一任务全部由正式代码执行。
- **条件补入**：`all` 任务用 `QuestBook.forceProgress` 只钉住当前任务，避免全局 `fact` 同时推进共享同类目标的任务；完成剧情启动失败时撤回临时补入的交付物；等待中的事件级 `waitEncounter` 也纳入优先结算。
- **回归测试（`tests/gm-complete-rewards.test.ts`）**：覆盖同人任务完成对白与弹窗、首次点击发奖、交付物扣除与下一任务接取、共享触发条件不误完成、章节选择分支、完成事件条件未满足时仍能结算。
- 全量核对 354 条有奖励任务，奖励收据 0 条不一致。同步更新 [debugging-and-diagnostics.md](debugging-and-diagnostics.md) 与 `src/debug/AGENTS.md`。

---

## [2026-12-07] fix | 剧情放置实例不受 places.ready 交付门禁

- **任务槽门禁（`src/domain/session-quests.ts`、`src/domain/session.ts`）**：`ready` 任务的 `places.ready` 门禁只作用于地图原生实例；剧情亲手放置的实例（`storyWorld.isPlaced`，含移动 NPC 与捕获目标）按剧情所在位置交付。缓存键加入实例来源与 `storyWorld.revision`，剧情放置/移除后立即重算。
- **调用点（`domain/story-npc-interactions.ts`、`domain/interaction.ts`、`scenes/world-interactions.ts`、`scenes/world-story-projection.ts`）**：把实体 id 传给任务槽/图标查询，让正式交互能区分原生复制实例与剧情实例。
- **回归测试（`tests/quest-ready-map-gate.test.ts`）**：覆盖剧情放置实例原地交付，同时地图原生实例仍被门禁。
- 487 任务闭环 E2E 231/231 通过（修复了移动 NPC `quest-107` 在非 `places.ready` 地图交付的问题）。

---

## [2026-12-07] feat | 同人任务奖励冒险家礼盒

- **内容（`public/content/campaign.json`）**：`quest-489「亲~我需要你的评论~」` 的 `rewards.items` 增加 1 个 `adventurer-set`（冒险家礼盒，开启后获得战神斗篷）。礼包仍在 `items.json.reservedItems` 与 `drops.json.reservedDrops` 中，精英/Boss 保留掉落通道不变。
- **校验（`src/application/world-campaign-validation.ts`）**：新增 `QUEST_RESERVED_REWARDS` 白名单，按「任务 + 物品」放行该保留礼包作为完成奖励，不再要求把它从保留道具池移走。
- **回归测试（`tests/gm-complete-rewards.test.ts`）**：断言同人任务完成后收据包含冒险家礼盒且背包实际持有 1 个。
- 同步更新 [items-and-economy.md](items-and-economy.md)。验证：`npm run validate:content` 通过。

---

## [2026-12-07] fix | 全量任务校对后的完成弹窗、兄弟任务交付物与职业奖励

- **调试完成（`src/debug/gm-actions.ts`、`src/domain/story-director.ts`）**：`session` 通道同步结算后补播正式完成弹窗；完成事件/脚本会同时结算兄弟任务时，按全部待结算任务的总量补齐 `handoverItems`；没有交付 NPC 的任务优先走正式完成事件，避免执行只在调试/跳转里可达的完成脚本。
- **任务链（`public/content/campaign.json`）**：`complete:quest-138` 补接取 `quest-139`，与正式区域事件 `event-167` 保持一致。
- **职业奖励（`public/content/campaign.json`、`tests/quest-lancer-rewards.test.ts`）**：`knight-uniform`、`quest-86/124/135/142/169/253/318` 补齐 `lancer` 分支；三个武器任务分别补 `serpent-spear`、`armor-piercer-spear`、`sky-piercer-spear`。
- **内容措辞（`public/content/campaign.json`）**：两个任务组标题由“第7章隐藏任务/第12章隐藏任务”改为“第7章战斗任务/第12章战斗任务”。本项目没有传统隐藏或彩蛋任务，`journal: false` 统一叫日志外任务。
- **验证**：五段逐条校对覆盖 487 条任务；487 闭环 E2E 231/231；GM/任务测试 154 条、菜单/任务机制 201 条、新增回归 11 条通过；typecheck、lint:code、lint:wiki、validate:content 通过。

---

## [2026-12-07] fix | 禁止可重复任务跳过交付物

- **任务结算（`src/domain/quest-book.ts`、`src/application/world-campaign-validation.ts`）**：`script-complete` 的 `skipHandover` 只允许非重复任务；内容校验和运行时同时拒绝可重复任务，避免每周期不扣交付物反复领奖。
- **回归测试（`tests/quest-condition-and-handover.test.ts`）**：正常 `skipHandover` 仍发放奖励；可重复任务使用 `skipHandover` 在内容校验和运行时都抛错。
- 同步更新 [story-and-quests.md](story-and-quests.md)。

---

## [2026-12-07] docs | 写清 waitEncounter 后的舞台重声明契约

- **剧情文档（`docs/story-and-quests.md`）**：明确 `waitEncounter` 节点结算后，下一段演出必须重新声明 `stage` 与 `cast`；运行时在等待期间保留旧舞台只是实现细节，不作为内容复用契约。校验器继续按舞台重置处理，不依赖战斗期间舞台未被释放。

---

## [2026-12-09] feat | 把作者写好的任务完成台词接进交付演出

- **内容（`public/content/campaign.json`）**：为 149 个有交付 NPC 的侧线/日志外任务补 `completeScript`，或在对白位插入作者已有的 `completeText`；任务目标、奖励、交付物、交付地图与任务链不变。另为 7 个任务补齐接取简报、交付选择与第一人称 `progressText`，并修正 quest-350（交付人应为平陀）、quest-183、quest-130、quest-231 的名字写法。
- **文档（`docs/story-and-quests.md`）**：写明 `completeText` 只做校验、运行时没有展示位；需要在交付时显示，必须写进 `completeScript` 的 `dialogue` 节点。
- **回归测试（`tests/quest-redesign-batch5.test.ts`）**：覆盖暗精灵之剑四连、quest-471 双选择、quest-278/66 交付演出，并对全部接入项断言「对白 → 结算 → 完成弹层」结构；22 个旁白、教程、说话人错配或事件结算任务保持不接入。
- 验证：`npm run validate:content`；`npm test -- tests/quest-redesign-batch5.test.ts`（6/6）；`npm run audit:story:contract`；`npm run audit:story`。

---

## [2026-12-09] feat | 支线改造第一批：补给线三幕与猎手的遗物

- **内容（`public/content/campaign.json`）**：quest-230 增加拆封/封存选择与 flag 分支；quest-232 从“收集 4 根毒针”改成 western-deponin 三处货运线索，新增 `event-quest-232-depot-truth` 现场反转与留/烧账本选择，完成后复用链式脚本自动接 233；quest-233 增加揭发/包庇/转送三向收尾；quest-223 增加猎袋、笼门两处调查线索与真相/安慰/沉默三选一。核心奖励、任务与目标 ID、交付地图保持。
- **调试装配（`src/debug/quest-jump.ts`）**：接取入口事件若在同一脚本里结算它条件引用的前置任务，规划器按“入场状态校验事件条件、事件结算后校验目标任务前置”处理，避免现场反转事件被误当成只置为 ready 的接取入口。
- **文档（`docs/story-and-quests.md`）**：新增「支线改造原则」，写明五步流水线、六类主模板、选择标准与标识/存档约束。
- **回归测试（`tests/quest-remodel-batch1.test.ts`）**：覆盖补给线三幕、232 线索与账本选择、233 揭发、223 真相抉择、奖励收据与存读档。
- 验证：`npm run validate:content`；定向测试 3/3；`npm run audit:story:fast`（17/17）；`旧 487 任务逐任务 E2E`（231/231 任务组，487/487 任务）；`npm run typecheck`；`npm run lint:code`。

---

## [2026-12-09] feat | 支线改造第二批：审问、指名对峙与货箱暗账

- **内容（`public/content/campaign.json`）**：quest-277 增加接取简报与揭穿/照顾/隐瞒三选一；quest-170 从「祭司 5 名 + 士兵 5 名」改成各 1 次残血审问（`targetChanges`），交付时选择带回活口/说明士兵被逼/谎称都死了；quest-225 从「回收 10 份物资」改成货箱、暗账、越狱犯供词三处调查（越狱犯用 `targetChanges` 映射 `enemy-convict-1`），交付时选择揭穿/圆场/封口。核心奖励、任务与目标 ID、交付地图保持。
- **测试（`tests/quest-remodel-batch1.test.ts`）**：补充 277/170/225 的残血交互、目标推进、选择 flag、奖励收据与存读档；结构守卫锁住目标形态与核心奖励。
- 验证：`npm run validate:content`；定向测试 13/13；`npm run audit:story:fast`（17/17）；`旧 487 任务逐任务 E2E`（231/231 任务组，487/487 任务）；`npm run typecheck`；`npm run lint:code`。

---

## [2026-12-09] feat | 主线表现形式第一批：打开森林的路

- **内容（`public/content/campaign.json`）**：quest-10 的完成脚本加入第一次遇到格鲁曼的 4 句对白（锚点「你是...？」），完成后仍自动接 quest-11；event-28 的蜘蛛洞穴出口镜头后加入 2 句凯恩对白，保留原舞台、镜头、等待与 quest-30/31 结算。只加 `presentation`，不改命令、出口、奖励与任务链。
- **文档（`docs/story-and-quests.md`）**：新增「主线表现形式（按节拍）」五条规则与动之前的检查，并明确支线结构改造不碰主线目标与流程。
- **测试（`tests/main-story-presentation-batch1.test.ts`）**：quest-10 对白与奖励收据、event-28 触发与双任务结算、命令/出口结构守卫。
- 验证：`npm run validate:content`；定向测试 3/3；`npm run audit:story:fast`（17/17）；`旧一镜到底连续通关 E2E`（退出码 0）。

---

## [2026-12-09] feat | 主线表现形式第二批：结界石与防御墙

- **内容（`public/content/campaign.json`）**：event-272 第一块结界石加入尤希娅/凯恩的仪式对白；event-273 暗精灵灵魂揭示后补上“不是敌人，是被困住的灵魂”；complete:quest-260 把精灵队长的单句扩成 5 句，保留原完成命令与后续链；event-280 防御墙消失后加入凯恩反应，保留两处 NPC 移除与 `item-take`。全部只加 `presentation`。
- **测试（`tests/main-story-presentation-batch1.test.ts`）**：新增 event-272 运行时触发与自动接 quest-239，以及结界石/防御墙的结构守卫，锁住命令、移除与出口。
- 验证：`npm run validate:content`；定向测试 5/5；`npm run audit:story:fast`（17/17）；`旧 487 任务逐任务 E2E`（231/231 任务组，487/487 任务）；`旧一镜到底连续通关 E2E`（退出码 0）。

---

## [2026-12-09] fix | 撤回蜘蛛洞穴出口的新增对白

- **内容（`public/content/campaign.json`）**：event-28 原本是纯舞台、镜头与等待转场，没有对白；删除本次新增的两句凯恩对白，保留原有舞台、镜头、等待与 quest-30/31 结算。quest-10、三块结界石和防御墙的演出保持不变。
- **测试（`tests/main-story-presentation-batch1.test.ts`）**：移除 event-28 的对白断言，保留 quest-10 与结界石/防御墙的演出守卫。
- 验证：`npm run validate:content`；定向测试 4/4；`npm run audit:story:fast`（17/17）。

---

## [2026-12-10] fix | 旧档任务目标按当前内容对齐

- **问题**：旧存档里的任务目标结构早于当前内容。读档时 `QuestBook.prepareRestore` 要求每个当前目标都存在且进度不超过数量，旧档因此报「任务快照缺少目标 objective-1」并显示「游戏存档出错」。
- **修复（`src/application/saved-game.ts`）**：正常路径中 `SaveSlots.inspect` 已把 format 1 升成 2，按源格式判断会漏修；改为 `prepareSavedGame` 对所有存档按当前任务定义检查结构。缺失目标补 0、已删除目标丢弃、超数量夹到数量；quest-170、quest-225、quest-232 这些语义已改变的目标登记在 `CONTENT_GOAL_RESETS` 并清零。结构一致的存档不被改动。
- **测试（`tests/saved-game.test.ts`）**：覆盖 format 1 缺目标、已迁移成 format 2 的旧目标结构、以及语义改变目标的清零；15/15 通过。
- **文档（`docs/save-and-cloud.md`）**：补「任务目标按当前内容对齐」的触发条件、修复规则与写回边界。
- 验证：`npm test -- tests/saved-game.test.ts`（15/15）；`npm run lint:code`。

---

## [2026-12-10] feat | 契约门禁拦截已有任务的目标定义变化

- **工具（`tools/audit-story-contract.ts`）**：快照新增 `questGoalDefinitions`，记录每个任务目标的 `kind`、目标与数量。`-- --update` 在 `SAVE_FORMAT` 未升时，拒绝已有任务新增目标、删除目标、改变目标类型/目标/数量；新增一个全新任务及其目标仍允许。这样“给旧任务加一个目标”不再能悄悄绕过格式升级。
- **测试（`tests/story-contract.test.ts`）**：新增给已有任务加目标、改目标数量、只改目标文案三组用例；文案变化仍然放行，避免把纯展示改动也拦掉。15/15 通过。
- **基线（`tests/fixtures/story-contract-snapshot.json`）**：登记当前 450 条目标定义指纹。
- **文档（`docs/story-and-quests.md`、`docs/save-and-cloud.md`）**：写明已有任务增删目标或改变定义必须升格式并登记迁移，新增任务不受限制。
- 验证：`npm test -- tests/story-contract.test.ts`（15/15）；`npm run audit:story:contract`（487 任务、602 事件、833 脚本、746 舞台）。
---

## [2026-12-15] feat | 自在探索 43 张地图贴图、49 扇主线后出口与地形碰撞实装

- **运行时贴图与出口（`src/rendering/challenge-overlays.ts`、`src/rendering/map-assets.ts`、`src/scenes/world-prefetch.ts`、`tools/asset-keep.ts`、`tools/build-web-packs.ts`）**：43 张覆盖地图在主游戏运行时改用 `public/assets/challenge/maps/<id>/{ground,canopy}.webp`，原图保留给工作台与离线校验；49 扇新出口写入各地图 `exits`，成对出口落到对端落点，单向补门通过 `arrival` 声明目标落点与朝向，并在 `campaign.exitRules` 以 `quest-453` 完成条件门控，主线未完成时出口不触发，覆盖贴图与地形碰撞始终生效。
- **地形碰撞与清理（43 张覆盖地图 JSON、`public/content/`、`public/assets/maps/`）**：按 `tools/challenge-regions/*-paint.ts` 同步 29 张地图的 243 个 `blocked` 格，打通新画通道并封住新画崖壁、台地边缘与墙体，基线登记于 `tests/fixtures/challenge-terrain-collision.json`；删除 29 张无剧情、事件、出口或运行时引用的地图，保留 5 张仍被剧情事件与舞台引用的地图，当前共 387 张地图。
- **测试与验证**：`npm run typecheck`、`typecheck:tools`、`lint:code`、`lint:wiki`、`validate:content`、`convert-maps-webp --check`、`test:content-build`、`npm run build`、`audit:assets` 与相关单测通过。
