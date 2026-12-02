# src

游戏运行时源码根目录：`main.ts` 为瘦装配根（经 `runtime-diagnostics.ts` 接入 `domainDiagnostics`），`app.ts` 保存分阶段运行上下文，`session-lifecycle.ts` 协同 `session-handover.ts` / `pressure-lifecycle.ts` / `gm-session-bridge.ts` 协调会话、读档切换与 GM 绑定（共享契约见 `session-lifecycle-types.ts`）。

## 顶层入口与子层

- `main.ts`：首条导入 `browser-compat`，配置 `Phaser.Game`、注册场景并组装纯 TS 协调器与按需注入的 `OutfitPool` / `StoryPresenter`。
- `app.ts`：`StoryApp` 运行上下文（按 `catalogs` / `shell` / `activeSession` 分阶段托管状态，无 `!:` 断言）；离局经 `clearSessionBindings()` 显式清空运行期绑定，下层经 `application/ports.ts` 取能力。
- `session-lifecycle.ts`、`session-handover.ts`、`pressure-lifecycle.ts`、`gm-session-bridge.ts`：纯 TS 会话与 GM 装配协调群（禁引运行时 `phaser`、`scenes/`、`rendering/`），承接新局、选职、压测、本机/云端读档交接、GM 绑定与回标题收尾。
- `game.css`：画框、画布、DOM 图片层及其上方文字层与原生输入弹窗样式。
- 子目录：`domain/`（纯规则）、`application/`（端口与平台适配）、`scenes/`（Phaser 生命周期）、`rendering/`（世界与角色绘制）、`ui/`（DOM 菜单与 HUD）、`debug/`（GM 与任务跳转）、`generated/`（图集紧凑映射）。

## 红线与不变量

- **严格单向无环（0 SCC）**：`domain/` 零 Phaser 且不引任何上层；`debug/` 不引 Phaser/UI（仅取 `application/endpoints.ts`）；`scenes/` 只编排生命周期不写业务规则。
- **可控例外清单（严禁扩大）**：`application/` 仅 `game-audio.ts` 与 `game-timing.ts` 可引 Phaser；`rendering/` 仅 `pickup-messages.ts` 可引 `ui/item-name-color.ts` 与 `ui/dom/dom-ui.ts`；`ui/` 仅 `ui/phaser/` 保留 3 个画布适配模块。
- **读档先准备后替换**：在独立候选会话校验并预读地图，待旧场景 `shutdown` 后再安装，中途失败保留原局。
- **会话代次隔离**：退出或异步收尾按捕获的旧会话调用 `StoryApp.releaseSession(expected)`，严禁误清已启动的新局。
- **移动端软键盘保护**：输入框聚焦走 `fitViewport({keepSize: true})` 不缩画布，并拦截窗口 `onblur`、关闭 `sound.pauseOnBlur` 防软键盘误停声音。
- **iOS 音频与 Phaser 4 优先**：iOS 音频在指针捕获阶段解锁、回前台走带 `catch` 的 `resetAudioContext`（不依赖 Phaser 默认 `VISIBLE`）；优先使用 Phaser 4 内置 API，图片下载场景先于业务场景常驻启动。

## 关联 Wiki 与验证

- 关联概念页：[系统架构、分层与会话核心](../docs/architecture.md)、[界面与渲染生命周期](../docs/ui-and-rendering.md)、[音频与资产管线](../docs/audio-and-assets.md)。
- 验证：`npm run typecheck && npm run lint:code`；`npm test -- tests/domain-dag-and-session-collaborators.test.ts tests/code-lint.test.ts tests/session-lifecycle.test.ts tests/composition-services.test.ts`。
