---
type: subsystem
title: 物品、掉落保底、保留道具与经济系统
updated: 2026-12-26
sources:
  - public/content/items.json
  - public/content/drops.json
  - src/application/world-campaign-validation.ts
  - public/content/shops.json
  - public/content/crafting.json
  - src/domain/items.ts
  - src/domain/bag.ts
  - src/domain/drops.ts
  - src/domain/ground-loot.ts
  - src/domain/loot-pity.ts
  - src/domain/combat-rewards.ts
  - src/domain/shop.ts
  - src/domain/crafting.ts
  - src/domain/enhancement.ts
  - src/domain/economy.ts
  - src/domain/money.ts
  - src/scenes/world-loot.ts
  - tests/loot-redesign.test.ts
  - tests/reserved-drop-system.test.ts
  - tests/story-equipment.test.ts
  - tests/world-story-loot.test.ts
related:
  - architecture.md
  - combat-and-ai.md
  - progression-and-economy-numbers.md
  - character-and-combat-numbers.md
  - story-and-quests.md
  - ui-and-rendering.md
---

# 物品、掉落保底、保留道具与经济系统

物品定义、掉落池、商店与合成配方统一由 `public/content/` 维护，不接入任何真实货币、付费货币、内购入口或广告。品级抽样权重、温和保底步长、强化成败与跳级概率、混沌加工区间、装备估值回收价及药水/泉水/旅馆具体数值表见 [成长、装备强化与经济数值](progression-and-economy-numbers.md)。

## 1. 背包存储、堆叠合并键与地面掉落

- **无容量上限与增量维护（`src/domain/bag.ts`）**：普通物品与任务物品均不限携带格数，网格随实际持有量扩展；`remove` / `consume` 直接操作目标容器并增量更新分类计数，不复制全部散装实例。
- **堆叠合并键**：同 `id` 物品仅当目录声明 `stackable: true` 且实例**无强化、无镶嵌宝石、无随机词条、未手动上锁且无掉落来源等级（`lootLevel === undefined`）**时合并；绑定技能（如技能解锁书）不阻止合并，但参与合并键——同 `id` 同技能合并，不同技能分格存放。
- **玩家锁定 vs 剧情锁定**：
  - 实例级 `locked` 由玩家在详情面板手动切换，仅阻止出售与丢弃（商店批量清理同时自动排除已穿戴、已锁定、已强化、镶嵌宝石和混沌装备）。
  - 目录级 `equipment.locked = true` 表示剧情人物专属装备（`Bag.slotsFor()` 返回空槽，玩家不可穿戴），详见第 4 节。
- **地面掉落（`src/domain/ground-loot.ts`、`scenes/world-loot.ts`）**：
  - 落地前飞行阶段不参与拾取，落地后在操控者横纵各 12px 内自动拾取（`collectNearby` 按位置、掉落版本与可拾取条件版本短路扫描；满蓝不阻断魔法宝石拾取）；落点通过 `resolveLootLanding` 避开地图出口门洞。
  - 每张地图按生成顺序最多保留最近 **64 件普通掉落**，换图时清空其他地图的非任务掉落；`category: "quest"` 的任务掉落跨图保留（地图 `questItemSpawns` 生成点仅在对应任务 `active` 时按共享逻辑帧刷新并随存档保存绑定）。只读渲染使用 `dropsOnMap` 直接读表，存档或对外返回副本才调 `forMap`。
  - 剧情接管前由 `collectAllOnMap` 经 `Session.atomic` 整图原子回收当前地图掉落（含飞行中魔法宝石）并同步更新 `questItemGenerators`；同批次多颗魔法宝石全额结算蓝量但将恢复特效与 `heal` 音效合并为最多 1 次，跳过逐件拾取飘字并记录 `pickup`（`auto: true`）诊断，无法结算的掉落（如全灭时的魔法宝石）留在原地。

## 2. 装备等级筛选、共享保底与首杀保障

掉落由 `public/content/drops.json` 配置，`src/domain/drops.ts` 与 `loot-pity.ts` 结算：

