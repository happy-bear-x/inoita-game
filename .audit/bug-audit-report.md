# 艾诺迪亚4重制版真实用户可触发漏洞与边界条件排查报告

本次只读排查基于提交 `94bd2195f94fe35560f7434342c26d1e8814db71`，覆盖全部游戏源码、内容数据、静态与云存档服务端以及 Android 宿主壳。所有条目都追踪了从玩家操作或运行环境事件到故障代码的完整路径，排除了已登记的长期补丁、不可达代码与文案笔误，保留 59 个真实用户会遇到的有效问题。

## 排查覆盖总表

| 排查范围 | 结论 | P0 | P1 | P2 | 关键验证方式 |
|---|---|---:|---:|---:|---|
| 静态服务、本地存档与云存档 | ISSUES | 1 | 4 | 3 | 源码通读 + Node 实测服务与存档模块 |
| 物品、装备、掉落与经济系统 | ISSUES | 1 | 3 | 4 | 源码通读 + 真实内容目录 Node 复现 |
| 剧情编排、任务与会话生命周期 | ISSUES | 0 | 4 | 2 | 源码通读 + 全量剧本扫描与 Node 复现 |
| 战斗规则、技能、仇恨与队伍 AI | ISSUES | 0 | 2 | 2 | 源码通读 + 真实战斗数据 Node 复现 |
| 界面面板、输入路由与触控布局 | ISSUES | 0 | 7 | 3 | 源码通读 + DOM 控件与输入路由 Node 实测 |
| 渲染、音频、帧调度与资源加载 | ISSUES | 0 | 6 | 5 | 源码与 Phaser 4.2.1 源码核对 + Node 实测 |
| Android 壳、内置服务与热更新 | ISSUES | 0 | 6 | 2 | 全部 11 个 Java 类核对 + 签名与构建产物校验 |
| 内容交叉校验、GM 与挑战模式 | ISSUES | 0 | 2 | 2 | 416 张地图与 487 任务全量脚本扫描 |
| 合计（去重后） | ISSUES | 2 | 34 | 23 | 8 条排查线零掉线，仓库零修改 |

---

## P0 级问题（进程崩溃、主线卡死、永久丢装备，共 2 项）

### P0-1. 生产静态服务未捕获异步报错，发布替换或空文件分段请求会直接打崩整机进程

