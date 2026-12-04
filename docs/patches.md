---
type: governance
title: 长期补丁管理、Phaser 4.2.1 引擎坑与 Bug Done 清单
updated: 2026-12-04
sources:
  - tools/patch-phaser.ts
  - tests/phaser-container.test.ts
  - tools/validate-content.ts
  - src/domain/save-game.ts
  - src/domain/session.ts
  - src/application/save-storage.ts
  - src/application/game-timing.ts
  - src/application/game-audio.ts
  - src/application/browser-lifecycle.ts
  - src/rendering/weather-textures.ts
  - src/ui/dom/dom-ui.ts
  - public/content/campaign.json
  - tests/phaser-framebuffer.test.ts
  - tests/weather.test.ts
  - tests/waiting-encounter-settlement.test.ts
  - tests/save-storage-idb.test.ts
  - tests/movement-world.test.ts
related:
  - architecture.md
  - ui-and-rendering.md
  - save-and-cloud.md
  - audio-and-assets.md
  - android-and-update.md
---

# 长期补丁管理、Phaser 4.2.1 引擎坑与 Bug Done 清单

本文件记录 **Active / 待处理长期补丁**、**Phaser 4.2.1 已知引擎坑速查** 与日常缺陷处置规矩。补丁达到退役条件时，在同一提交内一并删除修补代码、专项测试与本表对应条目；Git 提交历史即为归档记录，仓库内不保留“已废弃”墓碑。

## 1. 补丁分类与准入规矩

| 类型 | 典型例子 | 必须做到 | 退役结束条件 |
|---|---|---|---|
| **运行时 / 上游补丁** | `tools/patch-phaser.ts`、引擎 API 绕过 | 锁定上游包版本、记录上游 PR 或源码位置、幂等应用或严格核验、专项单测、登记本表 | 上游发版包含修复并完成引擎升级后 |
| **存档修补** | 已上线当前格式的已知坏状态 | 只检测并修当前格式的已知坏状态；最小动作、幂等、写单条 `save-repaired-*` 诊断、复现 fixture；不扩成迁移链 | 兼容窗口结束且线上不再出现该诊断后 |
| **内容 / 数据待核项** | 剧情走位坐标、掉落表偏差 | 直接修正 `public/content/`，跑 `validate:content` 与剧情回归；禁止用运行时代码兜底掩盖内容错误 | 根因内容核对修正后 |
| **普通 Bug** | 日常功能与交互修复 | 一问题一提交；先复现/写失败用例；修根因；清死代码与临时日志 | 修复提交合入即结束（不进本表） |

## 2. Active / 待处理补丁台账

