---
type: subsystem
title: 本地存档、检查点与云存档服务
updated: 2026-12-03
sources:
  - src/domain/save-game.ts
  - src/domain/enemy-roster.ts
  - src/domain/scene-snapshot.ts
  - src/domain/session-checkpoint.ts
  - src/domain/cloud-save.ts
  - src/session-lifecycle.ts
  - src/session-handover.ts
  - src/application/save-storage.ts
  - src/application/browser-lifecycle.ts
  - src/application/saved-game.ts
  - src/application/saved-game-loader.ts
  - src/application/auto-save.ts
  - src/application/session-auto-save.ts
  - src/application/cloud-save.ts
  - src/application/cloud-save-sync.ts
  - src/scenes/world-combat-snapshot.ts
  - src/ui/save-page.ts
  - tools/cloud-save-store.ts
  - tools/cloud-save-service.ts
  - tools/cloud-save-migrate.ts
  - tests/save-game.test.ts
  - tests/saved-game.test.ts
  - tests/save-page.test.ts
  - tests/checkpoint.test.ts
  - tests/checkpoint-rewrite.test.ts
  - tests/save-storage-idb.test.ts
  - tests/cloud-save-service.test.ts
  - tests/cloud-save-sync.test.ts
  - tests/cloud-save-migrate.test.ts
related:
  - architecture.md
  - story-and-quests.md
  - deployment-and-endpoints.md
  - patches.md
---

# 本地存档、检查点与云存档服务

存档系统严格区分三类数据：**内存检查点**（本局死亡/重试恢复）、**本机 IndexedDB 持久存档槽**（10 个手动槽 + 1 个自动槽）以及**旁路云存档服务**（`/__cloud`）。

## 1. 格式 1 契约与不兼容旧档政策

- **外层结构（`src/domain/save-game.ts`）**：存档记录为 `{ format, summary, session, world }`，当前 `SAVE_FORMAT = 1`：
  - **场景演员身份形状**：`world.scene` 与 `session.runtime.runs[].stage.scene/scenes[]` 的演员直接存 `ref`（可选 `placement`）。旧形状（`worldEntityId`/`memberId`/`enemyKey`）在云存档里由 `npm run cloud:migrate -- --data-dir .cloud-save` 追加新字段并保留旧字段，切换期新旧客户端都能读；未迁移且缺少 `ref` 的快照，读档校验直接判为不可读。
  - **云存档迁移**：迁移脚本先备份 `saves/`，再为每个演员补 `ref`/`placement`、补缺失的 `authority`、重算 `bytes`，并用新读档校验器逐场景验收；格式号保持 1，可重复执行。
  - 首次发行初始槽位全空，本地与云端统一读写格式 1；比 1 更早的记录按空槽（EMPTY）显示，更新或结构损坏的格式在绘制 `EMPTY` 底图的同时**叠画槽位标题与具体不可读原因**（如版本号过新或 JSON 损坏，不可仅显示无字空槽图；内部详细领域校验句仅写入 `load-validation-failed` 诊断，给玩家统一提示“游戏存档出错”）。
  - **正式版升格式不写迁移**：已有正式存档后，一旦存档结构、内容恢复引用或校验口径发生变更，直接将 `SAVE_FORMAT` 加一；旧格式不再读取，不维护迁移链或旧档兼容分支（上线后同格式内的已知坏状态修补按 [补丁管理](patches.md) 的存档修补标准管理）。
  - **敌人名册坐标语义**：`world.world.roster.enemies[].x/y` 与 `world.scene.visit.roster.enemies[].x/y` 是捕获瞬间的场上坐标，恢复时作为敌人落位点；运行期名册只持有 `spawn` 落位点。该语义不改变格式 1 的 JSON 形状。
- **有效存档前提与体积裁剪**：
  - 仅在队伍至少有一人存活时允许写存档与检查点；读档遇到全灭存档、已删除任务/事件引用或散装剧情专属装备时直接拒绝。
  - **持久快照剥离可重建外观**：仅运行中的剧情舞台快照保留演员 `appearance` 引用（`StoryRuntimeSnapshot` v2）；写盘存档（`captureSaveWorld`）与内存检查点（`captureCheckpoint`）统一采用 `capturePersistentState()` + `captureStoryWorld(false)`（`StoryRuntimeSnapshot` v3），剥离主角、伙伴、怪物和地图实体的可重建外观，读档或回检查点重建场景时由衣柜与 `world.actors` 重新解析。
  - `summary` 在保存时即展开职业名、地图名、等级、立绘路径、`savedAt`、手动槽名（仅保留中英文与数字，覆盖保存沿用原槽名）以及可选游戏画面缩略图（Phaser 画布 `postrender` 硬件缩放后 `toBlob` 异步编码 JPEG data URL，同局共享 `game-thumbnail.ts`，DOM 菜单不入镜），标题页无需加载世界目录即可渲染槽位列表。

