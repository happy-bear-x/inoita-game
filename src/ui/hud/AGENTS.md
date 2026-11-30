# src/ui/hud

游戏世界屏幕 HUD 的生命周期与 DOM 组件接线层（纯 TypeScript，不引入 `phaser`）。

## 文件

- `scene-activity.ts`：`SceneActivity` 监听所属场景 `pause/resume/sleep/wake` 并同步 DOM HUD 显隐。
- `status-hud.ts`：主控者、队友、目标状态栏与 Buff 图标的摘要去重同步。
- `move-stick.ts`、`action-controls.ts`、`computer-skill-hud.ts`、`keyboard-actions.ts`：触屏摇杆/轮盘、电脑六格快捷栏与 `inputRouter` 的 `world` 键盘作用域接线。
- `name-banner.ts`、`story-minimap.ts`：进图名称横幅与世界小地图地形、任务及交互圆环接线。

## 红线与不变量

- **严禁引入 `phaser`**：宿主场景能力通过 `SceneActivitySource`、`UiSceneHost`、`KeyboardSceneSource` 等最小结构化接口传入。
- **成对清理与复用**：DOM 绘制与指针委托 `src/ui/dom/`，视口尺寸取 `src/ui/viewport.ts`；`world` 键盘作用域、事件监听与计时器随一次地图访问的 `destroy()` 成对释放。

## 关联 Wiki 与验证

- 关联概念页：[界面与渲染生命周期](../../../docs/ui-and-rendering.md)。
- 验证：`npm run typecheck`；`npm test -- tests/world-hud.test.ts tests/status-hud.test.ts tests/keyboard-actions.test.ts`。
