# src/ui/panels

游戏菜单与弹出面板绘制层（纯 TypeScript + `UiSurface` / `src/ui/dom/`，不引入 `phaser`）。

## 职责分组与核心入口

- **菜单与业务面板**：`*-panel.ts`（`forge`、`skill-book`、`crafting`、`shop`、`quest`、`party`、`gm`、`cloud-save`、`description`、`popup`）、`shop-trade-modal.ts`、`gm-panel-quests.ts`、`save-board.ts`、`quest-popup.ts`。
- **交互编辑器**：`control-layout-editor.ts`（复用 `ui/hud/` 控件尺寸与槽位类型）、`key-binding-editor.ts`。
- **弹层与测宽辅助**：`modal-placement.ts`（弹层居中与底层文字遮挡矩形）、`description-text.ts`（`withSurfaceTextMetrics` 2D Canvas 零 DOM 分配测宽）、`native-message.ts`、`bag-rail.ts`、`quest-text.ts`、`round-band.ts`、`solid-border.ts`。

## 红线与不变量

- **严禁引入 `phaser`**：绘制与输入统一经 `UiSurface`、`controlViewport` 与 `src/ui/dom/` 完成（`gm-panel.ts` 调用 `src/debug/`）。
- **显式文字收集**：DOM 文字通过显式 `writer`/`sink` 或 `domMode` 收集，禁止 monkey-patch `view.text` / `view.button`。
- **零临时 DOM 测宽与统一遮挡**：运行时测宽走 `withSurfaceTextMetrics`（禁止反复建删 DOM 节点）；弹层遮挡换算统一用 `modal-placement.ts`。

## 关联 Wiki 与验证

- 关联概念页：[界面与渲染生命周期](../../../docs/ui-and-rendering.md)。
- 验证：`npm run typecheck`；`npm test -- tests/native-message-layout.test.ts tests/shop-panel.test.ts tests/gm-quest-panel.test.ts`。
