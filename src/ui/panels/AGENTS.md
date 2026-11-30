# src/ui/panels

游戏菜单与弹出面板绘制层（纯 TypeScript + `UiSurface` / `src/ui/dom/`，不引入 `phaser`）。

## 文件

- 业务面板：`forge-panel.ts`、`skill-book-panel.ts`、`crafting-panel.ts`、`shop-panel.ts`、`quest-panel.ts`、`party-panel.ts`、`gm-panel.ts`、`save-board.ts`、`cloud-save-panel.ts`、`quest-popup.ts`。
- 编辑器：`control-layout-editor.ts`、`key-binding-editor.ts`。
- 弹层与测宽辅助：`bag-rail.ts`、`description-panel.ts`、`description-text.ts`（`withSurfaceTextMetrics` 2D Canvas 零 DOM 分配测宽）、`quest-text.ts`、`native-message.ts`、`popup-panel.ts`、`round-band.ts`、`solid-border.ts`、`modal-placement.ts`（弹层居中与底层文字遮挡矩形计算）。

## 红线与不变量

- **严禁引入 `phaser`**：绘制与输入统一经 `UiSurface`、`controlViewport` 与 `src/ui/dom/` 完成（`control-layout-editor.ts` 复用 `ui/hud/` 控件尺寸与槽位类型，`gm-panel.ts` 调用 `src/debug/`）。
- **显式文字收集与零临时节点测宽**：DOM 文字通过显式 `writer`/`sink` 或 `domMode` 收集，禁止 monkey-patch `view.text` / `view.button`；测宽走 `withSurfaceTextMetrics`，不在运行时频繁创建销毁 DOM 节点；弹层遮挡换算统一用 `modal-placement.ts`。

## 关联 Wiki 与验证

- 关联概念页：[界面与渲染生命周期](../../../docs/ui-and-rendering.md)。
- 验证：`npm run typecheck`；`npm test -- tests/native-message-layout.test.ts tests/shop-panel.test.ts tests/gm-quest-panel.test.ts`。
