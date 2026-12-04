# 艾诺迪亚4重制版 开发规则

Phaser 4.2.1 + TypeScript 的艾诺迪亚4重制版。游戏行为以 `src/`、`public/content/` 和 `tests/` 为准。

本文件是全局宪法。目录级 `AGENTS.md` 只写该目录的文件职责、依赖/状态红线与验证命令；冲突时以离被改文件最近的 `AGENTS.md` 为准，聊天里的明确指令优先。默认在 `main` 分支开发。

每个含 `AGENTS.md` 的目录有同目录 `CLAUDE.md` 符号链接，规则只改 `AGENTS.md`。分层方向与可控例外由 `tests/domain-dag-and-session-collaborators.test.ts` 强制，代码风格与禁用 API 由 `tools/lint-code.ts` 强制；要加规则先改这两个机制，不要在文档里重抄一遍。

## LLM Wiki 知识库

跨模块工程知识写在 `docs/`：入口 [docs/index.md](docs/index.md)，演进日志 [docs/log.md](docs/log.md)。每页顶部带 `type`、`title`、`updated`、`sources`、`related`。

- **查**：接手不熟悉的模块，先读 `docs/index.md` 定位 1–2 篇概念页与目标目录 `AGENTS.md`，再顺页头 `sources` 读源码和测试，避免全仓盲搜。
- **写**：架构分层、状态所有权、内容字段契约、构建/部署链路变化时，把最新事实写进对应概念页并更新 `updated`/`sources`，在 `docs/log.md` 记一条。纯单点修复且没改契约时只写提交说明。
- **查错**：改 `docs/*.md`、`AGENTS.md` 或被引用源码路径后运行 `npm run lint:wiki`；发现矛盾直接改掉，不留“已废弃”标记。

## 沟通

讨论剧情用游戏里的任务名；重名时用任务组、地点或阶段区分。参与剧情推进但不显示在任务日志里的任务，叫“日志外任务”。面向用户的解释先让人看懂，再出现内部简称。

## 1. 实现层分工

屏幕界面的文字、图片、按钮、滚动、拖拽和布局编辑用 DOM/CSS，必要时 SVG。地图、角色、镜头、物理、角色头顶血条、伤害数字和战斗特效用 Phaser。场景只编排生命周期，游戏规则留在领域层。

游戏代码只出现有语义的名字，不出现解析过程的中间产物：动画叫 `walk-east` / `idle-south`，地图属性叫 `blocked` / `exits` / `entities`，剧情行为叫 `dialogue` / `choice`。

引擎版本以 `package.json` 为准。升级 Phaser 时先核对 [补丁管理](docs/patches.md) 的 P-001 锚点，再同步 README 与本规则。

## 2. 内容、素材与存档契约

- **工程自包含**：运行、测试和普通构建只读本仓库的 `src/`、`public/`、`asset-source/` 和 `tests/`。
- **素材优先用原版**：缺失时先查 `../inoita` 的原版图集与切片表；没有就用该工程的逆向技能从原版 APK 提取；确实没有时单独汇报缺口，不用临时生成图或职业图冒充。取到的素材复制进本仓库。角色动作与武器像素特效先读 [角色动画工坊技能](.agents/skills/character-animation-craft/SKILL.md)。
- **内容源唯一**：`public/content/` 是剧情、任务、地图和战斗数据的唯一源文件；和原版不一致时直接改本仓库的 JSON、类型或代码。增删物品时同步核对剧情/掉落引用和背包分类统计（见 [物品与经济系统](docs/items-and-economy.md)）。
- **剧情独立创作**：`public/content/campaign.json` 是剧情、任务和角色摆放的源文件；新增字段先定义游戏含义、单位和消费方式，内容加载和构建共用校验器（见 [剧情与任务](docs/story-and-quests.md)）。
- **存档格式为 1**：正式版不兼容旧存档，默认从空槽开始；结构变化直接递增 `SAVE_FORMAT`，旧格式不再读取，不写迁移代码（见 [本地存档与云存档](docs/save-and-cloud.md)）。
- **服务地址**：网页始终同源，不硬编码域名；Android 壳在页面脚本前注入 `__inoitaEndpoints` 和原生桥，环境根地址维护在 `config/endpoints.json`（见 [部署与服务地址](docs/deployment-and-endpoints.md) 与 [Android 宿主与热更新](docs/android-and-update.md)）。

