---
type: subsystem
title: DOM/Phaser 双层界面、衣柜合成与渲染生命周期
updated: 2026-12-06
sources:
  - src/ui/menu-layout.ts
  - src/ui/bag-layout.ts
  - src/ui/bag-page.ts
  - src/domain/inventory.ts
  - src/ui/story-ui.ts
  - src/ui/story-ui-registry.ts
  - src/ui/story-ui-signature.ts
  - src/ui/story-ui-pages.ts
  - src/ui/story-ui-overlays.ts
  - src/ui/story-ui-input.ts
  - src/ui/title-menu-controller.ts
  - src/ui/title-cloud-controller.ts
  - src/ui/title-changelog-view.ts
  - src/ui/panels/shop-panel.ts
  - src/ui/panels/shop-trade-modal.ts
  - src/ui/panels/gm-panel.ts
  - src/ui/panels/gm-panel-quests.ts
  - src/ui/viewport.ts
  - src/ui/portrait-fit.ts
  - src/application/ui-common-assets.ts
  - src/domain/menu-panels.ts
  - src/domain/effect-colors.ts
  - src/ui/instant-message.ts
  - src/ui/dom/surface.ts
  - src/ui/dom/menu-text.ts
  - src/application/input-router.ts
  - src/rendering/phaser-internals.ts
  - src/rendering/story-presenter-actions.ts
  - src/rendering/scene-assets.ts
  - src/rendering/texture-lifecycle.ts
  - src/rendering/appearance-ownership.ts
  - src/domain/wardrobe.ts
  - src/rendering/wardrobe.ts
  - src/rendering/outfit-pool.ts
  - src/rendering/webgl-recovery.ts
  - src/domain/weather.ts
  - src/rendering/weather-textures.ts
  - src/rendering/map-weather.ts
  - tests/dom-surface.test.ts
  - tests/wardrobe.test.ts
  - tests/texture-lifecycle.test.ts
  - tests/weather.test.ts
related:
  - architecture.md
  - audio-and-assets.md
  - story-and-quests.md
  - combat-and-ai.md
---

# DOM/Phaser 双层界面、衣柜合成与渲染生命周期

项目严格按画面职责切分渲染技术栈：**屏幕文字、按钮、菜单面板、HUD、滚动与拖拽全部由 DOM + CSS + SVG 承担**；**地图瓦片、角色纸娃娃、物理镜头、头顶血条、伤害数字与战斗特效由 Phaser 4 承担**。

## 1. 屏幕坐标系、安全区与键盘路由