## 2. 本机 `IndexedDB` 镜像存储、检查点与自动存档

- **11 个槽位与 `IndexedDbSaveStorage`（`src/application/save-storage.ts`）**：
  - 10 个手动槽为 `inotia4.story.v1.slot0..9`（可读、可覆盖、可删除、可改名），唯一自动槽为 `inotia4.story.v1.auto`（固定在**读档列表与游戏内手动存档页首行**；手动存档页仅作只读展示，不可覆盖、删除或改名）。
  - 存储采用**内存同步镜像 + IndexedDB 异步事务落盘**（建库打开超时 **8 秒**，超时或禁用 IndexedDB 时自动降级读写 **`localStorage`**；若 `localStorage` 也不可用，写入/删除直接抛 `'当前环境不支持本地存档'`）。读写事务均设 **10 秒超时**防挂起死锁；遭遇后台挂起引起的连接断开（`InvalidStateError`、`UnknownError`、`AbortError`、`TransactionInactiveError` 或事务超时，排除磁盘配额/数据错误）时自动关闭旧句柄并重连重试 1 次（记录 `save-storage-reconnect`）。标题页启动时并行等待 `saves.ready()` 完成预热及旧版 `localStorage` 存档一次性搬迁清理（补丁 S-002）；运行期通过同源 `BroadcastChannel`（`inotia4-saves-sync:<dbName>`）及前台恢复、打开存/读档页、读档前与云备份/恢复前的 `saves.refresh()` 拉齐跨标签页镜像（保留搬迁失败留在 `localStorage` 的未搬迁旧档、跳过仍在途的本地写入键，并通过 `saves.subscribe()` 触发已打开的标题存档槽页与游戏内存/读档页自动重绘）。
  - **手动存档确认即承诺（`src/ui/save-page.ts`、`src/application/browser-lifecycle.ts`）**：手动保存、删除、改名与云端恢复均等待 `saves.flush()` 落盘确认后才更新成功状态。手动存档在玩家点击空槽或确认覆盖后即登记待提交记录：等待下一帧缩略图及落盘期间屏蔽 `Esc` 关菜单；若期间触发关页、切页、切后台或 `pagehide` 退出，优先以 `latestSaveThumbnail` 兜底立即进入落盘队列（先于自动存档冲刷），菜单关闭后的落盘结果经 `GameUI.showInstant` 如实反馈并同步刷新当前槽位与安全检查点，全程写入 `save`（`mode: 'manual'`）/ `save-error` 诊断日志。
