---
type: subsystem
title: 角色面板、战斗伤害公式与状态仇恨数值
updated: 2026-12-02
sources:
  - public/content/character-stats.json
  - public/content/battle.json
  - public/content/story-classes.json
  - src/domain/item-stats.ts
  - src/domain/character-stats.ts
  - src/domain/combat-actor-stats.ts
  - src/domain/combat-operation.ts
  - src/domain/physical-hit.ts
  - src/domain/action-damage.ts
  - src/domain/action-state.ts
  - src/domain/dual-wield.ts
  - src/domain/combat-tempo.ts
  - src/domain/combat-cooldowns.ts
  - src/domain/combat-resources.ts
  - src/domain/combat-periodic.ts
  - src/domain/state-application.ts
  - src/domain/attack-proc.ts
  - src/domain/molten-armor.ts
  - src/domain/summon-stats.ts
  - src/domain/combat-threat.ts
  - src/domain/combat-hit-settlement.ts
  - tests/character-stats.test.ts
  - tests/physical-hit.test.ts
  - tests/physical-hit-zealot.test.ts
  - tests/combat-tempo.test.ts
  - tests/world-threat.test.ts
related:
  - combat-and-ai.md
  - progression-and-economy-numbers.md
  - items-and-economy.md
  - architecture.md
---

# 角色面板、战斗伤害公式与状态仇恨数值

本页汇总单场战斗内的全部计算公式、概率阈值、上下限与取整顺序。战斗流程编排、寻路流场与死亡单时序见 [战斗内核、敌人生命周期与队伍 AI](combat-and-ai.md)；怪物缩放、佣兵掷骰、装备强化混沌与商店恢复数值见 [成长、装备强化与经济数值](progression-and-economy-numbers.md)。

---

## 1. 全局数值度量与随机判定约定

为忠实还原原版整数结算手感并保证无头测试确定性，战斗与面板计算统一遵循以下基础尺度：

- **战斗逻辑帧**：固定 **60ms / 帧**（`LOGIC_FRAME_MS = 60`，约 16.67 逻辑帧/秒）。动作起手帧、收招帧、技能冷却、异常持续与资源脉冲均以整数逻辑帧推进。
- **千分比（‰）**：除装备强化百分比与部分面板词条外，战斗内的命中、闪避、格挡、暴击、抗性、攻速、移速与伤害加成统一以 **`1000` 代表 `100%`**（如 `30` 代表 `3%`，`750` 代表 `75%`）。
- **整数向零截断**：公式中的整数除法默认采用向零取整（`trunc(a / b)`，即正数去小数、负数向 0 靠拢）；仅少数明确标注的背包/副手/药水折算使用向下取整 `floor`。
- **多套随机掷骰区间对照**（不同子系统沿用原版各自的骰面边界，调平概率时需注意微差）：

| 判定场景 | 整数掷点范围 | 成功条件 | 等效概率换算（阈值 $T$） | 权威实现 |
|---|---|---|---|---|
| 物理/魔法命中轴（未命中→盾挡→武挡→暴击） | `0 .. 999`（共 1000 面） | `roll < 分段上界` | 区间宽度 `/ 1000` | `src/domain/physical-hit.ts` |
| 动作状态几率 | `1 .. 999`（`T = 1000` 特判必中） | `T === 1000` 或 `roll < T` | `T = 1000` 为 `100%`，其余 `(T - 1) / 999` | `src/domain/action-state.ts` |
| 异常状态抗性、双持、攻击触发、熔岩反击、组队触发、魔法药丸掉落 | `1 .. 999`（共 999 面） | `roll < T` | `max(0, T - 1) / 999`（`T = 1` 时为 `0%`） | `src/domain/state-application.ts` 等 |
| 强化卷轴（混沌成败与二段跳 `+2`） | `1 .. 998`（共 998 面） | `roll < trunc(T)` | `clamp(trunc(T) - 1, 0, 998) / 998` | `src/domain/enhancement.ts` |
| 远古传世武器拔剑 | 属性硬门槛（无随机浮窗） | `mapLevel > 0` 且 `属性 >= 2 × mapLevel` | 达标 `100%`，未达标 `0%` | `src/domain/legendary-weapon.ts` |