- **四子层模块级无环切分（`src/ui/`）**：顶层放纯几何布局（`*-layout.ts`）、断行、页面控制器（`BagPage`、`StatusPage`、`SavePage` 等，标题页由 `title-menu-controller.ts` 联合 `title-cloud-controller.ts` 与 `title-changelog-view.ts` 拆解）与 `StoryUI` 协调门面（页面与面板实例归 `StoryUiPageRegistry`、挂载表面归 `StoryUiSurfaces`（均位于 `story-ui-registry.ts`），弹层/提示/滚动登记归 `StoryUiOverlayController`（`story-ui-overlays.ts`），渲染路由与输入分别位于 `story-ui-pages.ts`、`story-ui-input.ts`）；文本测宽统一走 `ui/dom/node.ts` 的 `measureUiTextMetrics`，多色说明写入统一走 `ui/panels/description-text.ts` 的 `appendDescriptionTextSpecs`；通用按钮与边框图集常量统一收拢在 `src/application/ui-common-assets.ts`；`ui/dom/` 提供基础组件与图片引用计数（仅引用 `ui/` 顶层纯视口/字样/几何模块，不反向依赖页面控制器或 `panels/`、`hud/`）；`ui/panels/` 承载纯 DOM 菜单与弹层（如商店弹窗 `shop-trade-modal.ts` 与 GM 任务页 `gm-panel-quests.ts`）；`ui/hud/` 连接世界屏幕控件（`SceneActivity` 随场景暂停/休眠同步显隐）；**仅 `ui/phaser/` 下的 3 个模块（职业背景 `class-selection-view.ts`、菜单动态角色预览 `live-character-preview.ts`、共享画布截图 `game-thumbnail.ts`）允许依赖 Phaser 画布与渲染器实例（其中仅 `class-selection-view.ts` 含值导入 `import Phaser`，其余两文件为 `import type`）**。特调光色盘由 `src/domain/effect-colors.ts` 提供；Phaser 4 未导出内部字段与失效动画帧检测统一收口于 `src/rendering/phaser-internals.ts`。
- **统一 `#game-frame` CSS 坐标与安全区（`ui/viewport.ts`、`ui/menu-layout.ts`）**：
  - Android 壳采用 edge-to-edge 铺满整屏；`readSafeArea()` 仅用于 HUD、侧边按钮、小地图与文字避让（安卓横屏顶部贴顶边，左右与底部留安全边），不改变游戏画布尺寸。
  - `UiSurface` 按 `#game-frame` 可用空间将设计尺寸缩放一次，支持独立横纵视口边距 `layout({ x, y })`；游戏内菜单几何常量收口于 `src/ui/menu-layout.ts`（`1024×624` 主画布、`{ x: 8, y: 2 }` 视口边距、`CONTENT_ORIGIN = { x: 32, y: 108 }`、`960×491` 正文外框、顶部页签与底栏提示坐标），标题页继续使用 `1200×640` 与默认 `SAVE_BOARD_LAYOUT`，`drawNativeMessage` 按表面实际高度自适应居中。背包、合成与商店四列格子统一采用 `INVENTORY_MIN_ROWS = 5`（20 格）下限填满 `383px` 网格视口；右侧详情面板宽取 `BAG_DESCRIPTION_WIDTH = BAG_OUTER_FRAME.width`（`456`），覆盖右侧分类栏并同步显隐分类按钮、高亮与文字。画布采样精度（1× / 2× / 3×，不超过设备像素比）只缩放 Phaser 内部渲染分辨率，1×–3× 下 DOM 界面布局与热区完全一致。菜单里的 Phaser 待机角色经 `screenRectToCanvas` 换算到画布，世界头顶拾取字经 `DomUi.worldToScreen` 投影到屏幕。
  - **移动端系统键盘保护**：原生输入框（存档改名、云存档账号密码、GM 任务搜索、数量输入）聚焦弹出手机键盘时，`fitViewport({keepSize: true})` 只跟随位置偏移、不缩小游戏画布；`installWebAudioRecovery` 在输入聚焦时拦截窗口 `blur` 并关闭 WebAudio 的 `sound.pauseOnBlur`，防止软键盘弹出误停声音（真正的页面挂起由 `visibilitychange` 驱动）。
- **全局键盘独占路由（`application/input-router.ts`）**：仅由 `FormalUiScene` 桥接一次原始 `keydown`，按优先级 `text-input > modal > menu > dialogue > world` 分发；输入框、弹窗或菜单开启时以 `exclusive` 独占键盘，防止按键穿透到地图层。`#ui-hud` 控件区与技能轮盘透明挡板同样拦截指针按下，防止点按钮间隙误触背后地图。

## 2. 显式签名重绘、排版陷阱与 8 类提示通道分工

- **显式签名与局部节点复用（`story-ui-signature.ts`）**：每个菜单页拼装显式轻量签名（页名、选中队员、`bag.revision`、`questBook.version`、队伍形状、技能版本、存档摘要等），签名未变跳过重绘，不做深度对象哈希；页内切换队员、买卖、加点、锁装备或删改存档时复用未变化格子、顶部页签与滚动位置，异步请求在关页或换人时校验代次防迟到覆盖。
- **必须遵守的 DOM 文字与遮挡规范**：
  1. **定宽居中文字必填 `align: 'center'`**：`MenuTextLayer` 对带 `width` 的文字默认左对齐，仅设 `anchorX: 0.5` 不写 `align: 'center'` 会导致文字贴左偏离按钮中心。
  2. **弹层打开时保留底层文字并用 `dim` + `occlude` 裁切**：DOM 文字层高于画布表面，弹层打开时页面仍输出底层文字并标记 `dim` 压暗、用 `modal-placement.ts` 的 `occlude` + `clip-path` 精确裁掉与不透明弹层（alpha 1）相交的区段，禁止写“弹层打开就不输出底层文字”的二选一分支。
  3. **滚动区统一走 `StoryUI.scroll`**：同时传入 `scroll` 与 `clip` 交由浏览器 `overflow: hidden` 裁剪；全屏遮罩（加载页、阵亡面板、跨图黑幕、竖屏提示）统一走 `DomUi.setOccluded`（跳过剧情补画用的 `setSkipBackdrop` 除外，它不遮挡选项和任务窗）。
