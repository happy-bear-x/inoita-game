# src/ui

屏幕界面布局、文本排版与页面控制器层：计算几何矩形、断行与视图模型，交由 `dom/`、`panels/`、`hud/` 纯 DOM 子层渲染，仅 `phaser/` 保留 3 个画布适配模块。

## 职责分组与核心入口

- **视口与几何布局**：`viewport.ts`（`#game-frame` 适配、安全区与 `screenRectToCanvas`）、`portrait-fit.ts`、`*-layout.ts`（背包/商店/技能书/选项/摇杆/任务弹窗/云存档/更新日志与文本断行）。
- **文本排版与原生输入**：`text-style.ts`、`dialogue-text.ts`、`*-lines.ts`、`item-name-color.ts`、`*-prompt.ts`、`cloud-credentials-input.ts`。
- **路由、签名与页面控制器**：`game-ui.ts`、`story-ui.ts`、`story-ui-{pages,overlays,input,registry,signature}.ts`（页面注册表、绘制表面容器、弹层状态与显式签名拆分）、`title-menu-controller.ts`、`title-cloud-controller.ts`、`title-changelog-view.ts`、`*-page.ts`（选职/背包/状态/技能/存档/设置/系统/调试）、`formal-*.ts`、`world-hud.ts`、`shortcut-*.ts`、`instant-message.ts`、`quest-progress.ts`。
- **子目录**：`dom/`（DOM 基元与资产池）、`panels/`（菜单与弹层面板）、`hud/`（世界 HUD 接线）、`phaser/`（画布背景/待机预览/截图）。

## 红线与不变量

- **禁运行时 Phaser 与模块级无环**：顶层及 `dom/`、`panels/`、`hud/` 不得引入运行时 `phaser`（共享图集键统一取自 `application/ui-common-assets.ts`；`dom/` 只引顶层纯视口/字样/几何模块）；跨层方向由 `tests/domain-dag-and-session-collaborators.test.ts` 强制。页面只调领域层接口，不在游戏界面塞解释性说明书文案。
- **CSS 坐标系与显式签名更新**：统一使用 `#game-frame` CSS 像素（1×–3× 采样下布局不变，安全区只做 UI 避让）；新增菜单页必须同步注册 `STORY_MENU_PAGES` 与 `story-ui-signature.ts`，局部更新保留滚动区与顶部页签，异步操作校验请求代次丢弃迟到回调。
- **定宽居中文字必填 `align: 'center'`**：同时带 `width` 与 `anchorX: 0.5` 的居中文字必须显式传 `align: 'center'`，防止贴左偏离按钮中心。
- **弹层遮挡与滚动护栏**：弹层内容区一律不透明（alpha 1），打开弹层时仍须输出底层文字并用 `dim` + `occlude` 裁切相交段；滚动区统一经 `StoryUI.scroll` 登记并传 `clip`；全屏遮挡走 `DomUi.setOccluded`（跳过剧情补画用 `setSkipBackdrop` 不挡弹窗）。
- **提示通道**：非阻塞屏幕轻提示走 `GameUI.showInstant`，任务接交窗走 `questPopup`，菜单底栏走 `StoryUI.notice`，菜单阻塞确认走 `drawNativeMessage`；`toast` 与 `feedbackText` 由 `tools/lint-code.ts` 拦截。

## 关联 Wiki 与验证

- 关联概念页：[界面与渲染生命周期](../../docs/ui-and-rendering.md)、[本地与云存档](../../docs/save-and-cloud.md)。
- 验证：`npm run typecheck`；`npm test -- tests/bag-layout.test.ts tests/choice-layout.test.ts tests/story-menu-interactions.test.ts`。
