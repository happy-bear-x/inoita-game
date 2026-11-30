# src

游戏运行时源码根目录：`main.ts` 为瘦装配根，`app.ts` 保存 5 段运行上下文，`session-lifecycle.ts` 协调会话与读档切换。

## 文件与子层

- `main.ts`：首条导入加载 `browser-compat`，配置 `Phaser.Game`、注册场景，并组装纯 TS 应用协调器与按需注入的 `OutfitPool` / `StoryPresenter`。
- `app.ts`：`StoryApp` 运行上下文；离局经 `clearSessionBindings()` 显式清空运行期绑定，下层通过 `application/ports.ts` 获取能力。
- `session-lifecycle.ts`：纯 TS 会话协调器（严禁引入 `phaser`、`scenes/`、`rendering/`），统一承接新局、选职、压测重开、本机/云端候选读档交接与回标题收尾，并计量 `load-ready` 加载指标。
- `game.css`：画框、画布、DOM 图片层及其上方文字层与原生输入弹窗样式。
- 子目录：`domain/`（纯规则）、`application/`（端口与浏览器/存储适配）、`scenes/`（Phaser 生命周期）、`rendering/`（世界与角色绘制）、`ui/`（DOM 菜单与 HUD）、`debug/`（GM 与任务跳转）、`generated/`（图集紧凑映射）。

## 红线与不变量

- **严格单向无环依赖（0 SCC）**：`domain` 零 Phaser 且不引任何上层；`debug` 不引 Phaser/UI（仅从 `application/endpoints.ts` 取地址）；`application` 仅 `game-audio.ts` 与 `game-timing.ts` 可引 Phaser；`rendering` 禁引 `scenes`/`debug` 与 `ui`（仅 `pickup-messages.ts` 例外允许依赖 `ui/item-name-color.ts` 与 `ui/dom/dom-ui.ts`）；`ui/dom/`、`ui/panels/`、`ui/hud/` 严禁引 Phaser（仅 `ui/phaser/` 放 3 个画布适配）；`scenes` 只编排生命周期，业务规则一律写进 `domain`。
- **会话身份隔离与先准备后替换**：读档在独立候选会话校验并预读地图，旧场景 `shutdown` 后再安装；退出回调必须按捕获的旧会话调用 `StoryApp.releaseSession(expected)`，不得误清已启动的新局。
- **移动端键盘与 iOS 音频保护**：输入框聚焦弹出系统键盘时走 `fitViewport({keepSize: true})` 不缩画布，并关闭 WebAudio 的 `sound.pauseOnBlur`、在输入聚焦时拦截窗口 `onblur` 防软键盘弹出误停声音（真正的页面挂起由 `visibilitychange` 驱动）；iOS 音频在指针捕获阶段解锁，回前台走带 `catch` 的 `suspend() → resume()`（`resetAudioContext`），禁止依赖 Phaser 默认 `VISIBLE` 监听。
- **Phaser 4 优先内置**：移动碰撞用 Arcade Physics、镜头跟随用 `startFollow()`、逐帧动画用 `anims`；渲染管线遵循 Phaser 4 render node / filter 机制，禁止套用 v3 tint/mask 旧写法；图片下载场景先于业务场景常驻启动。

## 关联 Wiki 与验证

- 关联概念页：[系统架构、分层与会话核心](../docs/architecture.md)、[界面与渲染生命周期](../docs/ui-and-rendering.md)、[音频与资产管线](../docs/audio-and-assets.md)。
- 验证：`npm run typecheck`；`npm test -- tests/domain-dag-and-session-collaborators.test.ts tests/session-lifecycle.test.ts tests/composition-services.test.ts`。
