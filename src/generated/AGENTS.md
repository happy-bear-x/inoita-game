# src/generated

构建期脚本产出的五类图集紧凑映射代码，供运行时加载与帧查询直接消费。

## 文件

- `icon-atlas.ts`、`prop-atlas.ts`、`ui-atlas.ts`、`effect-atlas.ts`、`character-atlas.ts`：分别由 `npm run atlas:{icons,props,ui,effects,characters}`（或 `npm run atlas:all`）经 `tools/atlas-codegen.ts` 生成。

## 红线与不变量

- **严禁手改生成物**：改动源图或打包逻辑后必须改 `tools/` 对应脚本并重跑生成命令，连同更新后的生成物一并提交。
- **紧凑编码与无损 WebP 约定**：文件采用页表模板、目录合行与游程紧凑编码并在加载时内联解码还原，新增资源若含保留字符（`|`、`,`、`\n`）或破坏 `.png` 源键与连续帧序列会直接报错，须扩展编码器而非退回缩进 JSON；消费方只读导出映射常量，禁止自拼路径或假设 `.png` 扩展名（运行时图集页统一为 `*.webp`）。

## 关联 Wiki 与验证

- 关联概念页：[音频、五类无损 WebP 图集与内容构建管线](../../docs/audio-and-assets.md)。
- 验证：`npm run typecheck`；`npm run validate:content`；`npm test -- tests/icon-atlas.test.ts tests/prop-atlas.test.ts tests/ui-atlas.test.ts tests/effect-atlas.test.ts tests/character-atlas.test.ts`。