---

## 2. 角色五维、职业初始属性与面板派生公式

### 2.1 等级上限、升级点数与 7 职业初始五维

主角与伙伴等级上限均为 **`105` 级**（`character-stats.json.maxLevel`）。主角（以及手动培养的招募佣兵）每升 1 级固定获得 **`5` 点可自由分配能力点**与 **`1` 点技能点**（1 级时自由能力点为 0，满 105 级累计 `520` 点自由能力点 + `104` 点升级技能点）。

五维属性固定顺序为 `PRIMARY_STATS = ['strength', 'dexterity', 'vitality', 'intelligence', 'mentality']`（力量、敏捷、体力、智力、精力）：

| 职业 ID | 中文名 | 力量 STR | 敏捷 DEX | 体力 VIT | 智力 INT | 精力 MEN | 初始合计 | 备注 |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `dark-knight` | 黑暗骑士 | 13 | 9 | 12 | 9 | 5 | 48 | 物魔兼修重甲前排 |
| `assassin` | 忍者 | 9 | 15 | 11 | 7 | 5 | 47 | 高敏高闪，支持双持 |
| `warlock` | 黑魔导 | 5 | 7 | 9 | 15 | 11 | 47 | 高智远程法系与召唤 |
| `priest` | 祭司 | 11 | 7 | 9 | 9 | 15 | 51 | 高精治疗、增益与钝器 |
| `ranger` | 暗影猎手 | 7 | 15 | 10 | 5 | 11 | 48 | 高敏弓弩远程与驯兽 |
| `warrior` | 狂战士 | 13 | 11 | 12 | 5 | 6 | 47 | 重武近战，支持双持与狂暴 |
| `lancer` | 龙枪武士 | 12 | 13 | 11 | 5 | 6 | 47 | `debugOnly: true` 调试职业 |

### 2.2 武器类型对五维攻击转化的折算系数

角色面板物攻和魔攻并非固定按 1:1 吃五维，而是随**主手当前装备的武器类型**（未装主手记为 `unarmed`）按千分比折算（`src/domain/character-stats.ts`）：

| 主手武器类型（`kind`） | 力量→物攻系数 | 敏捷→物攻系数 | 智力→魔攻系数 | 精力→魔攻系数 | 设计体感说明 |
|---|---:|---:|---:|---:|---|
| 空手（`unarmed`） | `500‰`（0.5×） | `1/2`（0.5×） | **`0‰`（0×）** | **`0‰`（0×）** | 空手完全不享受智/精魔攻转化 |
| 双手剑/重武（`two-handed`） | **`700‰`（0.7×）** | `1/2`（0.5×） | `1000‰`（1.0×） | `1000‰`（1.0×） | 力量转化率全武器最高 |
| 长枪（`spear`） | **`650‰`（0.65×）** | `1/2`（0.5×） | `1000‰`（1.0×） | `1000‰`（1.0×） | 介于双手重武与单手武技武器之间 |
| 长剑 / 斧 / 钝器（`longsword`/`axe`/`mace`） | **`600‰`（0.6×）** | `1/2`（0.5×） | `1000‰`（1.0×） | `1000‰`（1.0×） | 标准单手战技武器；剑与钝器魔攻转化满额 |
| 匕首 / 弓 / 弩（`dagger`/`bow`/`crossbow`） | `500‰`（0.5×） | `1/2`（0.5×） | `1000‰`（1.0×） | `1000‰`（1.0×） | 力量与敏捷对基础物攻均为 0.5 倍 |
| 法杖（`staff`） | `500‰`（0.5×） | `1/2`（0.5×） | **`600‰`（0.6×）** | **`600‰`（0.6×）** | 武器自身带高魔攻百分比，压低五维直加 |
| 宝珠（`orb`） | `500‰`（0.5×） | `1/2`（0.5×） | **`700‰`（0.7×）** | **`600‰`（0.6×）** | 智力转化略高于法杖 |

### 2.3 角色面板全套派生公式（`calculateCharacter` & `effectiveCharacterPanel`）

