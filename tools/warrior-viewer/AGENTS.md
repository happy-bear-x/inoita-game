# tools/warrior-viewer

独立开发工作台页面：可视化检查角色纸娃娃 12 部位切片、四向动作、战斗特效/状态染色叠加、换装预设及新职业像素样板（入口：`http://localhost:4003/tools/warrior-viewer/index.html`）。

## 文件

- `index.html`、`style.css`：提供「动作与切片检查」与「职业素材总清单」双视图界面。
- `main.ts`、`model.ts`、`tsconfig.json`：复用领域层 `costumeRecipe` / `townMovementPoses` / `sharedWardrobePoses`，加载拆包或完整内容并驱动 Phaser 不透明底（`transparent: false`，保证 `add/screen/multiply` 黑底特效混合正确）逐帧预览与规格导出。
- `prototypes/spear/`：龙枪武士可编辑像素与骨骼源数据（`source.ts` 武器切片与动态握把/头披风联动预设、`effects-source.ts` 15 套像素特效、`export.ts` 导出脚本及生成的 `spear-prototype.json` / 透明 PNG）。

## 红线与不变量

- **只改源数据不手改生成物**：页面内外观覆盖仅限当前浏览会话；修改长枪或新武器切片、握点与特效只改 `prototypes/<weapon>/*source.ts` 与 `export.ts`，导出后必须运行动画工坊技能的 `inspect-animation-quality.ts` 体检脚本。
- **异步版本校验**：切换动作或装备的异步加载在安装前必须核对当前选择版本，防止过期请求覆盖画面。

## 关联 Wiki 与验证

- 关联概念页与技能：[音频与资产管线](../../docs/audio-and-assets.md)、[角色动画与特效工坊技能](../../.agents/skills/character-animation-craft/SKILL.md)。
- 验证：`npx tsc --noEmit -p tools/warrior-viewer/tsconfig.json`；`npm test -- tests/warrior-viewer.test.ts tests/wardrobe.test.ts`；`npm run validate:content`。