**定位**：[serve-built.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/tools/serve-built.ts#L84-L99)、[serve-built.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/tools/serve-built.ts#L317-L336)、[serve-built.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/tools/serve-built.ts#L370)

**触发路径**
1. 路径 A：线上执行发布替换 `dist/` 时，恰好有玩家请求 `.html`、`.js`、`.json` 或 `.css` 文件，文件刚通过元数据检查就被新目录顶掉。
2. 路径 B：任意客户端对 `dist/` 里的 0 字节文件发起按尾部字节下载的请求，即 `Range: bytes=-10`。

**根因**
`serveStatic` 外层调用是 `void serveStatic(req, res)`，没有任何异常捕获。路径 A 中 `await readFile(real)` 和 `await gzipped(...)` 缺少 `try/catch`，文件消失后直接向外抛出未处理的异步报错。路径 B 中 `parseRange` 处理尾部范围时没有检查文件大小是否为 0，对空文件返回 `{ start: 0, end: -1 }`，随后传给 `createReadStream` 立刻抛出 `ERR_OUT_OF_RANGE`。

**玩家影响**
Node 默认遇到未处理的异步报错会直接退出进程，整个线上静态与云存档服务 `inoita-game-v2.service` 立刻崩溃，所有正在加载页面、上传诊断或读写云存档的玩家都会掉线，直到系统守护进程拉起新进程。

**验证依据**
实测。对 `createGameServer` 运行 Node 探针，两种路径都稳定触发 `unhandledRejection` 并挂起请求响应。

我的意见：修复

---

### P0-2. 剧情伙伴波蒂亚离队重逢时，若旧武器穿在别人身上会卡死主线 `event-164`，若旧武器超等级会直接删掉玩家的上锁装备

**定位**：[party.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/party.ts#L381-L399)、[bag.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/bag.ts#L423-L427)、[bag.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/bag.ts#L638-L643)、[session-story-commands.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/session-story-commands.ts#L114-L118)

**触发路径**
1. 路径 A：主线推进到 `event-161` 让波蒂亚入队，再到 `event-163` 波蒂亚离队。她离队时身上法杖会退回背包并记进离队装备表。玩家在 `event-164`（「降灵术的材料」之后）之前把这把法杖穿到主角或其他术士、祭司佣兵身上，随后触发 `event-164` 波蒂亚重逢。
2. 路径 B：给波蒂亚穿上靠混沌降级属性才能穿的高级法杖，待她离队后把法杖上锁并在铁匠页净化恢复原始高等级，或对她退回的法杖做混沌打造摇出加等级词条，随后触发 `event-164`。

**根因**
`PartyRoster.create` 遍历离队退回装备时，只用 `this.bag.get(instanceId)` 判断实例还在不在，没有区分物品在背包还是已经穿在别人身上。路径 A 里，这把法杖在别人身上，调用 `this.bag.equip` 抛出「该物品不能装备在此位置」，进入 `catch` 后因为波蒂亚主手有默认初始装备，代码紧接着调用 `this.bag.take(instanceId, 1)`，而 `take` 对已穿戴物品再次抛出「物品数量已变化」，异常直接冲出事件事务把 `event-164` 整段回滚。路径 B 里，法杖在背包但等级不达标，`equip` 失败后 `catch` 调用 `bag.take`，而 `take` 完全不检查 `entry.locked`，直接把玩家上锁的高级法杖销毁再补发一把白板初始法杖。

**玩家影响**
路径 A 会让主线在 `event-164` 永久卡死，玩家根本不知道要把哪把法杖脱下来。路径 B 会静默且永久地删掉玩家花资源强化、上锁的装备。

**验证依据**
实测。使用真实 `campaign.json` 与 `Session` 运行 Node 复现，路径 A 抛出 `Error: 物品数量已变化` 且波蒂亚未能入队，路径 B 直接清空上锁法杖并换上 `basic-staff`。

我的意见：修复

---

## P1 级问题（主流程卡死、进度丢失、核心机制错乱，共 34 项）

### 一、剧情、会话与切图状态机（4 项）

#### P1-1. 标题页新游戏和挑战模式加载失败后，点“重新加载”或“返回主菜单”都会永久卡死界面
**定位**：[session-lifecycle.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/session-lifecycle.ts#L81-L98)、[session-lifecycle.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/session-lifecycle.ts#L121-L143)、[pressure-lifecycle.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/pressure-lifecycle.ts#L52-L74)、[game-ui.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/game-ui.ts#L89-L109)
**触发路径**：从标题页点新游戏、空存档槽或挑战模式，在拉取职业表或核心资源时遇弱网失败，报错弹窗出现后点击“重新加载”或“返回主菜单”。
**根因**：`GameUI.error` 触发重试前先调用 `this.loading('正在重新加载…')`，把 `ui.ready` 设为 `false`，再调用回调 `enterGame` 或 `startPressureTest`，而这两个入口函数第一行都检查 `!ui.ready` 并直接静默返回。点击“返回主菜单”时，`enterGame` 之前已经把模式切成了 `class-select`，但职业选择场景从未真正启动，`MenuScene` 依然是活跃状态，`returnToMenu` 看到 `!isActive(menu)` 为假便跳过重启菜单场景，紧接着 `ui.setMode('menu')` 把 `ui.ready` 设为 `false`，从此再也没有人调用 `ui.menuLoaded()`。
**玩家影响**：点“重新加载”后卡死在“正在重新加载…”且没有任何按钮和请求。点“返回主菜单”后标题页文字消失、所有按钮失效，只能强刷页面或强杀应用。
**验证依据**：实测。运行真实 `createSessionLifecycle` 和 `GameUI`，重试回调执行后网络请求次数停留在 1 且 `ui.ready` 永久为 `false`，返回主菜单后 `menuStarts` 为 0 且 `ui.ready` 永久为 `false`。

我的意见：修复

#### P1-2. 敌人消失结算的 600 毫秒内或拾取任务道具瞬间踩到出口，会把旧地图剧情错放到新地图上执行
**定位**：[world-scene.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-scene.ts#L478-L499)、[world-scene.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-scene.ts#L826-L840)、[world-combat-defeat.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat-defeat.ts#L107-L139)、[story-director.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/story-director.ts#L215-L229)
**触发路径**：在出口附近击杀任务或 Boss 所需的最后一只怪，在它 600 毫秒消失动画还没结完时踩上地图出口，或者在出口格上同帧捡起最后一件任务掉落物。全剧本有 64 个击杀或收集就绪任务剧情和全部 14 个 Boss 击杀剧情都依赖当前地图演出。
**根因**：`changeMap` 会先调 `prepareToLeaveWorld()` 把待结算击杀一次性冲掉，立刻同步触发 Boss 剧情，或排队一个微任务去触发任务就绪剧情。但 `changeMap` 完全不检查导演是否已开始演出，紧接着就把会话位置改到新地图并重启场景。任务微任务在换图后才运行，读到的触发地图已变成新地图。
**玩家影响**：旧地图剧情在新地图上演，跳过新地图进图事件，把旧地图的站位和删人命令写脏新地图，甚至因旧坐标在新地图碰墙直接报「剧情道路不可达」。
**验证依据**：实测。对 `quest-217`（`event-252`）和 `event-61` 运行真实 `Session` 与 `StoryDirector`，剧情舞台被错误解析到目标地图上运行。

我的意见：修复

#### P1-3. 团灭结算与剧情触发同帧竞态，剧情被压在团灭弹窗后面并让“读取存档”按钮彻底失效
**定位**：[world-combat-snapshot.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat-snapshot.ts#L313-L330)、[world-scene.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-scene.ts#L685-L696)、[game-ui.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/game-ui.ts#L117-L126)、[story-ui.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/story-ui.ts#L271-L285)
**触发路径**：最后一名存活队友进入 600 毫秒死亡淡出期间，恰好有 Boss 或任务怪也在 600 毫秒消失窗口内，此时触发任意战斗剧情或两者同帧结束结算。
**根因**：路径 A 中 `normalizeForStory` 先在第 316 行执行 `flushPartyDefeatWork()`，触发 `showCombatDefeat()` 弹出团灭界面并取消原剧情，但第 324 行没有检查信号是否已取消就继续执行 `pendingDefeats.flush()`，立刻启动了一段新剧情。路径 B 中 `showCombatDefeat` 没有暂挂剧情触发，任务就绪微任务紧随其后拉起剧情。新剧情拿走 `'game'` 锁并停在被团灭界面挡住的对话上。玩家点团灭界面的“读取存档”时只释放了 `'defeat'` 锁，打开读档页时 `StoryUI.show` 看到 `ui.locked` 仍为 `true` 直接拒开，又弹回团灭界面。
**玩家影响**：团灭界面上的“读取存档”按钮点了完全打不开，无检查点时直接卡死在团灭界面。
**验证依据**：实测。两条路径在 Node 中复现后，调用 `selectDefeatAction('load')` 均返回 `loadModalOpened: false` 且停留在团灭界面。

我的意见：修复

#### P1-4. 敌人消失结算期间打开菜单手动存档，会在存档界面背后拉起剧情并把键盘彻底锁死
**定位**：[world-story-projection.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-story-projection.ts#L266-L277)、[story-ui-input.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/story-ui-input.ts#L92-L125)、[formal-ui-scene.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/formal-ui-scene.ts#L30-L34)、[formal-ui-view.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/formal-ui-view.ts#L75-L83)
**触发路径**：击杀会触发剧情的 Boss 或最后一只任务怪，在 600 毫秒消失期间打开菜单进存档页，点一个存档槽保存。
**根因**：打开菜单会暂停战斗，冻结 600 毫秒消失计时。点击保存时，`captureSaveWorld` 强行调用 `combat.settleForSave()` 结算击杀，直接在开着的存档菜单下面启动了剧情，而菜单可见性同步逻辑不因剧情启动关闭菜单。一旦剧情弹到选项或任务弹窗，模态键盘层因 `exclusive` 拦截了所有按键，但 `FormalUiView.key` 见菜单开着又返回 `false`，结果按键既不到剧情弹窗也到不了菜单层。
**玩家影响**：剧情和存档菜单重叠显示，遇到选项或任务弹窗时键盘全部按键失效，普通对话期间按回车或空格还会穿透操作背后被挡住的存档菜单。
**验证依据**：实测。在 Node 中装配真实 `GameUI` 与 `InputRouter`，同时开启菜单和剧情选项后，`Escape` 与 `Enter` 的 `modalHandled` 和 `menuReceived` 全部为 0。

我的意见：修复

---

### 二、本地存档、云存档与服务端（4 项）

#### P1-5. 打开菜单、战斗中或过场期间切后台、锁屏或竖屏，待写入的自动存档会被永久丢弃
**定位**：[session-auto-save.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/session-auto-save.ts#L93-L120)、[auto-save.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/auto-save.ts#L48-L89)、[browser-lifecycle.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/browser-lifecycle.ts#L385-L393)、[main.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/main.ts#L322-L329)
**触发路径**：玩家刚接交任务、进新地图或拔出古剑，系统挂起 1.2 秒后的自动存档。在这期间打开背包或处于战斗中，然后切到其他应用、锁屏、切标签页或手机转竖屏超过 2 秒，再切回游戏关掉菜单或结束战斗。
**根因**：切后台前 `flushForBackground` 看到当前被菜单或战斗锁定便跳过写入，紧接着系统置 `app.suspended = true`。但 `!app.suspended` 被写在了自动存档器的 `enabled` 条件里而不是 `locked` 条件里。后台期间定时器到期调用 `flush()` 时，发现 `enabled()` 为假便直接退出，不再安排重试。回到前台后 `onResumeFromBackground` 也没有重新请求自动存档。
**玩家影响**：刚才完成的任务、剧情节点或进图进度不会自动落盘，若玩家之后关闭网页或手机系统杀后台，这段进度就会直接丢失。
**验证依据**：实测。对真实 `SessionAutoSaveController` 模拟锁屏再恢复等待 4 秒后，实际写入次数为 0。

我的意见：本来就无法处理，不管

#### P1-6. 云存档修改密码既不拦已锁定账号，锁定过期后也不清零错误次数，诚实玩家多天后输错一次直接再锁 15 分钟
**定位**：[cloud-save-store.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/tools/cloud-save-store.ts#L518-L551)，对比登录逻辑 [cloud-save-store.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/tools/cloud-save-store.ts#L484-L491)
**触发路径**：账号曾在别处连续输错 3 次登录密码触发过 15 分钟锁定，但当前设备一直保持已登录状态。数小时或数天后锁定早已过期，玩家点云存档的“修改密码”并输错一次当前密码。或者账号正处于 15 分钟锁定期内，已登录会话直接调改密接口。
**根因**：`changePassword` 漏掉了 `login` 里已有的两段逻辑：既没有在校验密码前拦截 `record.lockedUntil > nowMs`，也没有在 `lockedUntil <= nowMs` 时把旧的 `failedAttempts` 归零。
**玩家影响**：普通玩家在旧锁定过期几天后，改密时哪怕只手滑输错一次，失败计数就会从 3 变 4 立刻再被锁 15 分钟。反过来，正处于锁定中的账号还能借已登录会话继续猜当前密码并直接改密绕过锁定。
**验证依据**：实测。对 `createCloudSaveStore` 运行 Node 探针，锁定后 2 小时首次输错当前密码立刻报 `locked`（900 秒），锁定期内传正确旧密码则直接改密成功。

我的意见：修复

#### P1-7. 读档或恢复云存档时网络波动拉地图失败，被一律误报为“游戏存档出错”
**定位**：[session-handover.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/session-handover.ts#L36-L46)、[cloud-save-sync.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/cloud-save-sync.ts#L159-L172)
**触发路径**：网页版玩家点击一个完好的存档槽读取，或点击恢复云存档，恰好网络瞬间断开、超时或线上正在替换构建目录导致拉取地图 JSON 失败。
**根因**：`prepareSavedCandidate` 把本地存档格式校验 `prepareSavedGame` 和网络拉取地图 `await app.content.map(...)` 放在同一个 `try/catch` 里，只要不是主动取消，全部吞掉原错误并改抛「游戏存档出错。无法正常进行游戏。」。云恢复循环因此不把它当网络错误中止批次，把后续受影响的槽位也标成损坏。
**玩家影响**：好好的存档在断网瞬间会被提示损坏，可能误导玩家删掉自己正常的本地存档或放弃云恢复。
**验证依据**：实测。向 `prepareSavedCandidate` 传入合法存档并让 `content.map` 抛 `Failed to fetch`，稳定返回「游戏存档出错。无法正常进行游戏。」。

我的意见：修复

#### P1-8. 生产静态服务并发压缩未去重，重复累加占用字节数会把 32 MiB 压缩缓存打穿成只剩 1 个文件
**定位**：[serve-built.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/tools/serve-built.ts#L194-L208)
**触发路径**：线上刚发布或重启后，几十个玩家同时请求同一个尚未缓存的大 JSON 或 JS 文件且支持 gzip。
**根因**：`gzipped(key, body)` 未命中缓存时没有合并并发压缩，每个并发请求压完都执行 `compressed.set(key, { buffer }); compressedBytes += buffer.length;`，覆盖同一个键时从未扣减旧值字节数。泄漏的虚账超过 32 MiB 上限后，淘汰循环 `while (compressedBytes > COMPRESSION_LIMIT && compressed.size > 1)` 每次写入都会把除最新一个以外的全部缓存删空。
**玩家影响**：一次发布或并发高峰就能把线上 32 MiB 压缩缓存永久打穿成单文件缓存，后续每次访问不同 JS 和 JSON 都反复耗 CPU 重新压缩，直到重启服务。
**验证依据**：实测。对单个 1.2 MB 压缩后 JSON 并发 30 次请求，单个键让 `compressedBytes` 涨到 36.15 MB 并击穿 32 MiB 上限。

我的意见：修复

---

### 三、战斗、AI、物品、队伍与 GM（7 项）

#### P1-9. 10 个带火焰溅射或熔岩反伤的剧情 Boss 忽略当前仇恨目标，溅射打错人并强行切走仇恨
**定位**：[combat-hit-settlement.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/combat-hit-settlement.ts#L464-L479)、[world-combat-settlement-wiring.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat-settlement-wiring.ts#L172-L178)、[combat-settlement.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/combat-settlement.ts#L269-L272)
**触发路径**：多人队伍对抗亚历山大、达利乌斯、波蒂亚、扎哈德库鲁哈特、高等精灵、分身等 10 个带有 `monster-enflame` 或 `monster-blazing-armor` 的剧情 Boss，坦克在侧方拉住最高仇恨，低仇恨治疗或输出站在 Boss 面前。Boss 触发火焰溅射或熔岩反伤。
**根因**：`resolveAttackSplashCenter` 错调了 `host.port.currentTargetOf(source.id)` 而不是能兼容敌人的 `host.currentTargetOf(source.id)`。底层 `port.currentTargetOf` 只查我方队员控制器，对 Boss 永远返回 `undefined`。溅射逻辑因此跳过当前坦克、按朝向挑中低仇恨队友，紧接着 `setReactionTarget` 把 Boss 当前目标改写成了那名低仇恨队友，触发 110% 仇恨切换迟滞。
**玩家影响**：Boss 溅射莫名炸在后排脸上，并无视坦克更高的仇恨强行扭头追杀治疗或脆皮输出，直到坦克仇恨超过该队友的 110%。
**验证依据**：实测。用真实 `enemy-alexander-1` 与仇恨表在 Node 复现，坦克仇恨 1312、祭司仇恨 1200，触发一次溅射后 Boss 溅射落点打在祭司身上且目标切成了祭司。

我的意见：修复

#### P1-10. 主角阵亡后由存活队友交任务升级，会给阵亡主角加经验并满血满蓝免费复活
**定位**：[session.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/session.ts#L825-L830)、[character-stats.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/character-stats.ts#L356-L375)、[world-combat.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat.ts#L693-L699)
**触发路径**：主角阵亡后自动切换到存活佣兵操控，玩家用佣兵和 NPC 对话交付一个经验足够让主角升级的任务，关闭对话回到大世界。
**根因**：`Session.applyQuestCommand` 直接给 `this.hero.addExperience` 发经验而未检查主角是否存活，同时 `BattleCharacter.addExperience` 在升级时无条件调用 `this.refill()` 回满血蓝，没有像 `CompanionMember.addExperience` 那样判断 `&& this.alive`。回到世界帧后 `WorldCombat.stepCombatFrame` 看到倒地主角血量大于 0 就自动执行复活。
**玩家影响**：主角无需复活卷轴、旅馆或灵魂治疗师，靠交任务白嫖满血满蓝原地复活，破坏既有倒地不回血规则。
**验证依据**：实测。让 0 血主角接交「黑暗教团教主的差事」升级后，血蓝直接从 `0 / 0` 跳成 `1744 / 200` 且 `party.alive('player')` 变为 `true`。

我的意见：修复

#### P1-11. 背包内喝药误传“界面查看角色”而非“当前操控角色”，主角阵亡或看过候补佣兵装备后背包喝药完全失效
**定位**：[bag-page.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/bag-page.ts#L456)、[story-ui.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/story-ui.ts#L251)、[world-combat-actions.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat-actions.ts#L36-L61)、[recovery-items.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/recovery-items.ts#L59-L64)
**触发路径**：情况 A：主角阵亡、正在操控残血存活佣兵时，打开背包点血药或再生药的“使用”。情况 B：在队伍页选中一名候补佣兵点“更换装备”进入背包，接着直接在背包点血药的“使用”。
**根因**：`BagPage.beginOperation` 把当前查看装备的目标 `this.host.selectedMemberId` 当成了喝药执行者，并丢弃了返回值。情况 A 中该值默认仍是已阵亡的 `'player'`，情况 B 中该值是不在出战列表里的候补佣兵 ID，`RecoveryItems.use` 发现该角色不在出战队列或血量为 0，直接返回 `unavailable` 而不喝药。
**玩家影响**：背包点药水毫无反应也没有任何提示，但同样一瓶药放快捷栏里却能正常给全队加血。
**验证依据**：实测。两种情况下调用 `session.recovery.use` 均返回 `{ used: false, reason: 'unavailable' }`，改传 `party.controlledId` 立刻正常回血。

我的意见：修复

#### P1-12. 上阵佣兵移入候补不清理战斗血蓝上限快照，导致候补加点换装上限卡死且临时 Buff 残留；候补拆宝石会让当前血蓝超上限
**定位**：[party.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/party.ts#L166-L172)、[party.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/party.ts#L488-L495)、[world-combat-party.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat-party.ts#L398-L423)、[forge-panel.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/panels/forge-panel.ts#L435-L436)
**触发路径**：情况 A：把任意佣兵上阵跑 1 帧，或者在狂暴、痛苦序曲等临时加血蓝上限 Buff 生效期间，打开队伍页点“移出队伍”。随后在候补状态下给他加体力、精神点，或洗点、换血蓝装备、吃候补经验升级并存档。情况 B：给从未上阵的候补佣兵装备镶嵌体力或法力上限宝石，满血满蓝后在强化页把宝石取出或替换。
**根因**：佣兵一旦上阵，`WorldCombat` 每帧都会写入非空的 `combatResourceLimits` 快照。移入候补时，`PartyRoster.reserve` 和场景清理都忘了调用 `clearCombatResourceLimits()`，导致候补成员的 `player.maxHealth` / `maxMana` 永远优先读这份旧快照，完全无视属性点与装备变化，甚至把临时 Buff 的膨胀上限存进存档并随候补升级等比放大。而在强化页给从未上阵的候补拆换宝石时，代码不会裁剪其当前血蓝。
**玩家影响**：候补佣兵加点、洗点、换装备后面板血蓝上限纹丝不动，临时血上限 Buff 甚至会被永久白嫖并写进存档。拆宝石后状态页出现诸如 `2232 / 1592` 的当前血量大于上限的异常数值。
**验证依据**：实测。两条独立排查线均用 Node 复现确认：投 10 点体力面板上限涨了 800 但显示仍卡在旧值，狂暴移入候补读档再升级后多出 1564 溢出生命，拆宝石后 `hp: 2232, max: 1592`。

我的意见：修复

#### P1-13. 挑战模式中己方召唤物被怪物打死会掉落完整怪物战利品并推进保底计数
**定位**：[world-combat-defeat.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat-defeat.ts#L108-L135)、[session-settlement.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/session-settlement.ts#L164-L210)、[combat-rewards.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/combat-rewards.ts#L94)
**触发路径**：进入挑战模式（压测模式），使用暗影术士或游侠召唤地狱爪牙或野兽伙伴，让场内怪物把己方召唤物打死。
**根因**：`beginEnemyDefeat` 虽然算出了 `friendlySummon`，但在调用 `session.settleEnemyDefeat` 时仍然传了 `pressureMode: true`。而 `settleCombatRewards` 在 `pressureMode` 为真时会绕过无地图刷怪点检查，直接按 `drops.json` 里这两种召唤怪模板对应的普通怪掉落表随机掉装备、钱、药水、纹章并计入保底。
**玩家影响**：己方召唤物死一次就像打死一只野怪一样掉满地金币、佣兵纹章、药水和装备。
**验证依据**：实测。用真实 `drops.json` 模拟 20 次召唤物死亡，两种召唤物均产出 15 次掉落、400 金币及 20 次保底记录。

我的意见：不管，这个模式未来会重做

#### P1-14. GM 的“穿墙”和“2 倍速度”不随会话清理，关掉 GM 开关开新档或进挑战模式依然生效且关不掉
**定位**：[app.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/app.ts#L163-L164)、[gm-session-bridge.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/gm-session-bridge.ts#L75-L80)、[world-scene.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-scene.ts#L572-L578)、[world-combat.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat.ts#L395-L403)
**触发路径**：标题页打开 GM 开关进游戏，在调试页勾选“穿墙”或“2 倍速度”，返回主菜单后把 GM 开关关掉，再开普通新游戏、读正常存档或进挑战模式。
**根因**：无敌、无限蓝等调试开关挂在随会话销毁的 `Session` 上，但 `gmNoclip` 和 `gmSpeedMultiplier` 挂在常驻整个页面的 `StoryApp` 上，退出会话、返回主菜单、安装新会话都从未重置它们。而世界场景与移动速度读取这两个字段时也没有检查 GM 是否开启。
**玩家影响**：关闭 GM 后正常游玩依然能穿墙和双倍速奔跑，且因为 GM 入口已经消失，玩家找不到开关关闭，只能重新开 GM 或刷新整页。
**验证依据**：源码核实。全仓检索 `gmNoclip` 与 `gmSpeedMultiplier` 确认零重置点。

我的意见：修复

#### P1-15. 在挑战模式里用 GM 任务跳转会带着 `pressureMode = true` 逃进主线地图，导致全图零小怪且禁存档
**定位**：[pressure-lifecycle.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/pressure-lifecycle.ts#L64-L65)、[gm-session-bridge.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/gm-session-bridge.ts#L107-L116)、[gm-actions.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/debug/gm-actions.ts#L384-L443)、[world-entry.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-entry.ts#L232-L233)
**触发路径**：开启 GM 开关后进入挑战模式，打开菜单进系统 -> 调试 -> 任务，随便选一个主线任务执行跳转。
**根因**：挑战模式也会挂载 GM 桥接层，任务跳转既不拦截挑战模式，也不把 `app.pressureMode` 改回 `false`，直接把玩家传送到主线地图。之后每次进图 `loadMapCatalogs` 看到 `pressureMode` 为真就会把地图的普通刷怪表清空为 `[]`。
**玩家影响**：逃进主线后每张野外地图一只怪都不刷（卡死所有打怪收集任务），手动存档报「压测模式不能存档」，自动存档、检查点和读档全部失效。
**验证依据**：源码核实。`app.pressureMode` 仅在 `returnToMenu` 和挑战模式启动报错时清零，GM 跳转链路完全没有检查或清理它。

我的意见：不管，挑战模式未来会重做

---

### 四、界面、输入与触控布局（7 项）

#### P1-16. 自定义触控布局把任意技能或快捷槽拖到左侧后，整块隐形挡板会盖死摇杆和队友头像
**定位**：[action-controls.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/dom/action-controls.ts#L44-L46)、[action-controls.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/dom/action-controls.ts#L126-L138)、[world-hud.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/world-hud.ts#L98-L107)
**触发路径**：触控模式下打开设置 -> 自定义按键位置，把任意一个快捷槽（比如药水格）拖到屏幕左侧摇杆上方，或改成左手习惯布局，保存退出后尝试滑动左下角摇杆或点队友头像。
**根因**：为了防止手指点到右侧技能轮盘缝隙穿透到地图，`DomActionControls` 用一个单独的大矩形挡板（`this.shield`）框住攻击键、切换键和 6 个快捷槽的最小最大坐标，并且挂载顺序在摇杆和状态栏之后。只要有一个快捷槽拖到左侧，这块不可见挡板就会横跨整张屏幕，直接把摇杆、队友头像和中间地图全盖在下面吃掉所有点击。
**玩家影响**：自定义把技能放左侧后，摇杆拖不动、队友点不中、怪物也点不中。
**验证依据**：实测。在 `960×640` 视口下把 `slot-0` 移到 `(0.14, 0.48)`，挡板矩形扩成 `left: 79.4, top: 252.2, right: 944, bottom: 648`，直接盖住摇杆中心 `(129, 511)`。

我的意见：修复

#### P1-17. 状态栏 `DomStatusHud` 每帧不重新拉取 Buff 列表，导致状态图标临过期不闪烁、过期后一直挂着、零蓝和被动 Buff 根本不显示
**定位**：[status-hud.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/dom/status-hud.ts#L63)、[status-hud.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/dom/status-hud.ts#L120-L158)、[world-hud.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/world-hud.ts#L98-L103)
**触发路径**：施放任意会在头像下方显示图标的限时 Buff（如瞄准射击、暗影感知、祝圣祈祷、信任之盾、魔法洞察），在满血满蓝状态下等到结束。或者由队友给满血满蓝的角色加 Buff、触发被动 Buff。
**根因**：状态栏只在 `Session` 发出变更通知时才调用 `refresh()` 重读当前 Buff 列表，但战斗状态倒计时和新增、过期都在 `WorldCombat` 的 `CombatConditions` 里推进，并不通知 `Session`。状态栏每帧运行的 `update(tick)` 只拿创建图标时存死的那一个初始剩余时间算闪烁，既不递减时间也不重新读取当前状态列表。
**玩家影响**：Buff 快结束时完全不会闪烁提醒，Buff 已经过期很久图标还一直挂在头像下面不消失，不改血蓝的队友 Buff 或被动 Buff 甚至根本不显示，直到下一次碰巧掉血、耗蓝或背包变动才突然刷新。
**验证依据**：实测。运行真实 `DomStatusHud` 与 `CombatConditions` 推进 71 帧直到 3 秒 Buff 过期：无会话通知时图标数保持 0，显示后全程 `ever blinked: false`，过期后图标仍然可见。

我的意见：修复

#### P1-18. 剧情选项框滚动、窗口失焦或取消触控后，`ScrollArea.moved` 永远卡在 `true`，键盘 `Tab` 加回车或空格再也选不了选项
**定位**：[surface.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/dom/surface.ts#L28-L48)、[surface.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/dom/surface.ts#L178-L202)、[formal-choice-view.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/formal-choice-view.ts#L67-L79)
**触发路径**：剧情弹出多选项窗口时，先拖动滚动一下列表、切一次浏览器窗口让页面失焦，或者触控取消一次，再用键盘 `Tab` 切焦点并按 `Enter` 或 `Space` 确认选项。
**根因**：`ScrollArea.cancelGesture()` 会把 `this.moved` 置为 `true`，松手事件只清空 `press` 不重置 `moved`，全文件只有在列表区域内重新触发一次鼠标或触控按下 `pointerdown` 才会把 `moved` 改回 `false`。键盘确认按钮时校验的正是 `guard: () => !this.moved`，于是回车和空格被静默吞掉。
**玩家影响**：焦点框明明能随 `Tab` 移动，但按回车和空格毫无反应，玩家必须拿鼠标或手指重新点一次列表才能恢复。
**验证依据**：实测。对真实 `FormalChoiceView` 触发失焦取消或拖动 50 像素松手后，键盘 `Tab + Enter` 选择结果为空数组。

我的意见：修复

#### P1-19. 背包或合成页长按拖拽过一次物品后，整局期间键盘再也无法选中任何背包物品
**定位**：[menu-item-drag.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/menu-item-drag.ts#L39-L83)、[bag-page.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/bag-page.ts#L221)、[story-ui-input.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/story-ui-input.ts#L225-L229)
**触发路径**：在背包或合成页长按 350 毫秒拖拽过任意一件物品（无论成功放下还是按 `Esc` 取消），之后改用键盘 `Tab` 选中背包物品并按 `Enter` 或 `Space`。哪怕关菜单重开甚至读取其他存档也一样。
**根因**：`MenuItemDrag` 在长按触发拖拽时把 `clickSuppressed` 设为 `true` 用来挡掉紧跟着的那一次松手点击，但在 `end()` 和 `cancel()` 里都不重置它，只等下一次鼠标按下 `start()` 才清零。整个应用共用同一个 `MenuItemDrag` 实例，键盘操作不走 `pointerdown`，导致 `BagPage` 物品点击回调首行 `if (this.host.suppressClick) return;` 永远拦截键盘触发。
**玩家影响**：只要拖过一次物品，背包键盘选物在本次会话里永久失效，直到再次用鼠标点击背包物品。
**验证依据**：实测。运行真实 `MenuItemDrag` 完成或取消一次拖拽后，`suppressClick` 保持 `true`，模拟键盘回车选中物品返回 `false`。

我的意见：修复

#### P1-20. 标题页弹窗不响应键盘导航，读档和报错时按 `Esc` 会中断读档或穿透翻页，非游戏中全屏报错窗无法键盘点重试
**定位**：[title-menu-controller.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/title-menu-controller.ts#L249-L258)、[session-handover.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/session-handover.ts#L289-L302)、[formal-ui-scene.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/formal-ui-scene.ts#L30-L34)
**触发路径**：情况 A：在标题页存档或云存档触发删除、上传、退出等二次确认弹窗，或点开更新日志，用 `Tab` 和回车操作。情况 B：标题页点一个存档开始读档，正在显示“正在读取存档…”时按 `Esc`。情况 C：标题页或选职业页触发加载错误全屏弹窗，用键盘选“重新加载”。
**根因**：`TitleMenuController.routeKey` 只把按键转给底层 `surface`，从不转给 `this.modal`。同时它响应 `Esc` 时不检查 `app.ui.ready`，而负责拦截加载和报错全屏遮罩的 `FormalUiScene` 把 `'modal'` 作用域写死成了 `active: () => this.app.ui.mode === 'game'`，在标题页和选职业页完全停用。
**玩家影响**：标题页所有确认窗和日志键盘完全失灵；读档过程中误按 `Esc` 会直接掐断读档退回主页；标题和选职业报错界面不能用键盘点重试。
**验证依据**：实测。对真实 `TitleMenuController` 和 `FormalUiScene` 跑三种场景：`modal` 键盘返回 `false`，读档中按 `Esc` 后 `aborted` 变为 `true` 并退回 `home`，菜单模式报错窗 `retryCalled` 为 0。

我的意见：修复

#### P1-21. 首次交互商店异步加载装备表缺少会话、地图与过场校验，完成后会强行顶掉已打开的菜单或跨图弹旧商店
**定位**：[story-ui.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/story-ui.ts#L279-L285)、[story-ui.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/story-ui.ts#L339-L362)、[world-interactions.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-interactions.ts#L266)
**触发路径**：刚进游戏或弱网时商店装备表还没后台预热完，玩家与商人交互看到提示“正在准备商店…”。此时移动和菜单都未锁定，玩家顺手点开背包或存档菜单、走去另一张地图、读了另一个档，或走进了过场剧情，几秒后装备表下载完成。
**根因**：`StoryUI.openShop` 等待 `ensureShopEquipment()` 时没有请求序号，也不校验 `session`、当前地图、是否已经开了别的菜单、是否进入过场锁。下载一完成就无条件 `showShop` 关掉当前菜单并打开旧商店。若此时正处于过场锁定，`show('shop')` 提前返回，却把刚建好的 `pages.shopPanel` 遗漏在内存里没有清理。
**玩家影响**：正在操作的背包或存档菜单突然被顶掉变成商店，换地图或读完另一个档后莫名弹出旧地图的商店，过场期间还会泄漏商店面板对象。
**验证依据**：实测。用延迟返回的 `shopEquipment()` 驱动真实 `StoryUI`，三种并发场景全部复现成功。

我的意见：修复

#### P1-22. 云存档账号与存档改名框未避开中文输入法拼字状态，拼音打字会被中途打断；账号第 24 位遇到扩展汉字会截出非法字符
**定位**：[cloud-credentials-input.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/cloud-credentials-input.ts#L111-L119)、[text-prompt.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/text-prompt.ts#L66-L69)、[cloud-save.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/cloud-save.ts#L30-L33)
**触发路径**：在云存档账号框或存档改名框使用手机或桌面中文拼音输入法输入多字词（输入法在候选阶段会临时插入空格或分词撇号，如 `ni hao`、`xi'an`）。或者在账号第 24 个字符位置输入非基本平面汉字如 `𠮷`。
**根因**：任务搜索框已经正确检查了 `event.isComposing`，但账号框和改名框在 `input` 事件里都没有跳过输入法拼字状态，直接把带空格或撇号的临时文本过滤并回写 `input.value`，浏览器会立刻强制打断输入法组合，把生拼音字母留在输入框里。另外 `sanitizeCloudAccountInput` 按 UTF-16 码元长度 `.slice(0, 24)` 截断，会把占 2 个码元的扩展汉字从中间劈成非法半代理字符。
**玩家影响**：中文玩家用常见拼音输入法很难正常输入多字中文账号名和存档名，输入到一半就被截成拼音字母。第 24 位输入扩展汉字会提交报错。
**验证依据**：实测。`sanitizeSaveName("xi'an")` 和 `sanitizeCloudAccountInput("ni hao")` 都会触发回写改值；`sanitizeCloudAccountInput("a".repeat(23) + "𠮷")` 产出 `isWellFormed() === false` 的破损字符串并被校验拒绝。

我的意见：修复

---

### 五、渲染、音频与资源加载（6 项）

#### P1-23. 界面图集 JSON 加载超时（或后台切屏超过 15 秒）且主图仍有常驻引用时，整局全部 454 个物品与技能图标永久失效
**定位**：[assets.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/dom/assets.ts#L30-L33)、[assets.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/dom/assets.ts#L62-L113)、[content-bootstrap.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/content-bootstrap.ts#L270-L282)
**触发路径**：玩家从标题页进游戏，核心菜单预载完成并一直持有 `menu-icons.webp` 的常驻租约（引用计数为 1）。随后后台加载 454 个物品技能图标帧去拉取 `menu-icons.json`，此时网络卡住超过 15 秒，或玩家刚好锁屏切后台超过 15 秒。恢复网络后打开背包、商店、技能或快捷栏。
**根因**：`DomAssets.acquire` 把整张图公用的 `current.controller` 传给了 `this.atlas` 里的 15 秒超时器。超时一到就中止了这张图公用的控制器。失败清理时引用计数从 2 降到 1（因为常驻租约还在），不满足 `=== 0`，因此这张损坏的条目**不会**从缓存表里删除。之后本局每次请求任意图标帧都会复用这个已经中止的控制器，立刻报错失败。
**玩家影响**：哪怕网络完全恢复，整局游戏里背包、商店、合成、技能、队伍和快捷栏里的全部 454 个图标都会永久加载失败，直到退回主菜单或刷新页面。
**验证依据**：实测。对真实 `DomAssets` 模拟常驻引用下 JSON 超时，之后在健康网络下用全新信号重试，依然立刻抛「界面资源加载超时：assets/ui/menu-icons.json」。

我的意见：修复

#### P1-24. 自定义限帧时钟绕过了引擎的 200 毫秒帧间隔封顶，卡顿或窗口失焦会把多秒时间喂进无上限物理步进循环，导致死亡螺旋或穿出口
**定位**：[game-timing.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/game-timing.ts#L7-L22)、[main.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/main.ts#L248)、[world-scene.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-scene.ts#L744)、[world-triggers.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-triggers.ts#L223)
**触发路径**：手机出现 2 到 3 秒垃圾回收或发热卡顿，或者桌面浏览器窗口未最小化但失去焦点（浏览器自动降频到每秒 1 帧，不触发页面隐藏事件），或者拖动浏览器窗口停顿几秒。
**根因**：Phaser 原生 `TimeStep` 会把异常大的两帧间隔封顶在 200 毫秒、失焦帧压在 16.67 毫秒。但 `installFrameLimitClock` 接管回调后直接计算未经封顶的 `time - lastDeliveredTime` 传给 `game.step`，而 `WorldScene.update` 的封顶只保护了自己，没有保护 Phaser 的物理世界、缓动动画和时钟。Phaser 的 `Arcade.World.update` 步进循环没有单帧最大步数上限，3 秒卡顿会在单帧内同步连跑 180 次物理碰撞。
**玩家影响**：同屏怪物较多或挑战模式下，单帧连跑上百次物理会让下一帧耗时更长，陷入越跑越慢直到标签页或安卓壳完全卡死的死亡螺旋；失焦窗口里角色每秒猛冲一大截；玩家在暴冲单帧内还可能一步跨过整个地图出口不触发切图。
**验证依据**：实测。对真实 `installFrameLimitClock` 喂入 3000 毫秒间隔，直接交付了 `spikeDelta: 3000` 与 `physicsStepsInOneFrame: 180`。

我的意见：修复

#### P1-25. 图集两份子文件之一报错时提前结束整组写入，另一半仍在传输，网络恢复后重试会被 Phaser 静默丢弃并假报错
**定位**：[scene-assets.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/rendering/scene-assets.ts#L400-L420)、[scene-assets.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/rendering/scene-assets.ts#L482-L525)
**触发路径**：标题页后台预载或邻图预载正在下载某张角色、特效或物件图集（由 `.webp` 图片和 `.json` 描述两份子文件组成），玩家切入需要该图集的地图时预载取消，恰逢弱网让 `.json` 先报错，而 `.webp` 还在下载中。紧接着网络恢复，进图逻辑发起重试。
**根因**：`scene-assets.ts` 的 `onLoadError` 在第一个子文件报错时就立刻调用 `settleKey(file.key)`，把该图集从在途写表删除。进图等待方醒来后再次向 Phaser 提交同一图集，但旧 `.webp` 仍在 Phaser 的在途队列里，Phaser 的 `keyExists` 静默丢弃了新图集的图片子文件，只下了新 JSON，导致新图集永远差 1 个子文件无法入缓存。
**玩家影响**：网络早已恢复且所有后续下载都成功，进图或点重试仍反复假报错「部分画面未能加载，请重试」。
**验证依据**：实测。用真实 `loadSceneAssets` 结合 Phaser `MultiFile` 规则在 Node 复现，健康网络重试后 `mf2PendingAfterHealthyComplete: 1`、`textureLoaded: false`，抛出「部分画面未能加载，请重试」。

我的意见：修复

#### P1-26. 启动时 `content/audio.json` 偶发加载失败会在 `AudioScene.create()` 抛未捕获异常，导致整局永久静音且无法恢复
**定位**：[audio-scene.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/audio-scene.ts#L11-L15)、[main.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/main.ts#L315)
**触发路径**：玩家在弱网环境打开游戏，首页其它资源靠缓存或点重试加载成功，唯独 `content/audio.json` 首次拉取失败。之后网络恢复正常游玩。
**根因**：`AudioScene` 只在开机启动一次且没有加载失败重试。文件未取到时 `create()` 直接抛出未捕获的 `Error('音频目录无法加载')`，Phaser 场景管理器会把该场景永久卡在 `CREATING` 状态，`app.audio` 始终是 `undefined`，全仓没有任何重试入口。
**玩家影响**：整局游戏背景音乐、环境音、战斗与按钮音效全无，设置里的音量滑块可以拖但永远不出声，且没有任何报错提示，只能刷新页面或重启应用。
**验证依据**：源码核实。核对 `audio-scene.ts`、Phaser `SceneManager.js` 以及全仓 `AudioScene` 引用，确认零重试路径。

我的意见：修复

#### P1-27. 背景音乐或环境音因瞬断加载失败后，同名曲目短路导致网络恢复后换图或调音量都一直静音
**定位**：[game-audio.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/game-audio.ts#L142-L155)、[game-audio.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/game-audio.ts#L324-L365)
**触发路径**：进图或进标题页时网络闪断，导致该图背景音乐或环境音下载失败。几秒后网络恢复，玩家在同一片共用该音乐的相邻地图间走动（`audio.json` 中单曲最多被 44 张图共用，另有 208 张图沿用当前音乐），或在非零区间调节音量滑块。
**根因**：`setLoop` 先把 `this.musicId` 改成目标曲目再异步下载；下载失败后声音实例保持为空，但 `musicId` 还占着这个曲目编号。之后进同曲目地图都会命中 `if (this.musicId === id) return;` 直接跳过，调节非零音量也只对空实例改音量，不会重新拉取。
**玩家影响**：一次短暂断网会让整片大区域的背景音乐或环境音一直静音，必须走到换了另一首曲子的地图，或者把音量拉到 0 再拉回来才恢复。
**验证依据**：实测。对真实 `GameAudio` 模拟断网进图、10 秒后恢复网络再进同曲目图与调音量，播放次数为 0。

我的意见：修复

#### P1-28. `WorldOutfits.preparePartyMember` 复用第一个调用方的取消信号与固定标记，关闭界面会连带打断战斗外观加载或秒删刚建好的外观
**定位**：[world-outfits.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-outfits.ts#L338-L438)、[combat-skill-assets.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/combat-skill-assets.ts#L341-L371)、[bag-page.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/bag-page.ts#L630)
**触发路径**：同一名队友同时被两处触发外观准备，例如界面预览或换装先发起且随后关闭菜单取消，而战斗技能资源准备正在等待同一次加载；或者先由不固定的预览发起、同时又由招募路径以 `pin: true` 请求固定。
**根因**：并发去重直接让第二个调用方等待第一个调用方的 Promise，但 Promise 内部直接检查第一个调用方的 `signal` 和 `pin`。第一个调用方一旦取消，第二个未取消的调用方也会收到 `AbortError`（战斗技能资源加载直接吞掉 `AbortError` 不重试）；若第一个调用方 `pin: false`，结束后 `finally` 直接把第二个调用方刚要求固定的候补外观当场销毁。
**玩家影响**：快速开关菜单或并发换装、招募时，出战队友的外观或技能资源会被静默取消出现旧外观/缺动画，候补刚生成的外观会被立刻回收。
**验证依据**：实测。对真实 `WorldOutfits` 跑两组并发探针，未取消的调用方 2 收到调用方 1 的 `AbortError`，带 `pin: true` 的调用方 2 完成后衣柜仍被销毁且外观为 `undefined`。

我的意见：修复

---

### 六、Android 壳与热更新（6 项）

#### P1-29. Android 热更新下载完点“稍后”未关闭下载进度条弹窗，不可点外关闭的进度条永久挡死游戏
**定位**：[MainActivity.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/MainActivity.java#L385-L426)、[MainActivity.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/MainActivity.java#L505-L518)
**触发路径**：Android 壳提示发现新版本后点“立即更新”，等进度条走完弹出“更新已准备好”，玩家点“稍后”想继续玩。
**根因**：`onUpdateReady` 里写错了关弹窗方法，第 417 行调用的是 `dismissUpdateDialog()`（之前点立即更新时早就关掉了），漏掉了 `dismissProgressDialog()`。而 `downloadDialog` 设了 `setCanceledOnTouchOutside(false)`。
**玩家影响**：点完“稍后”后，“正在下载更新 N/N”进度条依然死死压在游戏画面正中间并拦截全部触控，玩家只能按系统返回键或强杀应用。
**验证依据**：源码核实。`MainActivity.java` 全文路径确认从 `showDownloadDialog` 到点“稍后”之间从未调用 `dismissProgressDialog()`。

我的意见：修复

#### P1-30. Android 90 秒启动看门狗在切后台冻结浏览器后仍在倒计时，更新重启时切出去回消息超过 90 秒会把健康版本误杀并拉黑 24 小时
**定位**：[MainActivity.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/MainActivity.java#L530-L541)、[MainActivity.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/MainActivity.java#L586-L610)、[UpdateManager.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateManager.java#L782-L830)
**触发路径**：点“立即重启”应用热更新，或在冷启动应用新版本显示“正在启动…”期间，切到微信回复消息或接电话超过 90 秒，再切回游戏。
**根因**：`onPause()` 150 毫秒后会调用 `browser.onPause()` 冻结浏览器内核，页面根本没机会加载完上报启动成功；但 `onPause()` 既不暂停也不取消 90 秒看门狗，而 `Handler.postDelayed` 只要手机亮屏就在持续走表。满 90 秒后看门狗直接在后台触发超时回退。
**玩家影响**：完好的新版本被删掉并打入 24 小时失败冷却期，且回退回调在后台又重建了一个未暂停的浏览器并弹出错误的“新版本启动失败，已回到上一版”。
**验证依据**：源码核实。`bootWatchdog` 仅在启动提交、回退完成和销毁时移除，在 `onPause()` 中从未处理。

我的意见：修复

#### P1-31. Android 热更新点“稍后”再双击返回退出并很快重进，既不生效也不再提醒，还会静默停掉后续更新检查
**定位**：[MainActivity.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/MainActivity.java#L626-L633)、[UpdateManager.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateManager.java#L221-L226)、[UpdateManager.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateManager.java#L283-L288)、[UpdateManager.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateManager.java#L489-L498)
**触发路径**：下载完热更新在“新版本已下载完成，重启游戏后生效”点“稍后”，接着双击返回键点“退出”关闭游戏，趁 Android 还没回收缓存进程时重新点桌面图标进游戏。
**根因**：`finish()` 只销毁界面但保留进程和单例 `UpdateManager`，其内存里的 `initialized = true` 和 `deferredBuildId` 原封不动。重进时 `initialize()` 见 `initialized` 为真直接跳过应用已就绪版本；紧接着 `repostPendingState()` 看到 `readyBuildId` 等于 `deferredBuildId` 便安静返回 `true` 既不弹窗又跳过了检查更新；此后每次切前台检查更新也因 `readyBuildId` 非空直接跳过。
**玩家影响**：明明已经退出重进，已下好的新版本既没生效、不再提示重启，后续再发新热更也永远收不到提示，直到系统强杀进程。
**验证依据**：源码核实。完整调用链 `finish()` -> `initialize()` 提前返回 -> `repostPendingState()` 静默返回 `true` -> `checkForUpdateOnForeground()` 提前返回。

我的意见：修复

#### P1-32. Android `repostPendingState()` 里 `isBooting()` 保护写成死代码，新版本未验证完成就检查更新，既叠弹窗又可能毁掉回退目标
**定位**：[UpdateManager.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateManager.java#L489-L502)、[MainActivity.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/MainActivity.java#L154-L158)、[UpdateInstaller.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateInstaller.java#L188-L190)
**触发路径**：冷启动自动应用一个之前延后的新版本 B2，恰逢线上又发布了 B3 或网络不稳定。
**根因**：只要处于启动验证窗口（`isBooting()` 为真），`candidate` 一定是 `null`。但第 500 行 `if (ready == null) return false;` 写在了第 501 行 `if (isBooting()) return true;` 前面，导致第 501 行永远执行不到。结果新版本刚进“正在启动…”遮罩，就立刻并行发起了更新检查。
**玩家影响**：启动遮罩上叠弹“发现新版本”或“检查更新失败”。更严重的是，若 B2 本身卡死而玩家顺手点了更新 B3 并重启，安装器会把还没验证过的坏版本 B2 记作上一版 `previous`，并删掉真正正常的旧版本 B1，直接破坏回退兜底。
**验证依据**：源码核实。全类所有写 `pendingBoot = true` 的路径下 `candidate` 必为 `null`，第 501 行严格不可达。

我的意见：修复

#### P1-33. Android 热更新中途失败或取消后点“重试”，不复用已下完的文件并重复计算磁盘空间，导致白耗流量和误报“剩余空间不足”
**定位**：[UpdateManager.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateManager.java#L533-L539)、[UpdateManager.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateManager.java#L560)、[UpdateInstaller.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateInstaller.java#L118-L125)、[UpdateInstaller.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateInstaller.java#L131-L169)
**触发路径**：在弱网或剩余存储较紧的手机（例如剩 60 MiB 空间下载 30 MiB 更新）上下载多文件热更新，下完 25 MiB 后某个文件超时报错，点“重试”。
**根因**：`retryAfterFailure()` 直接复用初次检查算出来的旧计划 `candidate.plan`，不重新扫描临时目录已下好的文件。`requireSpace` 仍按总体积 30 MiB 重新要求 53.5 MiB 可用空间，但刚才落盘的 25 MiB 已经把剩余空间占掉只剩 35 MiB，直接报错。即使空间够用，`downloadEntry` 也只认 `.part` 续传文件，不检查已经改名落盘的完整文件，导致之前下完的全部文件从 0 字节重新下载。
**玩家影响**：弱网下每次点重试都从头重下浪费流量且反复失败；中等剩余空间的手机一次断网重试就会永久卡死在“剩余空间不足”，除非强杀重开。
**验证依据**：源码核实。`downloadEntry` 从未校验 `finalFile` 的大小或指纹，`plan.downloadBytes` 为不可变初始总量。

我的意见：修复

#### P1-34. Android 点“立即重启”切版本时存在竞态，旧浏览器迟到的 `boot-ok` 会提前提交新版本并把不可取消的“正在启动…”弹窗永久卡死
**定位**：[UpdateManager.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateManager.java#L682-L705)、[UpdateManager.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateManager.java#L736-L760)、[AssetContentServer.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/AssetContentServer.java#L88-L91)、[MainActivity.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/MainActivity.java#L429-L435)
**触发路径**：较慢手机刚冷启动，旧浏览器标题页还在加载中，后台同时发现一个极小热更新弹窗。玩家迅速点“立即更新”再点“立即重启”。在后台线程切换完目录快照、主线程还没关掉旧浏览器的窗口内，旧浏览器刚好加载完标题页上报 `/__native/boot-ok`。
**根因**：`applyReadyBlocking()` 在重建浏览器之前就把 `pendingBoot` 设成了 `true`，而 `markBootOk()` 不校验版本号或浏览器代数。旧浏览器的上报提前消耗掉 `pendingBoot`、删掉了回退用的上一版本 `previous` 并提前发了提交回调（此时启动弹窗还没弹）。随后 `onUpdateApplied()` 无条件弹出不可取消的“正在启动…”弹窗。之后新浏览器真的启动完成上报时，`pendingBoot` 早已是 `false`，弹窗既不会被提交关闭，90 秒看门狗看到不在启动期也不处理。
**玩家影响**：新版本没跑就被跳过验证、回退点被删，同时不可取消的“正在启动…”弹窗永久锁死画面，只能强杀应用。
**验证依据**：源码核实。按 `applyReadyBlocking` -> `/__native/boot-ok` -> `onUpdateApplied` 顺序逐行核对确认闭环。

我的意见：修复

---

## P2 级问题（边缘逻辑缺陷、内存或存储泄漏、交互瑕疵，共 23 项）

### 剧情投影与 GM / 挑战模式（4 项）

1. **跨图剧情转场丢弃待删敌人记录，`event-89` 要求清除的 6 只怪进图后仍存活**
   [world-story-projection.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-story-projection.ts#L370-L386)、[world-entry.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-entry.ts#L421-L443)。`event-87` 连播 `event-89` 在旧图上写下清除 `secret-sanctum-1-86626b1e` 全部 6 只 `enemy-cursed-creature-2` 的命令，转场分支重启新图后直接返回，新图挂载怪物表时从未消费 `pendingEnemyRemovals`，6 只怪全活且待删记录滞留进存档。实测复现确认。

   我的意见：修复

2. **跨图单次移除角色写成旧进图序号，切图立刻把离场 NPC 刷回来（`event-42`、`event-233`）**
   [story-world.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/story-world.ts#L249-L267)、[story-world.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/story-world.ts#L287-L298)。`case 'remove-character'`（`all: false`）漏加跨图 `+1` 偏移，随后的 `travel` 把 `mapVisit` 加 1 并清掉所有旧序号缺席标记，导致 `event-42` 的赏金猎人杜伊与 `event-233` 战场的合成器刚到图就重新冒出来。实测复现确认。

   我的意见：修复

3. **GM 跳转「修复次元之门」（`quest-154`）落地到无入口过场图，在穿越确认选“否”后金色 `?` 次元之门点击毫无反应**
   [quest-jump.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/debug/quest-jump.ts#L111-L118)、[quest-jump.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/debug/quest-jump.ts#L329-L336)、[session-quests.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/session-quests.ts#L309-L360)。跳转解析优先选了仅作过场舞台的 `leap-gate-district-a474941a`，交完 `quest-154` 若在穿越确认选“否”，接下的 `quest-165`（第 3 章选择地）图标不按地图过滤仍亮金色 `?`，但对应交互事件 `event-189` 限定在另一张同名图 `leap-gate-district-1da2f793`，玩家点面前的门毫无反应。实测复现确认。

   我的意见：修复

4. **挑战模式中菜单仍显示“读取存档”，点完确认弹窗后静默无任何反应**
   [system-page.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/system-page.ts#L23)、[save-page.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/save-page.ts#L228-L248)、[session-handover.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/session-handover.ts#L252)。`resumeSavedSlot` 遇到 `app.pressureMode` 直接空返回而不抛错，导致玩家选完槽点完确认，弹窗关掉却什么都没发生也没有提示。源码核实。

   我的意见：这个模式不管，后续会重做

### 战斗与 AI（2 项）

5. **阵亡队友未从仇恨账本清除，后续嘲讽会按死人残留仇恨的 120% 虚高拉升**
   [world-combat-defeat.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat-defeat.ts#L235-L288)、[combat-threat-system.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/combat-threat-system.ts#L113-L118)。`memberDefeated` 漏调 `host.threat.removeActor(id)`，且 `taunt` 取队友最高仇恨时不筛除已阵亡角色。坦克攒高仇恨倒地后，其他队友或召唤物嘲讽会把仇恨抬到死去坦克的 120%，打乱仇恨交接。实测复现确认。

   我的意见：修复

6. **召唤物选点与创建对剧情禁区的参照坐标不一致，会导致扣蓝、进冷却、毁掉旧召唤物却什么都不生成**
   [world-combat-enemies.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat-enemies.ts#L408)、[world-combat-enemies.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-combat-enemies.ts#L424-L457)。当召唤师站在可重复剧情区域内而玩家切换操控区域外队友时，寻点按施法者坐标放行该区域，但创建时未传施法者坐标而默认按当前操控角色坐标禁止该区域，导致创建返回空值；此前已经销毁了旧召唤物，末尾还返回 `true` 照常扣蓝算冷却。源码核实及全图可重复区域扫描确认（21 处）。

   我的意见：修复

### 物品与经济（4 项）

7. **强化页可直接净化“已装备”的混沌装备，永久越级穿戴满属性武器防具**
   [bag.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/bag.ts#L473-L482)、[bag.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/bag.ts#L551)。穿戴带降级词条的高级混沌装后直接净化，代码不校验净化后的穿戴等级也不自动卸下，可把高出 5 到 8 级且抹掉负面惩罚的满属性装备一直穿在身上。实测复现确认。

   我的意见：修复

8. **主角阵亡由队友喝混沌泉水摇出技能点时，不发技能点却照常提示“战斗技巧大幅提高”并抽干泉水**
   [world-interactions.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-interactions.ts#L356-L374)、[springs.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/springs.ts#L87-L95)。`grantSpringSkillPoint` 在主角阵亡时返回空数组不加点，但调用方忽略返回值照常弹成功提示并标记泉水耗尽。实测复现确认。

   我的意见：修复

9. **合成面板配方列表直接显示裸铜币数字，与详情页的金银铜换算格式不一致**
   [crafting-panel.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/panels/crafting-panel.ts#L210)、[crafting-panel.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/panels/crafting-panel.ts#L232)。高级宝石、顶级宝石、混沌宝石在左侧列表分别显示无单位的 `360`、`1500`、`6000`，点进去详情才显示 `3银60铜`、`15银`、`60银`。实测复现确认。

   我的意见：修复

10. **未实现用途的“潜力提升卷轴”和“经验增幅卷轴”仍在 1–11 级精英/Boss 掉落表里正常产出，且允许绑上战斗快捷栏**
    [drops.json](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/public/content/drops.json)、[items.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/domain/items.ts#L171-L196)、[bag-page.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/bag-page.ts#L414-L421)。这两种卷轴售价为 0 卖不掉、背包里“使用”已禁用，但“快捷键”按钮漏了可用性判断，绑上屏幕快捷槽后显示亮起可用，点下去只报「此物品的用途尚未实现，暂不能使用」。实测复现确认。

    我的意见：删除这两个道具

### 界面与输入（3 项）

11. **存档改名与修改云密码弹窗在输入框失焦后按 `Esc` 失效**
    [text-prompt.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/text-prompt.ts#L66-L72)、[password-change-prompt.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/password-change-prompt.ts#L78-L83)、[title-menu-controller.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/title-menu-controller.ts#L253)、[story-ui-input.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/story-ui-input.ts#L188)。两个弹窗只把 `Esc` 绑在输入框本身而非全局文档，玩家点一下弹窗空白处失焦后，外层键盘路由直接吞掉 `Esc`，只能拿鼠标点取消。实测复现确认。

    我的意见：修复

12. **自定义按键布局先放大按钮再拖动，拖拽中丢失放大倍数导致按钮拖出屏幕外、松手突然弹回**
    [control-layout-editor.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/panels/control-layout-editor.ts#L289-L306)。移动回调覆盖位置时没带原本的 `scale`，把当前布局算回 1 倍尺寸，2 倍大的按钮能拖出屏外近 80 像素，松手落盘时又保留原放大倍数瞬间弹回屏内。实测复现确认。

    我的意见：修复

13. **背包批量丢弃弹窗中，“全部”按钮盖住“增加数量（+）”右缘 10 像素**
    [bag-page.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/bag-page.ts#L551-L553)、[shop-layout.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/shop-layout.ts#L34)。`增加数量` 横跨 `225` 到 `305`，`全部` 从 `295` 开始并在后面绘制，点到 `+` 按钮最右侧 10 像素会直接把丢弃数量拉满整组。实测复现确认。

    我的意见：修复

### 本地存档、云存档与状态上报（3 项）

14. **系统页“上报当前状态”没有请求超时，网络卡死时按钮长时间锁死且无提示**
    [status-report.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/status-report.ts#L154-L166)、[system-page.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/system-page.ts#L39-L58)。对比诊断队列 8 秒超时与云存档 12 秒超时，`defaultStatusReportSend` 裸调 `fetch` 无超时中断，弱网或半开连接下点按钮既无“正在上报”提示也长时间不再响应。源码核实。

    我的意见：修复，要能显示真实上报结果

15. **多标签页下旧令牌遇 401 会清掉另一标签页的新登录态；多槽上传中途被顶掉后汇总文案会被冲掉**
    [cloud-save.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/cloud-save.ts#L258)、[cloud-save.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/application/cloud-save.ts#L320-L322)、[title-cloud-controller.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/title-cloud-controller.ts#L449-L464)。旧标签页只在构造时读过一次 `localStorage`，拿过期令牌遇 401 时不比对当前存储内容就直接整条删掉，误清其他标签页刚改密或刷新好的登录态。多槽上传成功 1 个后遇 401 被踢下线，回调不查是否仍在线又发一次无令牌查询，把“上传成功 1 个，1 个失败”的精确结果覆盖成通用掉线文案。实测复现确认。

    我的意见：修复

16. **标题页删档或改名写 IndexedDB 失败时完全静默，没有任何失败提示**
    [title-menu-controller.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/title-menu-controller.ts#L556-L600)。游戏内 `SavePage` 失败会弹提示，但标题页的删除和改名失败只打控制台警告并重绘原列表，玩家确认后发现毫无变化也不知原因。源码核实。

    我的意见：修复

### 渲染、资源回收与引擎缺陷（5 项）

17. **Phaser 4.2.1 引擎自身缺陷导致命中特效池每打一次怪就泄漏一个敌人容器直到换图**
    [effects.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/rendering/effects.ts#L193-L195)、[combat-feedback.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/rendering/combat-feedback.ts#L238-L239)、[Container.js](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/node_modules/phaser/src/gameobjects/container/Container.js#L431-L461)。Phaser 4.2.1 的 `Container.addHandler` 监听的是 `this.onChildDestroyed`，但 `removeHandler` 写错成解绑 `this.remove`。每次对象池回收挂在敌人身上的命中特效，死怪容器引用都永久留在特效监听列表里，长时间单图刷怪或挑战模式会持续吃内存。实测复现 100 次命中直接泄漏 100 个监听器。

    我的意见：修复，这个你去打补丁并明显记录下来

18. **点击敌人的命中判定框忽略朝东水平镜像 `clip.mirrorX`，55 个敌人朝东时有 10 像素以上身位点不中**
    [combat-status-visuals.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/rendering/combat-status-visuals.ts#L19-L37)、[characters.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/rendering/characters.ts#L185)。渲染层遇到 `mirrorX` 会翻转水平锚点，但 `enemyTapRect` 未翻转。扫描全部 549 个战斗敌人，383 个存在朝东外露像素，牛头人变种漏 21 像素（29.6%），僵尸囚犯漏 16 像素（32.0%），点中这些可见部位会被当成点空地。内容扫描实测确认。

    我的意见：修复

19. **换装贴图池 `OutfitPool.textureBytes` 遇到延迟释放时永远不减账，幽灵字节最终挤爆 64 MiB 缓存上限**
    [outfit-pool.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/rendering/outfit-pool.ts#L169-L175)、[outfit-pool.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/rendering/outfit-pool.ts#L279-L286)、[world-outfits.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/world-outfits.ts#L211-L218)。换装时先激活新外观释放旧外观、后切换可见精灵贴图，旧贴图必然进入帧尾延迟回收，`textureBytes` 因此不删记录且 `clear()` 也不清空，长局频繁换装后幽灵账目顶满 64 MiB，此后每个新外观都会被立刻淘汰重绘。实测复现确认。

    我的意见：修复

20. **挑战模式内切换职业中止旧请求时，顺带把所有常驻界面与图标图集租约全部释放且不重新预热**
    [pressure-lifecycle.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/pressure-lifecycle.ts#L99-L116)、[ui-asset-host.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/ui/ui-asset-host.ts#L24-L53)。切职业调用 `stopCurrentWork()` 触发原 `modeRequest` 中止，释放掉全部常驻界面资源，却未再次调 `prepareMenuCore`。弱网或离线状态下切职业后开背包、技能或获 Buff 会白块重下或失败。实测复现确认。

    我的意见：不管这个模式，后续重做

21. **多幕剧情过场（共 112 段）在第 2 幕起重置了移动插值器却未清物理帧余量，高刷屏角色走路出现 60 Hz 抖动**
    [story-stage-scene.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/scenes/story-stage-scene.ts#L209)、[movement-interpolation.ts](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/src/rendering/movement-interpolation.ts#L17-L75)。同一舞台场景切到第 2 幕后，新建的 `MovementWorld` 余量从 0 起步，但 `physics.world._elapsed` 还留着第 1 幕的尾数，导致 90/120/144 Hz 屏幕上插值系数被钳成 0 丢失平滑补帧。实测复现确认。

    我的意见：修复

### Android 壳（2 项）

22. **Android 热更新跳过、取消或覆盖安装留下的临时目录 `staging/<buildId>` 永远不清理，永久占空间并借硬链接锁死旧版磁盘块**
    [UpdateInstaller.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateInstaller.java#L62-L113)、[UpdateState.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateState.java#L307-L326)、[UpdateManager.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/UpdateManager.java#L675-L678)。每次检查更新都会提前建临时目录并硬链接当前版本文件，但全套清理代码只清 `builds` 不遍历 `staging`，跳过的版本和覆盖安装废弃的临时文件会一直留在手机里，硬链接还会阻止旧版本磁盘空间释放。源码核实。

    我的意见：修复

23. **Android 原生诊断上报把 HTTP 400/413 吞成布尔值并跳过单条隔离，遇到拒收记录会每 2 秒无限死循环重试**
    [Diagnostics.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/Diagnostics.java#L32-L59)、[AssetContentServer.java](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/android/app/src/main/java/io/github/sunflower9264/inoita/AssetContentServer.java#L99-L104)、[diagnostics.js](file:///home/sunflower/workspace/gameworkspace/inoita-game-v2/public/diagnostics.js#L573-L623)。Android 通道不透传状态码，同时 `Diagnostics.java` 按 UTF-16 字符数而非 UTF-8 字节数检查 64 KiB 限额，且 `diagnostics.js` 在原生桥分支固定每次发 3 条不走 400/413 退避与毒记录丢弃逻辑。一旦队首出现被拒日志，队列就会每 2 秒重试一次耗电耗流量，并堵死后面全部上报。源码核实。

    我的意见：修复

---

## 本次排查确认稳固的重点区域

以下重点高风险区域经实测和源码核对未发现真实可触发缺陷：Android 热更新的 ECDSA P-256 签名与指纹校验和构建工具逐字节一致；静态服务与 Android 内置服务的路径穿越和点文件拦截严密；状态上报摘要不泄漏账号、密码、令牌与存档正文；所有 416 张地图未发现出口直落不可通行格或双向瞬移死循环；全部 175 个任务道具均受保护无法被误卖或误丢导致主线软锁；飞弹步进逻辑经随机压力探测无除零与越界异常。