设角色当前等级为 $\text{Lv}$，五维总值（职业初始 + 自由加点 + 全身装备词条与宝石固定值）为 $\text{STR}, \text{DEX}, \text{VIT}, \text{INT}, \text{MEN}$。注意**只有主手槽（`main-hand`）计入装备基础物攻与魔攻**（副手武器的基础攻击力不加进主面板物攻，仅在触发双持挥砍时单独换算），而全身所有槽位（含副手盾）的防御力均累加进装备总防：

| 面板属性 | 精确整数公式 | 默认值 / 上下界 | 体感与查证要点 |
|---|---|---|---|
| **最大生命** `maxHealth` | $640 + 72 \times \text{Lv} + 80 \times \text{VIT}$ | 再叠主动增益；下界 `0` | 1 点体力固定 `= 80 HP`，升 1 级固定 `+72 HP` |
| **最大法力** `maxMana` | $200 + \text{bonus}(\text{maxMana})$ | 五维不直接加蓝上限 | 仅靠装备词条、宝石与主动增益扩容 |
| **物理攻击** `physicalAttack` | $\text{trunc}\!\left(\big(\text{主手攻} + \text{trunc}(\text{STR}\cdot r_{\text{str}}/1000) + \text{trunc}(\text{DEX}/2)\big) \times (1000 + \text{物攻率})/1000\right)$ | 最小 `0` | 先分别截断力、敏贡献再乘物攻千分率 |
| **魔法攻击** `magicAttack` | $\text{trunc}\!\left(\big(\text{主手魔攻} + \text{trunc}(\text{INT}\cdot r_{\text{int}}/1000) + \text{trunc}(\text{MEN}\cdot r_{\text{men}}/1000)\big) \times (1000 + \text{魔攻率})/1000\right)$ | 最小 `0` | 主手魔攻 $= \text{trunc}(\text{主手攻} \times \text{magicPercent} / 100)$ |
| **原始防御** `baseDefense` | $\text{全身装备防} + \text{VIT}$ | 1 点体力 `= 1` 点原始防 | 保留未乘防御率原值，供战斗叠加被动/Buff 后统一重算 |
| **有效防御** `defense` | $\text{trunc}\!\left(\max(0, \text{baseDefense}) \times (1000 + \max(0, \text{defenseRate})) / 1000\right)$ | 最小 `0` | 面板展示值与减伤换算输入 |
| **物理减伤率** `physicalResistance` | $R_{\text{raw}} = \text{trunc}\!\left(\dfrac{1000 \times \text{defense}}{\text{defense} + 20 \times (\text{Lv} + 3)}\right) + \text{物抗加值}$；若有狂暴率 $Z$：$R_{\text{raw}} - \text{trunc}(\max(0, R_{\text{raw}}) \cdot Z / 1000)$ | 允许负值（增伤） | 同等防御随等级升高减伤率自然稀释；有效防御等于 $20(\text{Lv}+3)$ 时恰为 `500‰`（50% 物理减伤） |
| **魔法抗性** `magicResistance` | $\min(750,\ \text{baseMagicResistance} + \text{被动/Buff 修正})$ | **上界 `750‰`（75%），无下界** | 负魔抗不钳零，吃魔法时按比例承受超过 100% 的伤害 |
| **命中基数** `hitBase` | $4 \times (\text{DEX} + \text{MEN})$ | 敏捷与精力等权 | 同时用于面板预览与实战对抗敌方闪避基数 |
| **面板命中率** `hitRate` | $\text{trunc}\!\left(\dfrac{1000 \times \text{hitBase} + 20000}{\text{hitBase} + \text{Lv} + 35}\right) + \max(0, \text{hitBonus}) + 100$ | 千分比展示值 | 仅用于状态页对同级标准靶展示；实战命中按目标 `evasionBase` 重算 |
| **闪避基数 / 加成** | `evasionBase = DEX`；`evasionBonus = clamp(词条与被动闪避加成, 0, 750)` | 加成上限 `750‰` | 敏捷通过基数压低敌方基础命中率，词条直接叠闪避率 |
| **面板闪避率** `evasionRate` | $\min\!\left(750,\ 1000 + \text{evasionBonus} - \text{trunc}\!\left(\dfrac{5000 \times \text{Lv} + 1000000}{5 \times \text{Lv} + \text{evasionBase} + 1200}\right)\right)$ | **上界 `750‰`（75%）** | 1 级 0 加成约 17%–18%，随等级缓慢衰减，需靠敏捷与闪避词条维持 |
| **暴击率 / 暴伤** | `criticalRate = max(0, 30 + 加成)`；`criticalDamage = max(0, 1000 + 加成)` | 基础暴击 `3%`，基础暴伤 `+100%` | `criticalDamage = 1000` 表示暴击总伤害为普通命中的 **`200%`**（$(1000+1000)/1000$） |
| **暴抗 / 暴伤抵抗** | `criticalResistance = max(0, 加成)`；`criticalDamageResistance = max(0, 加成)` | 默认 `0‰` | 暴抗直接扣减敌方暴击率，暴伤抵抗在暴击乘区独立折减 |
| **武器格挡 / 盾牌格挡** | `weaponBlock = max(0, 30 + 加成)`；`shieldBlock = 副手装盾 ? max(0, 盾值 + 加成) : 0` | 基础武挡 `3%`；无真盾则盾挡恒为 `0` | **副手未实际装备 `kind === "shield"` 时，任何词条/被动/Buff 都造不出虚拟盾挡** |