| ID | 类型 | 作用范围 | 落地位置 | 根因 / 上游参考 | 应用与自动化验证 | 退役条件 | 状态 | 最近复核 |
|---|---|---|---|---|---|---|---|---|
| **P-001** | 运行时/上游 | Phaser 4.2.1 动态缓冲区重分配 + 帧缓冲构造失败显存清理 | `tools/patch-phaser.ts` | 安卓战斗掉帧采用上游 [Phaser PR #7420](https://github.com/phaserjs/phaser/pull/7420)（偏移 0 上传改 `bufferData` 弃旧缓冲，局部更新仍走 `bufferSubData`）；同脚本补 `WebGLFramebufferWrapper` 抛错前释放颜色纹理与缓冲 | `postinstall` / `predev` / `prebuild` 自动幂等执行；`tests/phaser-framebuffer.test.ts`；升级 Phaser 时先核对锚点 | 升级至已合入修复的 Phaser 版本后 | active | 2026-12-02 |
| **P-002** | 运行时/绕过 | Phaser 4.2.1 `WebGLRenderer.addBlendMode` 返回值 off-by-one 绕过 | `src/rendering/weather-textures.ts` | `WebGLRenderer.addBlendMode` 压入新混合模式后返回 `index - 1`，直接采用返回值会误命中前一个混合模式 | `resolveColorDodgeBlendMode` 取 `blendModes.length - 1` 并严格核验 `func` 与 `equation`（缓存命中时复核）；`tests/weather.test.ts` | 升级至修复 `addBlendMode` 返回值的 Phaser 版本后简化回退分支 | active | 2026-11-30 |
| **P-003** | 运行时/上游 | Phaser 4.2.1 `ImageFile.onProcess` 上传 WebGL 前调用 `HTMLImageElement.decode()` 后台异步解码 | `tools/patch-phaser.ts` | iOS WebKit 在 `img.onload` 时仅解析头部未解压像素，`addToCache` 调 `gl.texImage2D` 迫使主线程同步解压 PNG / `2048×2048` 无损 WebP 图集导致跑图与预载掉帧 | `postinstall` / `predev` / `prebuild` 自动幂等执行（`decode()` 落定后再 `revokeObjectURL` 与 `onProcessComplete`）；`tests/phaser-framebuffer.test.ts` | 升级至原生支持 `img.decode()` 或 `createImageBitmap` 预解码的 Phaser 版本后 | active | 2026-12-02 |
| **P-004** | 运行时/上游 | Phaser 4.2.1 `Container.removeHandler` 解绑错误的销毁监听 | `tools/patch-phaser.ts` | `addHandler` 用 `once(Events.DESTROY, this.onChildDestroyed, this)` 注册，`removeHandler` 却解绑 `Container` 自己的 `remove` 方法，与注册的 `onChildDestroyed` 不匹配；对象池回收挂在敌人身上的命中特效时，死怪容器引用会永久留在监听列表里 | `postinstall` / `predev` / `prebuild` 自动幂等执行（改用 `off(Events.DESTROY, this.onChildDestroyed, this)`）；`tests/phaser-container.test.ts` 断言移除后 `listenerCount` 为 0，且重复执行脚本 bundle 不变 | 升级至修复 `Container.removeHandler` 的 Phaser 版本后 | active | 2026-12-04 |
| **C-001** | 内容/数据 | `event-145` / `event-341` / `event-342` 固定走位落点待核 | `public/content/campaign.json` | 目标格受阻时演出已按实际地图就近可站点落位，但剧本原始预期站位仍待人工核对 | `npm run validate:content`、`tests/movement-world.test.ts` 及剧情测试 | 三处剧本坐标核对修正后 | active | 2026-11-17 |
| **S-001** | 存档修补 | 读档结清已被后续战斗剧情接管的残留 `waiting` 遭遇 | `src/domain/save-game.ts`、`src/domain/session.ts` | 旧版 `waitEncounter` 在 `health-below-30:` / `defeat:` 或击杀切图后未结清，导致 `hasWaitingStoryRun` 常真 | `restoreSaveGame` 幂等调 `repairSupersededWaitingEncounters` 并记 `save-repaired-waiting-encounters`；`tests/waiting-encounter-settlement.test.ts` | 兼容窗口结束、线上不再出现该诊断后删除读档修补入口（保留运行时实时结清） | active | 2026-11-28 |
| **S-002** | 存档修补 | 启动时将 `localStorage` 旧键 `inotia4.story.v1.*` 搬迁至 `IndexedDB` 并清理 | `src/application/save-storage.ts` | 旧版将 11 个存档槽存于 `localStorage` 触顶浏览器 5 MiB 配额 | `saves.ready()` 比较 `savedAt` 搬入 IndexedDB 后删旧键并记 `save-storage-migrated`；`tests/save-storage-idb.test.ts` | 兼容窗口结束、线上不再出现 `save-storage-migrated` 后删除搬迁分支 | active | 2026-11-28 |

## 3. Phaser 4.2.1 已知行为陷阱速查（开发避坑与升级复核）

以下并非需要改动引擎源码的缺陷，而是开发新渲染/音频/输入特性时极易踩中的 Phaser 4.2.1 行为边界；升级 Phaser 时一并复核：

| 现象 / 陷阱 | 规避方式 | 权威源码锚点 |
|---|---|---|
| 图集帧名缺失时不抛错，**静默退回该页第一帧**显示成错图 | 内容构建与校验逐帧核对图集帧存在性，禁止跳过校验自拼帧名 | `tools/validate-content.ts` |
| 60 Hz 屏设置 `fps.limit = 60` 踩入步进临界区，帧率掉至 ~34 FPS | 60 档仅在 `refreshHz >= 72 Hz` 高刷屏上传 `60`，其余传 `90`；30 档在 `refreshHz - chosen <= 2 Hz` 时交由 vsync（`0`） | `src/application/frame-pacing.ts`、`src/application/game-timing.ts` |
| 移动端弹出系统软键盘触发窗口 `blur` 误停声音；iOS 上 Phaser 默认 `VISIBLE` 监听会异步拒绝 | 关闭 WebAudio `sound.pauseOnBlur`、聚焦输入框时拦截 `onblur`，统一由 `visibilitychange` + 带 `catch` 的 `resetAudioContext` 恢复 | `src/application/browser-lifecycle.ts`、`src/application/game-audio.ts` |
| Phaser 在 `window` 捕获画布外 `mousedown`/`touchstart`，点击 DOM HUD 间隙会穿透到背后地图 | `#ui-hud` 与技能轮盘透明挡板拦截冒泡，禁止裸放无拦截控件区 | `src/ui/dom/dom-ui.ts` |
| Phaser 声音 `stop` 回调中再次调用 `destroy()` 会重入异常 | 声音实例仅在自然播完路径调用 `destroy()`，禁止在 `stop` 监听中销毁 | `src/application/game-audio.ts` |

## 4. 上线后存档修补 7 条标准

1. **只命中已知坏状态**：精确写出任务、事件、遭遇、死亡记录与地图访问组合条件，健康存档与正常通关档零改动。
2. **最小修复动作**：优先清除过期的永久死亡/挂起遭遇让事件可重新触发；仅在击杀已确认且不会重复发奖时才补结算。
3. **严格幂等**：反复存读同一份档不重复发奖、不污染其他字段。
4. **可观测诊断**：每次触发只记一条精简 `save-repaired-...` 诊断，不附全量存档正文。
5. **复现 Fixture**：在测试中先复现坏档卡死，再断言修补后可正常推进且健康档不受影响。
6. **格式号边界**：同结构值级修补留在当前 `SAVE_FORMAT`；结构变更按 [本地存档与云存档](save-and-cloud.md) 升格式号。
7. **到期彻底清理**：兼容窗口结束后整块删除修补分支、测试、诊断与本表行。

## 5. 普通 Bug 的 Done 清单

1. **先复现**：写出失败单测或拿到明确可复现的诊断轨迹。
2. **修根因**：不复制第二套旧实现，不为“以防万一”留无条件兜底分支。
3. **当场打扫干净**：同一提交内删掉临时日志、死代码、注释块与未用导入，不留“已废弃 / 不要用 XXX”墓碑注释。
4. **确需兼容或兜底时**：明确命名、补单测并登记入本表第 2 节及退役条件；否则不进主干。
5. **知识同步**：若改动了模块职责、跨文件契约、命令或内容规则，同步编译进对应 [Wiki 概念页](index.md) / 局部 `AGENTS.md`（需要面向玩家说明时更新 `public/content/changelog.json`），并运行 `npm run lint:wiki`。
6. **最小充分验证**：运行 `npm run typecheck` + 相关单测；涉及内容或素材引用额外跑 `npm run validate:content` / `npm run audit:assets`。
7. **严守验收边界**：不自行启动浏览器自动化，未获指令不主动执行部署或打 APK。