- **来源等级与筛选窗口**：怪物取战斗实际等级；地图宝箱取 `chestLevel ?? max(1, lootLevel)`；可破坏景物取地图 `lootLevel`（`<= 0` 时回退为主角等级 `heroLevel`）；古剑取地图 `lootLevel`（0 兜底为 1；组队技能 122「被选择的英雄」在拔剑基础结算后额外掷一次 `uniqueBonus/1000` 升级唯一物品）。装备穿戴等级上限为 **105**，候选窗口为 `[max(1, 来源等级 - 15), 来源等级]`，其中最近 5 级的候选权重为其他档的 **3 倍**。固定掉落按敌人配置直发，不受此等级窗限制。
- **池权重与空位**：`drops.json.pools` 里每个分类的权重总和允许小于 10000，差值是命中后的空位。当前普通池的 `upgrade` 为 9900、`crafting` 为 8100、`misc` 为 7600；灌木、木箱、罐子的 `crafting` 分别为 9550、6630、5550。要调空位率就改这些差值，命中率本身不变。
- **紫装候选与可达性**：普通紫装池由 `equipment.epic` 中未被保留道具过滤的条目和 15 级窗口共同决定，某些等级段没有候选时该段紫装通道不触发；付费紫装另走 `reservedDrops` 的精英/Boss 通道。每个配置的紫装条目都至少有一个来源等级能掉落。
- **常规掉落率**：普通怪 12%、精英 50%、Boss 100%（保底稀有品质）；普通宝箱 20%、优良宝箱 75%（保底精良）、Boss 宝箱 100%（保底稀有）、幸运木箱 75%（保底精良且参与紫装判定）。一次击杀仅首位存活队员（`slot === 0`）保留其各装备槽位掷骰中品质最高的一件常规装备，2/3 号位队友直接剥离常规掷骰装备（仅各自结算金币、消耗品与强化/材料/杂项道具），任务掉落全队结算一次。
- **全队共享保底与首杀**：
  - 当怪物等级 `>= 主角等级 - 10` 且对应池存在合格候选时，精英击杀记 **1 点**、Boss 击杀记 **2 点**（普通怪与宝箱不推进怪物黄紫保底；宝箱按箱型独立记保底；放逐佣兵清除其个人保底计数，移入预备队保留）：
    - **黄装保底**：连续 25 点未出必掉黄装或更高；
    - **紫装保底**：连续 40 点未出必掉紫装（出紫装同时清零黄装与紫装进度）。
  - **首杀保障**：每种 Boss 与一次性剧情精英（含 `oneTime` 的 `paidDropEligible` 头目）首次击败必出好装（未命中紫装保底时：优先敌人配置的固定装备（不筛等级）→ 同档黄装 → 稀有装备），首杀记录按敌人 ID 写入存档。

## 3. 原版付费保留道具（`reservedDrops`）与免费化规则

原版 `CHARGEDITEMBASE`（表 98）中的 **213 件付费道具**与 **6 种材料礼盒**登记在 `items.json.reservedItems`；连同 12 本配方书与 3 种封印宝箱（共 234 条）统一由 `drops.json.reservedDrops` 独立通道控制：

- **普通渠道隔离**：普通怪物掉落（`parseDrops`）和商店新货架（`Storefront`）自动剔除保留道具。
- **精英/Boss 独立保留掉落通道**：仅精英、Boss 及 18 个显式标记 `paidDropEligible` 的 `threat: "normal"` 小首领（如哥布林队长、狡猾的魔箱怪、狼人杀人魔扎克；守护泉水牛头怪与深渊恶灵本身即为 `threat: "elite"`）每次击杀全队结算一次，基础触发率为**精英 45/10000、Boss 55/10000**，解锁型道具连续 **25 次未出必出**。直接装备、封印装备盒与含装备奖励的 50 种职业/冒险家礼盒（`pack`）均按**怪物等级**筛穿戴等级（掉落的封印盒保存来源等级，开盒时按该等级窗抽装备），其余道具（含 6 种纯材料礼盒）按主角等级筛选；一次性道具在拾取或发放时记入存档 `reservedDrops.claimed`（超过建议等级后权重衰减但不归零）。
- **五类明确放行例外**：
  1. **三条原版常驻药水配方**（再生药水（特大）、元气恢复药水、卓越灵药）：标有 `allowReservedResult`，在融合器正常显示并可用材料合成；
  2. **融合器配方书**：允许作为任务完成奖励发放（11 个融合器任务），学会后在融合器解锁对应保留装备合成；
  3. **被封印技能书**：虽在 `reservedDrops` 中，但不限获取次数，精英/Boss 额外掉落、普通/高级怪杂项池、黑点奸商与神灯商人随机货架均可产出；开封后随机永久解锁本职业一门未解锁技能，供所有现在及未来的同职业佣兵从 0 级加点学习；
  4. **六种材料礼盒**：可重复获取（普通版权重 100 供精英/Boss 抽取，丰厚版权重 25 仅供 Boss 抽取；混沌 40/60 级、装备合成 60/80 级、深渊混沌 70/90 级开放，地图可重复刷新 Boss 如永恒之森 1 蜘蛛女王在主角满 90 级后可刷齐全部 6 种）；
  5. **同人任务礼包**：`quest-489` 完成时奖励 1 个冒险家礼盒（`adventurer-set`），校验器按奖励项的 `allowReserved: true` 放行；礼包仍保留在 `reservedItems` / `reservedDrops`，精英与 Boss 掉落通道不变。
