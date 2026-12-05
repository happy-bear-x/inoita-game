---
type: subsystem
title: 战斗内核、敌人生命周期与队伍 AI
updated: 2026-12-05
sources:
  - public/content/battle.json
  - public/content/world.json
  - src/application/world-campaign-validation.ts
  - src/domain/content.ts
  - public/content/companions.json
  - public/content/story-classes.json
  - src/domain/combat.ts
  - src/domain/basic-attack.ts
  - src/domain/combat-targeting.ts
  - src/domain/target-charge.ts
  - src/domain/rear-teleport.ts
  - src/domain/skill-geometry.ts
  - src/domain/combat-runtime.ts
  - src/domain/combat-action-dispatcher.ts
  - src/domain/combat-actor-stats.ts
  - src/domain/combat-settlement.ts
  - src/domain/combat-hit-settlement.ts
  - src/domain/combat-skill-settlement.ts
  - src/domain/combat-settlement-types.ts
  - src/domain/combat-conditions.ts
  - src/domain/enemy-roster.ts
  - src/domain/world-enemies.ts
  - src/domain/enemy-ai.ts
  - src/domain/party-ai.ts
  - src/domain/party-follow.ts
  - src/domain/party-tactics.ts
  - src/domain/friendly-summon-ai.ts
  - src/domain/summon-lifecycle.ts
  - src/domain/story-skills.ts
  - src/domain/companion-progression.ts
  - src/domain/skill-learning.ts
  - src/domain/pressure-enemies.ts
  - src/domain/navigation.ts
  - src/domain/navigation-world.ts
  - src/domain/pathfinding.ts
  - src/domain/flow-field.ts
  - src/domain/attack-splash.ts
  - src/domain/molten-armor.ts
  - src/scenes/world-combat.ts
  - src/scenes/world-combat-host.ts
  - src/scenes/world-combat-party.ts
  - src/scenes/world-combat-enemies.ts
  - src/scenes/world-combat-actions.ts
  - src/scenes/world-combat-defeat.ts
  - src/scenes/world-combat-settlement-wiring.ts
  - src/scenes/world-combat-snapshot.ts
  - src/scenes/world-combat-diagnostics.ts
  - src/scenes/combat-skill-assets.ts
  - tests/combat-kernel.test.ts
  - tests/combat-line-of-attack.test.ts
  - tests/party-follow.test.ts
  - tests/spear-class-integration.test.ts
related:
  - architecture.md
  - character-and-combat-numbers.md
  - progression-and-economy-numbers.md
  - story-and-quests.md
  - items-and-economy.md
  - ui-and-rendering.md
---

# 战斗内核、敌人生命周期与队伍 AI

战斗规则全部位于 `src/domain/`，场景层的 `WorldCombat`（`src/scenes/world-combat.ts`）作为精简协调门面，通过 `WorldCombatHost` 暴露 `enemies`（`world-combat-enemies.ts` 独占敌人/召唤物/流场/压测状态）、`party`（`world-combat-party.ts` 独占伙伴/同步状态机/跟随禁区缓存）、`defeats`（`world-combat-defeat.ts` 独占阵亡与死亡补间）与 `actions`（`world-combat-actions.ts`）四个窄状态拥有者端口，协同 `world-combat-host.ts`、`world-combat-settlement-wiring.ts`、`world-combat-snapshot.ts`、`world-combat-diagnostics.ts`、`CombatSkillAssetManager` 和 `CombatStatusVisuals` 将领域引擎接入每 60ms 推进一次的逻辑帧（非受控单位避让剧情触发区的纯几何导航判定已下沉至 `src/domain/party-placement.ts`）。

## 1. 动作控制、技能几何范围与结算管线

- **动作起手与输入门控**：
  - `CombatController`（`combat.ts`）管理选敌、接近与出招。手动主动技能（`requestManualSkill`）可接管普攻；冷却/蓝耗/条件不足时继续原普攻，条件满足但缺必需目标时停止普攻。主动技能之间不排队；施放期间忽略移动摇杆与其他技能输入。受控角色无自动寻路器，当目标与自身之间的攻击视线被地形或机关阻挡时，直线接近立即终止返回 `no-target`，防止卡墙锁死移动摇杆。
  - 手动攻击性技能自然收招后，自动尝试接一次普攻连打（有目标沿用、无目标按普攻搜索，无果或玩家移动即停；增益/治疗/召唤技能不触发连打）。
  - `battle.json.basicAttacks` 支持 `combo` 二、三段连击配置（覆盖四向 `clips`、出手帧与挥砍特效，伤害继承基础 profile）；仅玩家与伙伴装备态解析多段连击，敌人始终只走第一段。