- **内存安全检查点 vs 自动存档合并去抖**：
  - **检查点（`session-checkpoint.ts`、`saved-game.ts`、`session-lifecycle.ts`）**：
    - 仅存于当次运行内存，附带 `CheckpointSummary`（地图名与记录时刻，供阵亡面板与确认弹窗展示），与持久存档共用 v3 快照格式并统一走 `WorldScene.captureCheckpoint()` 守卫入口；捕获前先调 `settleForSave()` 冲刷待结算死亡单。
    - **安全门控与记录时机**：严禁在压测模式、调试跳转事务（`storyJumpActive`）、场景或战斗结构未就绪（`canCaptureCheckpointSnapshot`）、演出舞台/运行中剧情、本图挂起等待遭遇（`hasWaitingEncounterOnMap`）、全队阵亡或交战活跃期覆盖检查点（其中手动存档页持 `story-menu` 锁时仍允许 `manual-save` 刷新，而帧循环里的补抓与定时巡检额外要求 `canControl`）。常规新图落地立即先抓安全入口点（待触发 `map-entry` 剧情的地图除外，保留进图前检查点防软锁）；剧情播完或神官/旅店/非演出任务推进解完锁后、拔出远古武器后、手动存档成功后均尝试刷新；探索期间每隔 60 秒且脱战安全健康（无仇恨、主控血量 ≥ 50%、存活全员无有害持续伤害或硬控）且关键进度有变化时自动前推检查点。
    - **原子重建恢复**：全队阵亡选择「返回检查点」走 `session-lifecycle.ts` 的 `restoreCheckpoint` + `prepareCheckpointGame`，与读档共用「隔离候选会话校验与预加载目标地图 → 停止旧舞台/世界场景 → 洁净重建 `WorldScene`」流水线；成功切换时保留当前检查点、`saveSlot` 与同职业常驻战斗/地图资源缓存，通过 `mergePreservedCheckpointProgress` 保留已拔出的远古武器且不触发 `autoSave`，中途失败或取消不污染原局。
  - **自动存档（`auto-save.ts`、`session-auto-save.ts`）**：在进新图、剧情事件播完（世界投影后）、任务接取/完成及每 5 分钟定时触发，在 **1.2 秒窗口内合并去抖**（两次写入至少间隔 2 秒），并通过子系统版本号复用未变部分的深拷贝（`captureStateWith(..., true)`）。**战斗交战期（`WorldScene.inCombat`：仇恨在身、动作/弹道/死亡结算未完或敌我追击出手中）**、演出、菜单锁定、调试跳转事务期间或进图加载页未收起时禁止写入（常规自动存档与在途异步截图推迟至脱战解锁后重抓，切后台 `flushForBackground` 在交战期同样不抢写；内存安全检查点不受此自动存档门控影响）；**常规脱战态走 `writeAsync` 等一帧异步缩略图编码，脱战态页面切后台触发 `flushForBackground` 时跳过去抖与截图等待，沿用本局最近截图同步写盘**，并用写入代次守卫防止早先挂起的异步截图反向覆盖新进度。

## 3. 旁路云存档协议、鉴权与安全边界（`/__cloud`）

云存档完全旁路化：客户端构造不发网络请求，仅在玩家进入「开始游戏 → 存档槽 → 云存档」面板、登录或点击上传/下载时请求（12 秒超时，离开云页立即 `abort`，网络/5xx/429 错误绝不清本地 token，仅鉴权 401 清 token；云服务不可达或 503 只在云页状态行提示，不影响离线游玩）。

- **账号、密码与单会话续期链（`domain/cloud-save.ts`、`tools/cloud-save-store.ts`）**：
  - 账号 3–24 码点（字母/数字/下划线/汉字，NFKC 归一化且大小写不敏感）；密码 6–64 码点且不超过 `512` UTF-8 字节（区分大小写，无找回渠道，改密需验当前密码）。
  - 密码采用 `scrypt`（`N=32768, r=8, p=1, maxmem=64 MiB`，最多并发 2 个，不存在账号同样跑 dummy scrypt 防枚举时序差）+ `timingSafeEqual`；连续输错 **3 次锁定 15 分钟**（锁状态落盘，重启不重置，且输错密码不踢掉已登录设备）。
  - **单有效会话 + 30/90 天续期链**：每账号只保留 1 个有效随机 32 字节 token（服务端仅存 SHA-256 哈希）；新设备登录或改密会使旧 token 立即失效。单次 token 有效期 **30 天**；玩家打开云页且剩余不足 **7 天**时懒触发 `POST /__cloud/refresh` 换发新 token，但整条登录链最长 **90 天**封顶，到期必须重新登录。
- **HTTP 接口与配额（`tools/cloud-save-service.ts`）**：
  - 路由位于 `/__cloud/{register,login,password,refresh,logout,saves,saves/:slot}`，全部响应 `Cache-Control: no-store`。
  - 限流与配额：按 IP 对 `login`/`password`/`refresh` 共用 10 次/5 分钟限流、对 `register` 限 3 次/小时；账号请求体上限 8 KiB，单槽上限 **2 MiB**，单账号最多 11 槽、总配额 **16 MiB**（nginx 须配 `client_max_body_size 4m`）。
  - 数据落盘于项目根 `.cloud-save/`（开发服为 `.cloud-save-dev/`，Vite `server.fs.deny` 屏蔽访问）：含 `accounts/`、`saves/` 与 `sessions.json`，权限 `0700/0600`，同目录临时文件 + `rename` 原子写入，整目录可直接冷备恢复（不支持多进程并发写同一目录）。
- **逐槽安全恢复（`application/cloud-save-sync.ts`）**：点击「下载云存档」确认覆盖后，每个云端槽位都必须先走正式读档候选准备（校验格式、会话不变量并成功预加载目标地图），通过后才覆盖本机同号槽；单槽损坏保留本机原档并继续处理其余槽位。