### 2.4 常驻修正运算顺序与红线（`combat-operation.ts`、`party-combat.ts`）

- **运算类型**：`keep`（不变）、`set`（覆写）、`add` / `subtract`（加减固定值）、`multiply` / `divide`（整数乘除向零截断）、`multiply-thousandth`（`trunc(v * r / 1000)`）、`increase-thousandth`（`trunc(v * (1000 + r) / 1000)`）、`decrease-thousandth`（`trunc(v * (1000 - r) / 1000)`）。
- **叠加顺序**：`memberCombatModifiers` 固定**先按顺序执行职业被动技能，再追加佣兵团组队光环**；战斗侧 `CombatActorStats` 每次从原始 `baseDefense` / `baseMagicResistance` 起算叠加常驻被动与实时 Buff，避免状态页已叠过一次被动的值在战斗中被重复计算。
- **容量硬红线**：`maxHealth` 与 `maxMana` 只允许由面板（等级/体力/装备）和主动 Buff 改变；**被动技能的 `attribute` 修正严禁改动生命与法力上限**。

---

## 3. 物理/魔法命中分段判定、伤害乘区与双持

### 3.1 单次 `0..999` 掷骰分段判定轴（`rollPhysicalHit` & `rollMagicHit`）

每次物理或魔法接触只掷**一次** `roll ∈ [0, 999]` 整数，在 `[0, 1000)` 数轴上从左往右依次切分判定区间（左闭右开）：

```text
0              T1(未命中)      T2(+盾挡)      T3(+武挡,仅物理)   T4(+暴击)          1000
|---- miss ----|-- shield --|-- weapon --|--- critical ---|------ hit ------|
```

1. **对抗基础命中率与未命中上界 $T_1$**：
   $$H = \text{trunc}\!\left(\frac{1000 \times \text{攻方 hitBase} + 20000}{\text{攻方 hitBase} + \text{守方 evasionBase} + 25}\right) + \max(0, \text{攻方 hitBonus}) + 100$$
   $$T_1 = \text{missChance} = \max\!\big(0,\ 1000 - H + \min(750, \text{守方 evasionBonus}) - \text{技能命中修正}\big)$$
   若 `roll < T1`，直接返回 `{ kind: 'miss', damage: 0 }`（魔法无技能命中修正项）。
2. **等级优势（物理 vs 魔法公式不同）**：设等级差 $\Delta = \text{攻方 Lv} - \text{守方 Lv}$：
   - **物理等级优势**：$A_{\text{phys}} = \text{sign}(\Delta) \times \text{trunc}\!\left(\dfrac{|\Delta| \times 1000}{100 + |\Delta|}\right)$（如高 10 级得 `+90‰`，低 10 级得 `-90‰`；压制目标盾挡/武挡并提高自身暴击率）。
   - **魔法等级优势**：$A_{\text{mag}} = 10 \times \text{trunc}\!\left(\dfrac{|\Delta|}{100 + |\Delta|}\right)$（因整除截断，常规等级差 `|Δ| < 100` 时 $A_{\text{mag}} = 0$，且无正负号区分）。