- **距离度量、攻击视线阻挡、几何范围与强制位移（`basic-attack.ts`、`navigation.ts`、`navigation-world.ts`、`combat-targeting.ts`、`target-charge.ts`、`rear-teleport.ts`、`skill-geometry.ts`）**：
  - 近身接近距离 `approachDistanceUnits`（实体边缘横纵距离各除 8 取整再加 2 单位）与八方向距离在 `basic-attack.ts`；`targetRangeMetric: "octagonal-grid"`（八方向整数近似按 8px 取整，缺省圆形距离）、`areaShape`（`line`、`sector`、`front-circle`、`cross`）、`maxTargets` 与 `resolveCueTargets` 在 `combat-targeting.ts`（玩家出招与队友 AI 共用，射程加成延伸半径与走廊长度）；召唤落点与逐帧步进在 `skill-geometry.ts`。
  - **统一地面攻击视线（`NavigationWorld.hasLineOfAttack`、`actorBlocksLineOfAttack`、`placementBlocksLineOfAttack`）**：以角色地面脚底坐标在二维瓦片格上做精确四向对称射线步进（`segmentBlockedByTerrain`，含 `# .` / `. #` 对角线阶梯崖壁夹角封堵）并对启用态的实体阻挡机关（门、栅栏、路障、大巨石、书柜、树、结界墙等，演员定义或地图实体上显式标记 `lineOfAttackBarrier`，实体级标记优先，`segmentBlockedByBox`）做线段裁剪；普通宝箱、优质宝箱、坟墓和平铺蜘蛛网不阻挡攻击，剧情控制的两张蜘蛛网由实体级标记单独保留。敌我战斗单位、可破坏罐子以及人物 NPC/泉水/地面开关不充当防弹掩体；追踪飞弹按发射瞬间起点 `launchOrigin` 复核（目标躲入墙后零伤害零受击特效，射手射后退入掩体仍正常命中），驻留地面法阵与天降陨石（`stationary` / `position`）在落点处按径向视线阻挡防穿墙，友方治疗与群体增益（含「耀眼的闪光」与「圣徒之牺牲」）不受地形遮挡。
  - 强制位移均要求落点**整个碰撞盒站得住**、对目标具备无阻挡 `hasLineOfAttack` 且与施法者同属一块连通地形（`sameTerrainRegion` + 直线内容机关检查，不把会移动的敌我角色当永久墙），但无落点时的回退分支不同：
    - **冲锋（`target-charge.ts` `planCharge`）**：网格搜索与直线回退均要求落点对目标具备 `hasLineOfAttack`（防止斜擦薄墙停在墙异侧空挥吞蓝耗与冷却），无合法可命中落点时取消返回 `no-target`；
    - **背刺/绕后瞬移（`rear-teleport.ts` `planRearTeleport` / `rearLanding`）**：在目标背后及周围同心网格搜索可站点，且要求落点到目标同时具备无阻挡 `hasLineOfAttack`（防止贴薄墙目标触发穿墙瞬移）；若无合法落点**不取消技能**，而是留在原地剥离位移相关 `units` 并播完动作；逐帧 `positionTransition` 遇阻仅跳过受阻步。
- **属性聚合与命中反应管线**（具体面板派生、命中格挡暴击乘区、异常帧龄与仇恨公式见 [角色面板与战斗伤害数值](character-and-combat-numbers.md)，怪物缩放与佣兵掷骰/组队技能表见 [成长、装备强化与经济数值](progression-and-economy-numbers.md)）：
  - `CombatActorStats`（`combat-actor-stats.ts`）聚合面板、装备词条、被动、组队光环与 Buff；生命和法力上限只允许由面板（等级/加点/装备）和主动增益决定（被动的 `attribute` 严禁修改 `maxHealth` / `maxMana`）。五维技能权重具名合计后除 10 截断。存在随时间增长的蓝耗修正（`hasManaCostAttributeRamp`）时调用方禁止缓存蓝耗。
  - `CombatSettlementEngine`（`combat-settlement.ts`）联合 `combat-hit-settlement.ts`、`combat-skill-settlement.ts`、`combat-settlement-types.ts`、`combat-effect-executor.ts`、`combat-hit-resolution.ts`、`combat-reaction-pipeline.ts` 与 `combat-follow-ups.ts` 处理命中/技能结算、同帧死亡、保护分摊（如 `resolveHolySacrifice` 圣徒之牺牲）与私有追击（神之定义、地狱之落雷）。一次范围结算中同类命中音效（暴击/格挡/命中/未命中）按「帧号 + 出手者 + 结果类」只响一声。

## 2. 敌人名册、唯一死亡单与刷新规则