- **全项目 8 类提示通道职责表（严禁深色矩形 `toast` 与单目标 `feedbackText`）**：

| 提示通道 | 适用场景 |
|---|---|
| `GameUI.showInstant`（居中金色无框渐隐字） | **全部非阻塞屏幕轻提示**：可见计数任务进度/完成（由 `WorldScene.noticeQuestChanges` 自动触发）、泉水、旅店、拔剑、快捷栏校验、任务物上限、商店/强化轻反馈、脱离卡死、状态上报、结局旁白及非阻塞错误 |
| `GameUI.questPopup` | 可见任务（`journal !== false`）的接取与交付确认窗 |
| `StoryUI.notice` | 菜单底栏金色状态行（当前页短引导或页内操作失败说明） |
| `drawNativeMessage` | 菜单内阻塞式确认与结果横带（存档读写删确认、合成/强化确认、背包使用结果） |
| `PickupMessages` | 地图角色头顶上浮的掉落拾取文字与货币图标 |
| `NameBanner` | 进图顶部区域名横幅与靠近可交互对象的名称条 |
| `GameUI.dialogue` | 剧情对白、全屏旁白、普通 NPC 闲聊与调查描述 |
| `GameUI.loading` / `GameUI.error` | 全屏阻塞加载进度页与致命错误重试页 |

- **立绘与头像裁剪（`ui/portrait-fit.ts`、`domain/menu-panels.ts`）**：`memberArt`（定义在 `src/domain/menu-panels.ts`）为唯一取图入口（主角/剧情伙伴用 `character-*.png` 252×271 立绘，佣兵用 `class-*.png` 252×271 立绘）；HUD 与菜单页面通过 `portraitFit` / `UiSurface.imageCover` 等比缩放裁边（函数默认 `anchorY = 0.5`，人物状态页用默认 `0.5`，菜单顶栏与队伍面板小头像显式传 `0.2`，世界左上角 HUD 头像显式传 `0.35` 少裁头顶多裁下沿），绝不写死宽高拉伸原图。

## 3. 衣柜动态合成（`OutfitPool`）与 WebGL 上下文恢复

- **会话级外观池与显存预算（`rendering/outfit-pool.ts`、`wardrobe.ts`）**：
  - 纸娃娃换装通过 Phaser `DynamicTexture` 将头脸、发型、盔甲、主副手与披风合成为帧贴图（城镇状态按武器是否具备专属斜背动作自动选择 `town-idle/walk` 或徒手城镇动作）。
  - `OutfitPool` 按会话共享在途合成与结果，角色容器经 `appearance-ownership.ts` 独立借用使用权（菜单预览仅合成 `idle-south`，伙伴确认招募后才 `full + pin` 预拼整套，全局 LRU 上限 **8 套**、颜色+模板缓冲估算上限 **64 MiB**）；单帧合成按约 **4ms** 时间片让出主线程（每批最多 128 个部件），防止换装卡顿。
  - 原版人形纸娃娃共用的 11 类四向剧情姿态登记于 `wardrobe.json` 的 `storyPoses`（构建期拆入 `wardrobe/poses/`），日常战斗外观剥离 `base.clips` 中的无装扮静态剧情姿态以阻断隐式裸装回退，由 `StoryStageScene` 仅在用到对应姿态时单条按需补合（`supplementFor` 随主外观联动释放）并经 `mergeAppearances` 组合为不可变外观；开场后才入队的队员在下一次动作前由 `refreshPendingMemberAppearances` 补合成实时穿戴。