## 3. 测试与验证

按本次改动的行为和直接依赖选相关测试：

```bash
npm test -- tests/combat.test.ts
```

TypeScript 改动先过 `npm run typecheck`；源码或工具结构调整后跑 `npm run lint:code`。内容、校验器或素材引用变化跑 `npm run validate:content`；素材引用或图集映射变化跑 `npm run audit:assets`；内容构建链路变化跑 `npm run test:content-build`；文档或核心路径变化跑 `npm run lint:wiki`。其余命令见 `package.json`。

相关检查通过后继续完成任务；只有新改动、新失败或未解决疑点才扩大测试。全量单测 `npm run test:all` 只在用户明确要求时运行；487 E2E 用 `npm run test:e2e:quests` / `npm run test:e2e:continuous` 单独运行。

**验证不主动调用浏览器。** Playwright、headless Chrome 及等价手段都不自行启动；界面与真机效果交给用户验收，只有用户明确要求时才用浏览器。

每修复一个独立问题，完成代码/内容修正和必要验证后单独提交，提交说明写清修复行为和验证结果。

## 4. 本地服务

- 443：HTTPS 生产入口，nginx 终止 TLS 后转发 4014。
- 4014：生产打包静态服务，直读 `dist/`，由 `inoita-game-v2.service` 常驻。
- 4004：本地打包静态服务，`npm run serve` 默认端口。
- 4003：Vite 开发服务，`npm run dev`，代码读源码，`/content` 实时编译。

端口占用先看 `ss -ltnp | grep -E '4003|4004|4014'`，已有监听就复用。4014 读磁盘 `dist/`，`npm run deploy` 构建完即生效；只有静态服务或云存档服务端代码改动才需要重启进程。完整缓存与部署细则见 [部署与服务地址](docs/deployment-and-endpoints.md)。

## 5. 目录

`src/` 游戏源码，分层护栏见 [src/AGENTS.md](src/AGENTS.md)。`public/` 运行时静态资源与 `content/*.json`。`asset-source/` 图集源图（进 Git，不进发布包）。`asset-archive/` 构建裁出的未引用旧图（不进 Git）。`config/` 环境地址。`docs/` 工程 Wiki。`tests/` 平铺单测与 E2E。`tools/` 构建、校验、服务与打包脚本。`deploy/` nginx 配置。`android/` Cefrium Android 壳。`.agents/skills/` Phaser 4 与角色动画技能，`.claude/skills` 是它的软链。

## 6. 性能优化九类总纲

先问四个数：**多久做一次、每次碰多少对象、每次造多少临时对象、占多少内存。** 只要有一项随玩家进度增长，就改成缓存、索引、降频、复用或设上限；一次只改一类并单独提交，在线上入口/APK 实测确认无回退：

- **跑得太勤**：60 FPS 循环只留每帧必需项；AI、寻路、面板按周期或版本号变化才刷新。
- **一次碰太多对象**：只查附近、存活或视野内候选，禁止每帧扫全图。
- **找得太慢**：高频查找建 `Map`/`Set`、空间格或静态索引，禁止 `find` 全表。
- **重复算**：用单调递增修订号通知重算，输入未变直接复用上次结果。
- **不停造垃圾**：每帧热路径零临时对象/闭包分配；飞弹、伤害数字、命中特效走对象池复用。
- **画得太多或反复重建**：方向未变只移坐标不重建图层，纵深未变不写 `depth`，屏外跳过特效。
- **占内存太多**：纹理、音频、衣柜合成外观设租约与 LRU 上限，换图/回菜单及时归还。
- **存档、加载、解析太重**：放进切图、菜单或后台，不进帧循环；自动存档按子系统版本复用快照。
- **内容本身太重**：源图去重装入无损 WebP 图集，构建自动裁剪未引用资源。

## 7. 补丁管理

长期运行时补丁（含 Phaser PR #7420 动态缓冲补丁 P-001）、内容待核项与上线存档修补统一登记在 [docs/patches.md](docs/patches.md)，按该文件的准入标准、Done 清单与退役删除条件执行。