- **名册坐标所有权（`battle.ts`、`enemy-roster.ts`、`world-combat-snapshot.ts`）**：`PlacedEnemy.spawn` 只表示本次实例的落位点，生成或恢复时决定，AI 移动不回写；快照捕获经 `captureState(positionOf)` 在边界读取视觉实时位置并序列化为 `x/y`，恢复时再成为落位点。静态生成点仍由 `WorldEnemyRoster.source()` 提供 AI 归宿。
- **在场唯一真源（`WorldEnemyRoster.isPresent`）**：综合地图静态生成点（直接遵循原版 `enemy-availability` 剧情开关与可见状态，不按主角等级分档）、进行中任务恢复、剧情动态摆放、死亡期限和残血捕捉记录；选敌、普攻、技能与结算统一查 `isPresent`。队伍人数变化时按实际生命上限保持敌人血量比例。
- **死亡单唯一结算入口（禁止每帧巡检 0 血）**：
  - 命中将活怪打到 0 血时立即退出选敌与碰撞并开出死亡单，`defeatPresentation: "vanish"` 的常规怪物在 660ms（11 逻辑帧）消散动画结束后由 `Session.settleEnemyDefeat` 原子提交一次（`defeatPresentation: "none"` 的可破坏物等延迟 0 帧当帧结算），严格保持「先推进击杀任务计数 → 再按任务运行池读取任务掉落需求 → 提交死亡记录、保底、地面奖励、宝箱衍生怪与经验」的顺序。
  - 读档、检查点或刷怪边界遇到 0 血敌人时补开单；存档与检查点捕获前均调 `settleForSave()`，回滚或替换会话前调 `discardPendingDefeats()` 防止旧场景销毁把奖励写进新会话。结算若抛错自动回滚并恢复有来源敌人的血量，允许重新挑战；仅表现报错则保留已提交战果。
- **视野内外双档刷新与全图首领**：
  - 普通静态刷怪点在死亡结算后：主镜头外扩 48px 视野内等 **60 秒**，视野外等 **20 秒**（均按可操作游戏时间计，暂停不走表；回头进入视野但尚未刷出的怪恢复 60 秒期限）。
  - `battle.json` 标有 `engagement: "map-wide"` 的首领在进图与演出结束后全图无视地形感知队伍，常规主动怪（`inAwareness`）则须同时满足感知距离与无阻挡 `hasLineOfAttack` 才主动建立仇恨；不可移动首领/固定炮台或被定身怪物在最高仇恨目标躲入掩体时保留原仇恨账本并临时转打当前可命中的次仇恨目标（纯召唤技不受目标视线阻挡；硬嘲讽期间保持嘲讽目标、不转打他人，嘲讽者倒地或潜行后恢复正常转火）。`specialRank`（1/2/3）用于小地图星标、目标栏三星显示及佣兵首领战耗蓝策略（不与掉落 `threat` 混用）。敌人一次性技能在动作真正起手播放时才记已用，追近途中保留机会；追赶（`approaching`）途中每 300ms 动态复核一次仇恨超车（硬嘲讽当帧立即回头），当前目标倒地时若仍有其他合法仇恨目标则直接交接而不清空整张仇恨表。

## 3. 队伍跟随、寻路预算、战术 AI 与友方召唤物

- **职责站位与防卡死跟随（`party-follow.ts`、`party-placement.ts`）**：
  - 跟随槽位由 `PartyRoster.followSlotOf(leaderId, id)` 扣除当前操控者后按上阵顺序重排左右（不直接读固定名册槽位，防止切换操控后主角与 0 号槽佣兵重叠）。空旷处走职责位（近战侧前、远程后方、治疗更后），放不下退至身后 24/44px 错位或队长脚边；队长转身朝近身（≤ 64px）后排伙伴走来时伙伴原地等待让路，前排同向推进时不停步。
  - **归队与安全拉回**：距队长超 192px 持续 900ms 或超 320px 持续 600ms 时当前攻击收尾后强制跟队（移速最高 ×1.25；若被定身无法移动则允许原地继续施法救援与还击），回到 112px 内 600ms 恢复协战；跨帧搜索期间若直线重归畅通或目标大幅漂移立即重算，地形彻底隔断（`!sameTerrainRegion`）免跑全图泛洪，连续 4 秒无进展且至少两次恢复失败才传送拉回队长身边（按逻辑帧缓存避开待触发剧情区域）。
