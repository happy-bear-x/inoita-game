# src/ui

屏幕界面布局、文本排版与页面控制器层：计算几何矩形、断行与视图模型，交由 `dom/`、`panels/`、`hud/` 纯 DOM 子层渲染，仅 `phaser/` 保留 3 个画布适配模块。

## 文件

- 几何布局与视口：`viewport.ts`（`#game-frame` 屏幕适配、安全区与 `screenRectToCanvas`）、`portrait-fit.ts`、`bag-layout.ts`、`shop-layout.ts`、`skill-book-layout.ts`、`choice-layout.ts`、`control-layout.ts`、`item-layout.ts`、`quest-popup-layout.ts`、`cloud-save-layout.ts`、`changelog-layout.ts`、`text-layout.ts`、`description-text-layout.ts`。
- 文本与原生输入卡：`text-style.ts`、`dialogue-text.ts`、`item-detail-lines.ts`、`skill-detail-lines.ts`、`item-result-details.ts`、`enhancement-odds-lines.ts`、`item-name-color.ts`、`character-values.ts`、`text-prompt.ts`、`number-prompt.ts`、`cloud-credentials-input.ts`、`password-change-prompt.ts`。
- 路由、签名与页面控制器：`game-ui.ts`、`story-ui.ts`、`story-ui-signature.ts`（显式页面签名）、`title-menu-controller.ts`、`class-selection-page.ts`、`bag-page.ts`、`status-page.ts`、`skills-page.ts`、`save-page.ts`、`save-slot-rename.ts`、`settings-page.ts`、`system-page.ts`、`debug-page.ts`、`pressure-debug-panel.ts`、`formal-ui-view.ts`、`formal-presentation.ts`、`formal-choice-view.ts`、`formal-modal-view.ts`、`world-hud.ts`、`shortcut-editor.ts`、`shortcut-view.ts`、`menu-item-drag.ts`、`action-press-gate.ts`、`widgets.ts`、`ui-asset-host.ts`、`common-button.ts`、`prompt-assets.ts`、`slot-frame.ts`、`instant-message.ts`、`quest-progress.ts`。
- 子目录：`dom/`（DOM 基元与资产池）、`panels/`（菜单与弹层面板）、`hud/`（世界 HUD 接线）、`phaser/`（画布背景/待机预览/截图）。

## 红线与不变量

- **禁运行时 Phaser 与模块级无环**：本目录顶层及 `dom/`、`panels/`、`hud/` 严禁引入运行时 `phaser`（`dom/` 仅可引用 `ui/` 顶层纯视口/字样/几何模块，不反向依赖页面控制器、`panels/` 或 `hud/`）；页面只调领域层接口，不重算加点、学习、交易或存档规则；不在游戏界面添加解释性说明书文案。
- **CSS 坐标系与显式签名更新**：屏幕 UI 统一使用 `#game-frame` CSS 像素（1×–3× 画布采样下布局不变，安全区只做 UI 避让）；新增菜单页必须同步注册 `STORY_MENU_PAGES` 与 `story-ui-signature.ts` 签名分支，局部操作只更新变化节点并保留滚动区与顶部页签，关页或切人时校验请求代次丢弃迟到回调。
- **DOM 文字、弹层遮挡与滚动护栏**：同时带 `width` 与 `anchorX: 0.5` 的居中文字**必须显式传 `align: 'center'`**；弹层内容区一律不透明（alpha 1），打开弹层时仍须输出底层页面文字并用 `dim` + `occlude` 裁切相交段；滚动区统一经 `StoryUI.scroll` 登记并传 `clip`；全屏遮挡统一走 `DomUi.setOccluded`（跳过剧情补画用 `setSkipBackdrop` 不挡弹窗）。
- **提示通道铁律**：**严禁新增深色方框 `toast` 或任务目标 `feedbackText`**；全部非阻塞屏幕轻提示走 `GameUI.showInstant`，可见任务接交窗走 `questPopup`，菜单底栏提示走 `StoryUI.notice`，菜单阻塞确认走 `drawNativeMessage`（完整 8 通道表见 Wiki）。

## 关联 Wiki 与验证

- 关联概念页：[界面与渲染生命周期](../../docs/ui-and-rendering.md)、[本地与云存档](../../docs/save-and-cloud.md)。
- 验证：`npm run typecheck`；`npm test -- tests/bag-layout.test.ts tests/choice-layout.test.ts tests/story-menu-interactions.test.ts`。