3. **格挡与暴击分段累加**（仅当对应净值 `> 0` 时占宽）：
   - **盾牌格挡段**：宽度 $W_{\text{shield}} = \text{守方 shieldBlock} > 0 \ ?\ \max(0, \text{shieldBlock} - A) : 0$；
   - **武器格挡段（仅物理）**：宽度 $W_{\text{weapon}} = \text{守方 weaponBlock} > 0 \ ?\ \max(0, \text{weaponBlock} - A_{\text{phys}}) : 0$（**魔法攻击完全跳过武器格挡**）；
   - **暴击段**：宽度 $W_{\text{crit}} = \max(0,\ \text{攻方 criticalRate} + A - \text{守方 criticalResistance})$；
   - 落在以上区间之外即为普通命中 `hit`。注意当未命中 + 格挡已挤占高区间时，暴击与普通命中的有效空间会被自然压缩（圆桌挤出效应）。

### 3.2 普攻/技能基础值与伤害结算先后乘区

1. **动作基础值（`src/domain/action-damage.ts`）**：
   - 技能/普攻单元的五维权重以 **`0.1` 为 1 单位**（如权重 `12` 代表 `1.2×`），五维贡献一次性合计后向零截断：
     $$W = \text{trunc}\!\left(\frac{\sum_{s} \text{weight}_s \times \text{attr}_s}{10}\right)$$
   - 取来源当前值 $S$（`physicalAttack` / `magicAttack` / `none` 等），加上 $W$ 与本等级 `fixedAddition`（`effect === 'heal'` 治疗单元强制忽略 `fixedAddition`），最后执行本等级 `operation` 得到基础伤害 `baseDamage`。
2. **物理伤害 5 步顺序截断**：
   - **① 攻击侧增伤**：设潜行加成为 $r_{\text{stealth}}$（未潜行时为 `0`），背刺穿透等附加倍率为 $r_{\text{extra}}$：
     $$D_1 = \text{trunc}\!\left(\frac{\text{baseDamage} \times (1000 + \text{physicalDamageRate} + r_{\text{stealth}} + r_{\text{extra}} + \text{zealotRate})}{1000}\right)$$
     若是潜行状态下的物理技能（传入 `skillPhysicalAttack`），额外追加一段 $\text{trunc}(\text{未乘倍率当前物攻} \times (1000 + r_{\text{stealth}}) / 1000)$。
   - **② 武器格挡折减**（仅 `kind === 'weapon-block'`）：$D_2 = \text{trunc}(D_1 \times 700 / 1000)$（固定只受 **70%** 伤害）。
   - **③ 物理减伤率折减**：$D_3 = \text{trunc}(D_2 \times (1000 - \text{守方 physicalResistance}) / 1000)$。
   - **④ 盾牌格挡二次减伤**（仅 `kind === 'shield-block'`）：先扣整数固定减免 $\text{trunc}(\text{shieldBlock} / (\text{shieldBlock} + 20\cdot\text{Lv} + 60))$，再把盾挡值放大两倍算等效盾防 $F_{\text{shield}} = \text{trunc}(2 \cdot \text{shieldBlock} \cdot (1000 + \text{守方 defenseRate}) / 1000)$，算出盾减伤率 $R_{\text{shield}} = \text{physicalResistanceFor}(F_{\text{shield}}, \text{Lv})$，取乘积 $P = D \times (1000 - R_{\text{shield}})$：当 $P \ge -999$ 时取 $\text{trunc}(P / 1000)$，压得更低时保底返回 `1`。
   - **⑤ 暴击与暴伤抵抗**（仅 `kind === 'critical'` 且当前伤害 `> 0`）：分两次千分比截断：
     $$D_{\text{crit}} = \text{trunc}\!\left(\frac{\text{trunc}\big(D \times \max(0, 1000 + \text{攻方 criticalDamage}) / 1000\big) \times \max(0, 1000 - \text{守方 criticalDamageResistance})}{1000}\right)$$
   - 最终返回 $\max(0, D)$。
