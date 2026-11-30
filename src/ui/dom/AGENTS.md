# src/ui/dom

屏幕界面的 DOM/CSS/SVG 基元、指针与拖动生命周期、菜单文字排版及 DOM 图片缓存池。

## 职责分组与核心入口

- **核心容器与资源池**：`dom-ui.ts`、`surface.ts`（`UiSurface` 布局、九宫格、滚动裁剪与键盘聚焦）、`menu-text.ts`、`node.ts`、`assets.ts`（`domAssets` 引用计数与 15s 超时中止并清缓存）。
- **通用控件与表单**：`common-button-face.ts`、`prompt-shell.ts`（原生输入卡图框与窄屏滚动）、`quest-search-input.ts`、`volume-slider.ts`。
- **HUD 组件**：`components.ts`、`status-hud.ts`、`action-controls.ts`、`cooldown.ts`（SVG 冷却扇形）、`computer-skill-hud.ts`、`move-stick.ts`、`minimap.ts`。

## 红线与不变量

- **底层隔离边界**：严禁引入 `phaser`；仅可引用 `ui/` 顶层纯视口/字样/几何定义，严禁反向依赖顶层页面控制器或 `panels/`、`hud/`。
- **CSS 坐标与指针拦截**：布局统一用 `#game-frame` CSS 坐标，嵌套菜单只应用一次缩放；`#ui-hud` 与技能轮盘透明挡板必须截住画布外 `mousedown`/`touchstart`，防止穿透触发背后地图。
- **手势自愈**：指针捕获与长按在松手、取消、滚动开始、隐藏、休眠、失焦或销毁时必须立即释放。
- **节点复用与错误诊断**：局部更新销毁按钮后调 `UiSurface.pruneDestroyed` 清理失效焦点，`UiSurface.clear(preserve)` 保留根节点挂载以防长按断连；图片加载失败统一写 `asset-load-error` 诊断。

## 关联 Wiki 与验证

- 关联概念页：[界面与渲染生命周期](../../../docs/ui-and-rendering.md)、[补丁与引擎坑](../../../docs/patches.md)。
- 验证：`npm run typecheck`；`npm test -- tests/dom-surface.test.ts tests/dom-components.test.ts tests/dom-text-layout.test.ts tests/prompt-shell.test.ts`。