- **原版 6 项付费服务全部免费化**：能力点与技能点免费重置（保留二次确认）；混沌/深渊混沌合成改为收齐材料直接合成；额外地下城改为正常通关不卖跳过；佣兵名册槽位默认全开；全队阵亡只能回最近检查点或读档（复活卷轴仅限仍有存活队员时救队友）。内容目录严禁出现 `InApp` / `in-app` 字段。

## 4. 剧情人物专属装备（`storyEquipment`）与离队退役表

- `items.json.storyEquipment` 必须**精确等于**全部 `equipment.locked = true` 的装备（共 26 件，`npm run validate:content` 强制核对）。
- 普通掉落、商店、合成、任务奖励、初始物品与商人货架统一经 `blockedNormalAcquisitionIds()` 拦截（同时包含保留道具与剧情专属装备）。剧情中仅通过 `equip`（直接创建并穿戴）与 `unequip-destroy`（卸下并销毁）操作；`item-give` 与 `item-drop` 在内容校验期即拒绝，`bag.add` 与玩家拾取在运行时同样抛错拦截；正式存档散装背包格若出现剧情专属装备，读档校验直接判无效。
- **伙伴离队防刷装备（退役装备表）**：剧情伙伴离队时，剧情专属装备直接销毁；身上**全部非锁定的普通装备（含系统初始可售装备与玩家更换的装备）**退回背包，并按物品实例登记到背包存档的**退役装备表**（`retiredEquipment`）。伙伴再次入队时优先从背包穿回原实例，仅当已被出售或条件不符时才补发初始装备，防止反复离队/入队无限复制可售装备。

## 5. 世界设施、融合强化与货币口径

- **宝箱与恢复泉水**：宝箱开启状态以 `地图:实体ID` 持久写入存档，跨图与读档永不重置（仅箱中衍生怪属于当次访问）；泉水与随机货架按正式地图访问重置。泉水回血回蓝与正面 Buff 作用于全体存活上阵队员（技能点仅给主角），而药水病、药效减半、技能封印与疯癫负面效果只施加给喝泉水的当前操控者。
- **神灯商人（`lamp-merchant.ts`）**：背包使用神灯先在操控者 64px 内找可达空位并加载图集，成功后原子扣除 1 枚神灯并生成当次访问的商人实体（共用商店库存，同图读档保留，离图清理；无落点或加载失败不扣道具）。
- **融合开孔与强化（`crafting.ts`、`enhancement.ts`）**：融合器「宝石孔」模式每次给散装装备 `+1` 孔，上限取 `crafting.json.socketLimits`（白 4 / 绿 3 / 蓝 2 / 黄 1 / 紫 1），满孔拒绝不扣材料；强化概率文案由 `ui/enhancement-odds-lines.ts` 统一转为直观人话（「当前 +N：X% 到 +N+1…」及混沌三行表）。
- **货币与体验版倍率（`economy.ts`、`money.ts`）**：内部存储一律以**铜币**整数为单位，界面展示统一经 `moneyText` / `splitMoney` 换算金银铜，禁止把裸数值直接拼上“金币”；体验版对怪物掉落、宝箱金币与任务金币奖励统一按 **10 倍**（`economy.ts` 唯一入口）发放，剧情 `money-give`、商店出售与 GM 发放不乘该倍率。