3. **魔法伤害乘区**：同物理结构，但第 ① 步取 `1000 + magicDamageRate + extraDamageRate`（不受狂暴 `zealotRate` 与潜行加成），无第 ② 步武器格挡，第 ③ 步乘 `1000 - magicResistance`（目标魔抗上限 `750‰`），仍正常结算第 ④ 步盾牌格挡与第 ⑤ 步暴击。

### 3.3 双持普攻触发率与副手物攻公式（`src/domain/dual-wield.ts`）

仅 `items.json.dualWieldClasses` 名单内的双持职业（如忍者 `assassin`、狂战士 `warrior`）在副手装备武器时，每次普攻前掷 `1..999` 判定是否改用副手挥砍：

- **副手基础触发率**：匕首 `140‰`（14%）、长剑 `100‰`（10%）、斧 `90‰`（9%）、钝器 `90‰`（9%）；若身体穿戴**皮甲（`leather`）额外 `+50‰`**（装备/被动词条可继续叠加）。
- **副手普攻面板换算**：剥离主手武器攻击贡献后将剩余裸攻折半，再加上副手武器自身攻击力：
  $$\text{副手物攻} = \left\lfloor\frac{\text{当前面板物攻} - \text{主手武器攻}}{2}\right\rfloor + \text{副手武器攻}$$

---

## 4. 战斗节奏、资源脉冲、状态召唤与仇恨账本

### 4.1 攻速、移速、冷却与法力消耗

- **攻击速度（`src/domain/combat-tempo.ts`）**：`attackSpeedRate` 基准为 `1000‰`。攻速**不改出手命中帧 `strikeFrame` 也不改单帧 60ms 时长，只缩放普攻收招总帧长**（`timing: 'fixed-animation'` 的固定动画技能/普攻不受攻速影响）：
  $$\text{普攻总帧数} = \max\!\left(\text{strikeFrame} + 1,\ \text{baseFrames} + \text{trunc}\!\left(\frac{\text{baseFrames} \times (1000 - \max(0, \text{attackSpeedRate}))}{1000}\right)\right)$$
  例：基础 12 帧、第 5 帧出手的普攻，攻速提升至 `1300‰`（+30%）时总帧长缩至 `12 - 3 = 9` 帧，但最高无论如何不会低于 `5 + 1 = 6` 帧。
- **移动速度**：$\text{最终移速} = \max\!\big(0,\ \text{trunc}(\text{基础移速} \times \text{GM倍率} \times \text{moveSpeedRate} / (1000 \times (\text{涉水且非飞行} ? 2 : 1)))\big)$（普通角色踩水移速直接减半）。
- **技能冷却（`src/domain/combat-cooldowns.ts`）**：$\text{冷却帧数} = \text{trunc}(\text{baseFrames} \times \max(0, \text{ratePerThousand}) / 1000)$，换算毫秒乘 `60ms`。
- **法力消耗（`src/domain/combat-resources.ts`）**：
  $$\text{实际耗蓝} = \text{trunc}\!\left(\frac{\text{基础耗蓝} \times (\text{manaCostRate} - \text{manaCostReductionRate})}{1000}\right)$$
  队员默认 `manaCostRate = 1000`，**怪物默认 `manaCostRate = 0`（怪物放技能不扣蓝）**；当减耗率大于消耗率时保留原版负耗蓝行为。

### 4.2 共享资源恢复脉冲与周期持续效果

- **每 `1860ms` 资源恢复脉冲（`RESOURCE_RECOVERY_INTERVAL_MS = 31 × 60ms`）**：
  - 全场活跃游戏时间共用同一个 `31` 逻辑帧脉冲相位（切图与换操控角色保留相位，菜单暂停不走表）；
  - **队员基础每脉冲恢复**：生命 $\text{trunc}((960 + 36 \times \text{Lv}) / 10)$ 点（如 1 级每次回 `99` HP，50 级回 `276` HP，105 级回 `474` HP），法力固定基础 **`8` 点 / 脉冲**，再叠加装备词条、被动与再生药水每脉冲加值；
  - **怪物基础每脉冲恢复**：生命 `0` 点（若激活怪物专属危急恢复增益 `monster-emergency-recovery` 则回 `3 × Lv` 点），法力 `8` 点。