- **直线预判、共享流场与公平 A\* 预算（`pathfinding.ts`、`flow-field.ts`）**：
  - 追击与跟随先查直线可达（缓存起终点，终点停在目标身体前且攻击追击要求落点对目标具备 `hasLineOfAttack`），直线畅通不建寻路任务；敌人、伙伴（含侧翼锚点精确落点追加）与友方召唤物的 A\* 终点谓词 `isGoal` 及末航点保护均同时要求进入射程且攻击视线畅通，确保隔着短墙或盘山崖壁的远程单位绕过墙角后再停步出手；
  - 200ms 需求窗口内同一目标 16px 分桶（`GOAL_BUCKET_PX = 16`）且**同碰撞盒尺寸**至少有 **3 个敌人**追击时，共享一张 **8px 网格流场**（`PATH_GRID_SIZE = 8`，`distance = 0` 种子环要求对目标具备 `hasLineOfAttack` 防止跨崖/跨薄墙逆向引流，最多缓存 4 张，目标移出分桶或闲置 800ms 重算）；
  - 8px 八方向 A\* 按发起者公平分配每帧节点预算（佣兵单次最多 48 节点，定身敌人检查技能可达性每批 8 节点、单次上限 128 节点并保留跨帧搜索前沿），防止前排单位耗尽整帧预算饿死后续单位。
- **佣兵战术评分（`party-ai.ts`、`party-tactics.ts`）与召唤物（`friendly-summon-ai.ts`、`summon-lifecycle.ts`）**：
  - 佣兵在 `party-ai.ts` 每 120ms 评估一次：优先打玩家集火目标与正攻击我方的敌人（不主动开野生怪，目标锁 2 秒，离队长超 200px 且出射程放弃）；经 `party-tactics.ts` 按实际可达冲锋/绕后落点、命中敌人数、受伤队友与剩余法力给技能打分，队友危急立即切换救援，远程被近身尝试短撤步风筝。带直接嘲讽的技能仅限坦克职责（`threatGenerationRate >= 1500`）AI 释放：绝不抢另一名坦克队友扛住的首领或目标，有非坦克队友被追时高优先级交嘲讽救场，自身拉稳仇恨或先手开怪时正常参与破甲/减益/群伤战技评分。
  - 地狱之兵与驯兽召唤物按主人身份选择受命动作，跟随并护卫主人（仅在非坦克主人被追击时入场抬升仇恨护主，主坦持怪时驯兽不触发普攻随机挑衅）；同主人召唤按分组顶替，**主人离场或移除时同步清理整棵召唤子树**及会话血蓝记录。

## 4. 三类角色技能成长、调试职业与挑战压测

- **成长分支按固定成员身份决定（`skillForMember`）**：`player` 永远读主角成长表，其他成员永远读 `companion` 成长表，切换操控不改变数值分支：
  - **主角（`StorySkillProgression`）**：初始第一主动技免费 1 级，每升 1 级获 1 技能点；6 个标准职业采用 0/6/12/18/24 点档（普通上限 4 级）与 30 点档（上限 3 级），调试职业「龙枪武士」（`lancer`）采用 0/4/8/12/16/20/24 阶梯（8 点与 24 点档上限 3 级），达上限后均可用技能书突破至 8 级；免费初始化返还点数并重置快捷栏。
  - **招募佣兵（`CompanionSkillProgression`）**：从 0 级手动加点（每级 1 技能点 + 5 可分配能力点），加点消耗与累计投入门槛经 `skill-learning.ts` 与主角共用；初始技能普通上限取招募生成值，被封印技能书解锁的技能取主角普通上限（共享记录存于 `PartyState.sharedUnlockedSkills`，免费初始化与放逐均保留共享解锁资格）。
  - **剧情伙伴**：按 `companions.json` 的 `requiredLevels` 随等级自动成长。
  - **新技能素材门控**：地图内学新技能或换武器后，由 `CombatSkillAssetManager.scheduleRefresh()`（`scenes/combat-skill-assets.ts`）后台补载特效、动作与召唤物贴图，**必须等完整资源清单就绪后该技能才允许手动或自动起手**。
- **调试专属职业与挑战压测模式**：
  - `story-classes.json` 中标有 `debugOnly: true` 的职业（如「龙枪武士」，构建脚本 `npm run spear:build`，回归 `tests/spear-class-integration.test.ts`）在新游戏选职页仅当开启 GM 调试模式时开放，但在挑战模式场内调试面板中始终可选；不污染正式商店、掉落与佣兵池。
  - 标题页连点 5 次进入的**挑战模式**（`app.pressureMode`）创建独立 1 级角色进入竞技场（初始刷至多 7 只普通怪、每 0.9s 补刷，默认同屏上限 40 只，场内调试面板可调 0–100 上限、固定最大血量与换职业重开），**严禁读写任何本机存档槽、自动存档或检查点**。
