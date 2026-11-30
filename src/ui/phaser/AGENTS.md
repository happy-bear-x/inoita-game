# src/ui/phaser

界面层中仅有的 3 个真实依赖 Phaser 画布/渲染器 API 的视图适配模块。

## 文件

- `class-selection-view.ts`：职业选择页画布背景、纹理过滤与加色选中层。
- `live-character-preview.ts`：背包与队伍页动态角色预览（`screenRectToCanvas` 坐标换算、待机播放与外观借用归还）。
- `game-thumbnail.ts`：同一局存档共享的 Phaser 画布截图缓存与跨局清理。

## 红线与不变量

- **严格控界**：纯 DOM 面板放 `ui/panels/`，HUD 放 `ui/hud/`，禁止把不需要 Phaser 画布对象的普通界面塞进本目录。
- **生命周期归还**：`live-character-preview.ts` 切页或销毁时必须销毁角色并归还 `OutfitPool` 外观使用权；`game-thumbnail.ts` 换局时立即终止在途一次性渲染器快照回调，防旧画面串入新局存档。

## 关联 Wiki 与验证

- 关联概念页：[界面与渲染生命周期](../../../docs/ui-and-rendering.md)、[本地与云存档](../../../docs/save-and-cloud.md)。
- 验证：`npm run typecheck`；`npm test -- tests/dom-surface.test.ts tests/game-thumbnail.test.ts`。