- **Buff 周期伤害/治疗（`src/domain/combat-periodic.ts`）**：
  - 叠层 `stackCount` 先乘在 `CombatOperation` 的操作数上再做一次取整；
  - **魔法诅咒（`magic-curse`）**：基础量 $B = \text{魔攻} + \text{INT} + \text{trunc}(\text{MEN} \times 120 / 100)$，单跳量 $A = \text{trunc}(B \times \text{ratePerThousand} \times \text{叠层} / 1000)$；若施法者拥有正值「血之盛宴」（`lifeFeastRate > 0`），先将 $A$ 乘 $(1000 + \text{lifeFeastRate}) / 1000$ 截断，并由「只回施法者」升级为「全队三个活动槽各回整份 $A$」；
  - **周期治疗**：先按受疗者 `targetHealingRate / 1000` 折算基础属性，祭司「圣光命令」（`light-command`）在此基础上额外加 $\text{trunc}(\text{施法者 MEN} / 10)$。

### 4.3 攻击附加触发链、熔岩反伤、异常帧龄与召唤物派生

- **6 阶普攻附加触发链（`src/domain/attack-proc.ts`）**：单次同步预算上限 `4096` 步，基于角色 `normalDamage` 按序判定（`1..999 < chance`）：
  1. **风之打击** `windStrikeChance`：`70%`（`700‰`）伤害 + `attack-stun` 眩晕；
  2. **火焰溅射** `fireSplashChance`：`50%`（`500‰`）范围溅射，**下一步索引直接跳至 `命中目标数 + 1`**（0 目标时重试火焰阶段，命中多个目标时按原版跳步跳过中间阶段）；
  3. **寒冰打击** `frostStrikeChance`：`70%` 伤害 + `attack-slow` 减速；
  4. **神圣打击** `divineStrikeChance`：`70%` 伤害 + `divine-defense-break` 破防；
  5. **暗黑打击** `darknessStrikeChance`：**`300%`（`3000‰`）** 伤害 + `darkness-strike-impact`；
  6. **剧毒打击** `poisonStrikeChance`：无直伤，施加 `poisoned` 中毒。
- **熔岩护甲反伤（`src/domain/molten-armor.ts`）**：角色以有效防御为基数（怪物以物攻为基数）算反伤 $R = \text{trunc}(\text{基数} \times \text{rate} / 1000)$；掷 `1..999 < chance` 成功时，对受击点 `4` 格内除原攻击者外的敌人造成 $\text{trunc}(R / 2)$ 半额溅射。
- **异常状态抗性与帧龄换算（`src/domain/state-application.ts`）**：
  - 判定顺序：动作几率 `passesChanceThreshold` → 目标全免疫 / 指定状态免疫 / 装备状态免疫（`> 0` 即免疫）→ 敌对来源抗性掷点（`1..999 < resistanceThreshold` 则抵抗）；
  - 持续帧数：原版配置值 `raw` 按 $\text{age}(x) = \text{trunc}(x \times 15 / 10)$ 换算逻辑帧，首领等带缩短规则（`durationScale = 0.5`）的目标先做整数右移折半 `raw >> 1` 再套 `age`，最后乘 `frameDurationScale` 截断。
- **召唤物属性与寿命派生（`src/domain/summon-stats.ts`）**：
  - 召唤物自身五维为 0，释放私有技能时**直接借用主人当前五维**；
  - 派生攻击 $= \text{trunc}((\text{perLevel} \times \text{主人 Lv} + \text{flat}) \times \text{attackRate} / 1000)$（注意 `attackRate` 直接作乘数，不加 1000）；
  - 派生生命 $= \text{trunc}((\text{perLevel} \times \text{主人 Lv} + \text{flat}) \times (1000 + \text{healthRate}) / 1000)$；
  - 寿命两套截断（不可混用）：驯兽类先算 $\text{trunc}((\text{主人属性} \cdot \text{perPoint} + \text{base}) / 1000)$ 再乘 `15/10` 二次截断；自然之精灵直接在基础帧上算 $\text{trunc}(\text{baseFrames} \times (1000 + \text{ownerRate}) / 1000)$ 一次截断，最终持续毫秒为 `(frames + 1) × 60ms`。

### 4.4 敌方仇恨账本与职业姿态倍率（`src/domain/combat-threat.ts`、`src/domain/combat-threat-system.ts`）