- **WebGL 上下文丢失原地自愈（`webgl-recovery.ts`、`outfit-pool.ts`）**：手机切后台或驱动重置触发 WebGL 丢失后，Phaser 自动重建普通图片纹理，项目在 `restorewebgl`（`onWebGLRestore`）事件中按原纹理键原地重画 **`OutfitPool` 在用的 `DynamicTexture` 合成人物外观**（角色与动画无需重建；在途半成品丢弃重跑；滚动裁剪已由纯 DOM `overflow: hidden` 实现），同时由 `public/diagnostics.js` 监听原生 `webglcontextlost` / `webglcontextrestored` 上报 `'webgl-context-lost'` / `'webgl-context-restored'` 诊断。

## 4. 贴图单写入者加载、零租约回收与世界高频表现优化

- **唯一纹理加载入口（`loadSceneAssets`，`rendering/scene-assets.ts`）**：所有 Phaser 贴图与图集下载必须经常驻 `texture-loader-scene.ts` 调 `loadSceneAssets`，严禁业务场景直接调 `scene.load`：
  - 贴图与帧齐全时零排队直接交付租约；同一纹理键同一时刻只允许一个写入者，后来者等待在途写入落定后复用；
  - 通过微任务补推 `load.update()` 解除后台隐藏对 `rAF` 的依赖，停摆超时仅在页面前台可见时累计。
- **零租约安全回收与动画清理（`texture-lifecycle.ts`）**：Phaser 的 `textures` 与 `anims` 全局共享。最后一个素材租约释放时，先按全局 `AnimationManager` 删除引用该贴图帧的全部角色/特效动画，再走 `releaseTextureWhenUnused` 扫描可见场景与容器——仍有画面对象引用（如未关闭的菜单预览）时推迟到帧后回收并记 `texture-retained`，彻底杜绝黑块与悬空帧。
- **战斗高频绘制复用**：
  - **对象池与屏外裁剪**：命中特效走 `EffectPool` 隐藏重播，伤害数字按容器增减精灵并全局缓存数字动画，进图先 `warm()` 预建避免首击 GC 尖峰；目标超出镜头外扩 520px 直接跳过特效与数字，同帧暴击光环/爆闪按出手者去重并以 8 个封顶；飞行弹道方向未变时不重建图层、纵坐标未变不写 `depth`；持续增益由 `BuffLoopRenderer` 复用容器；容器移除子对象时依赖 [P-004](patches.md) 补丁解绑 Phaser 的销毁监听，避免池化特效长期持有敌人容器。
  - **脚下选中圈与头顶高深度标记**：脚下绿/红圈（`TargetFocus`，24×18 独立常驻小图，深度 `y - 0.5`）换目标按真实时间做 567ms 脉冲；NPC 任务与近身气泡图标（`QuestMarker`）画在高于树冠 `10000` 的独立深度 `10001`，仅随有标记角色的移动或任务版本变化更新，不挂人物容器、不逐帧扫全图。
  - **环境雾与光影（天气层，`domain/weather.ts`、`rendering/weather-textures.ts`、`rendering/map-weather.ts`）**：129 张地图的 465 处原版环境摆放（`fog` 漂移白雾、`cloud-shadow` 漂移暗雾云影、`sunbeam` 斜射光束、`sunspot` / `lantern-glow` 暖色光斑、`shade` 柔和暗影）统一画在树冠之上、任务图标之下的 `MAP_WEATHER_DEPTH = 10000.5`，并经 Phaser 原生 `setCrop` 裁切到 `[0, map.width] × [0, map.height]` 防止宽屏黑边溢光；6 种纹理在天气开启时按需用纯代码程序化合成并缓存为 `CanvasTexture`（关闭时不产生 CPU 合成与显存占用，WebGL 上下文丢失后自动重传，零外部图片素材），其中 `color-dodge` 光斑通过 WebGL 硬件自定义混合 `[DST_COLOR, ONE]`（规避 Phaser 4.2.1 `addBlendMode` 返回值 off-by-one）直接绘制；仅 `fog` 与 `cloud-shadow` 在正常游玩时按原版 `1000 / 120 px/s` 水平缓慢漂移并在 `[-50, mapWidth + 50]` 绕回，菜单与剧情舞台保持显示并暂停推进，并受环境设置中的「天气效果」（`displaySettings.weather`，默认开启）实时控制。