全场共用容量 `256` 条的 32 位有符号整数账本（`ThreatLedger`），以矩形边缘距离 **`6` 单位（`48px`）**区分近战与远程，新增入口按来源减仇恨率 `sourceReductionRate` 扣减 $\text{amount} - \text{trunc}(\text{amount} \cdot \text{redRate} / 1000)$：

1. **队伍成员基础仇恨生成倍率 `threatGenerationRate`**（怪物固定 `1000‰`；有效值 `>= 1500‰` 识别为前排坦克职责 `isTankRole`）：
   - **职业基线**：黑暗骑士 `1600‰`（1.6×）、狂战士 / 龙枪武士 `1300‰`（1.3×）、祭司 `1000‰`（1.0×）、忍者 `800‰`（0.8×）、暗影猎手 / 黑魔导 `700‰`（0.7×）；
   - **姿态叠加**：副手真盾 **`+500‰`**、穿戴板甲 **`+200‰`**、激活自身坦克防御姿态（魔力防御 / 愤怒之盾 / 燃烧的铠甲，或由本人施放的黑暗的守护者光环 / 圣徒之牺牲替伤，被保护的队友不加仇恨）**`+400‰`**（例如持盾板甲黑骑常驻 `2300‰`、开守护期 `2700‰`，对比 `700‰` 远程脆皮具备超 3:1 自然稳仇恨优势）。

2. **仇恨累计、抬分强制嘲讽与折旧公式**：

| 仇恨事件 / 机制 | 计算公式（设仇恨生成倍率为 $G$） | 关键阈值与索敌规则 |
|---|---|---|
| **初始发现存在仇恨** | 基数 $B = \text{怪物 Lv} \times 4 + 20$；队员取 $\max(1,\ \text{trunc}(B \times G / 1000))$ | 前排坦克进视野瞬间高于后排脆皮；召唤物仅在非坦克主人正被该怪追击时抬升至主人仇恨的 **`115% + B`** 拦截护主，绝不抢主坦目标 |
| **造成伤害**（含过量伤害） | 近战（`距离 <= 6`）取伤害 `100%`，远程（`> 6`）取 `80%`：$\text{trunc}(\text{trunc}(\text{dmg} \times P / 100) \times G / 1000)$ | `damage < 1` 不加仇恨 |
| **动作实际治疗**（仅对正锁定被治疗者的敌人） | 近身权重 `25`（25%），远程权重 `18`（18%）：$\text{trunc}(\text{实际回血} \times W \times G / 100000)$ | 满血溢出治疗为 `0` |
| **敌对动作直接状态命中** | $\text{trunc}(\text{施法者 Lv} \times 12 \times G / 1000)$ | Buff 附带状态与嘲讽不走此项 |
| **OT 切换与追赶动态转火** | 常规候选需达到 $\text{trunc}(\text{当前目标分数} \times 110 / 100)$（**110%**） | 怪物在追赶（`approaching`）途中每 **`300ms`** 动态复核一次仇恨超车；若被挂上硬嘲讽则**下一帧（`60ms`）立即回头** |
| **抬分强制型嘲讽（Taunt）** | 无视旧嘲讽门控，缓冲 $\Delta = \text{reduceThreat}(\text{trunc}(\max(B, 2 \times \text{普攻物魔和}) \times G / 1000))$，将施法者抬至 $\max(\text{原分}+\Delta,\ \text{最高竞争者}\times 120\% + \Delta)$ 并压低竞争者至 `80%` | 挂上 `taunted` 且嘲讽者存活未隐身期间（`lastActiveFrame` 为普通 **`60`** = `61` 帧 `3.66s`，首领缩短档 **`35`** = `36` 帧 `2.16s`）选敌强制锁定嘲讽者且拒收他人新增仇恨 |
| **视距内折旧 vs 脱视距衰减** | 每次资源恢复脉冲（每 `1860ms`）：视距内（或当前目标）正数乘 **`88%`（保底 `1` 点不脱战，半衰期约 `10s`）**；视距外非当前目标**先右移减半再减 `10`** | 视距内温和折旧消除历史暴击总账固化；视距外降到 `< 1` 时清理出表 |
