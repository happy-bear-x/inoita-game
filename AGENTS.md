# 艾诺迪亚4重制版 开发规则

Phaser 4.2.1 + TypeScript 的艾诺迪亚4重制版。源码、内容、素材和测试都在本仓库内。

**游戏行为以 `src/`、`public/content/` 和 `tests/` 为准。** 规则不清楚时先查 [LLM Wiki 总目录](docs/index.md)，再读对应源码、内容定义和测试；不要依赖仓库外的资料。

## 规则层级与分支

- 本文件是全局宪法；各代码与配置目录的 `AGENTS.md` 只写该目录的**文件职责、不可逾越的依赖/状态红线与验证命令**，不整段复制全局规则，也严禁把单次修 Bug 的过程流水账堆进 `AGENTS.md`。
- **默认在 `main` 分支开发。** 没有特殊要求时改动直接提交到 `main`；只有用户主动要求时才新建或切换到其他分支。
- 冲突时以离被改文件最近的 `AGENTS.md` 为准；聊天里的明确指令优先。
- 每个含 `AGENTS.md` 的目录同时有一个指向它的 `CLAUDE.md` 符号链接。规则只改 `AGENTS.md`，`CLAUDE.md` 不单独维护；新增代码子目录时成对补齐。

## LLM Wiki 知识库协议（Schema）

本仓库采用编译型 **LLM Wiki** 管理跨模块工程知识，分三层协同：

1. **权威事实源（Truth）**：`src/`、`public/content/`、`tests/`、`tools/`、`android/`、`config/`。
2. **编译型知识库（Wiki，`docs/`）**：跨文件心智模型、状态所有权、子系统契约与平台运维说明。全局唯一入口为 [docs/index.md](docs/index.md)，演进审计日志为 [docs/log.md](docs/log.md)，每篇概念页顶部带标准 YAML Frontmatter（`type`、`title`、`updated`、`sources`、`related`）。
3. **目录护栏（`AGENTS.md`）**：根与子目录的精简边界契约，与对应 Wiki 概念页双向互链。

Agent 在日常开发中严格遵循三个动作：

- **Query（开发前查阅）**：接手不熟悉的模块或跨模块任务时，先读 [docs/index.md](docs/index.md) 按任务路由定位 1–2 篇概念页与目标子目录 `AGENTS.md`，再顺着页头 `sources` 直达源码与测试，避免全仓盲搜。
- **Ingest / Update（变更后编译）**：当架构分层、状态所有权、内容字段契约、构建/部署链路或跨模块规则发生变化时，把最新事实**编译整合进对应的 `docs/*.md` 概念页**（更新正文与页头 `updated` / `sources`），目录职责或核心入口变化同步更新局部 `AGENTS.md` 与 `docs/index.md`，并在 `docs/log.md` 追加一条记录。目录 `AGENTS.md` 超过 15 个文件时按「职责分组 + 核心入口/命名前缀」索引（不手工抄全辅助文件名），每条红线独立成行且严控行数上限；正文与标题只保留游戏/协议不变量数字，不写死会随文件增删漂移的页面数、协作者数或技能数。纯单点缺陷修复且未改变既有契约时，写清测试与 Git 提交说明即可，不向 Wiki 或 `AGENTS.md` 塞碎片补丁记录。一次性排查交接做完即删，不进 `docs/`。
- **Lint（巡检门禁）**：改动任何 `docs/*.md`、`AGENTS.md`、`README*.md` 或重命名/删除核心源码路径后，运行 `npm run lint:wiki`（`npm run deploy` 与 `npm run release:story` 会自动执行），确保 Frontmatter、源码锚点、正文代码路径、`npm run` 命令名、零孤儿页、双向互链、体量上限与 `CLAUDE.md` 软链全部通过；发现陈腐矛盾时直接修正，不留“已废弃”墓碑。

## 沟通

讨论剧情直接使用游戏里的任务名。重名时，用任务组、地点或阶段区分。参与剧情推进但不显示在任务日志里的任务，统一称为“日志外任务”。

面向用户的解释里禁止直接使用未经解释的内部简称。先用日常语言说清它解决什么问题，再出现技术词：

- 「同值短路」要说成「值没变就直接跳过后面的写入」。
- 「增量更新」要说成「只改变化的部分，没变的不重建」。
- 「常驻包」「IR」这类词，第一次出现必须紧跟一句人话解释。
- 代码、测试和提交信息可以用准确的技术词；对话和给用户看的文档要先让人看懂。

## 1. 按画面职责选择实现层

屏幕界面的文字、图片、按钮、滚动、拖拽和布局编辑由 DOM、CSS 与必要的 SVG 承担。地图、角色、镜头、物理、角色头顶血条、伤害数字和战斗特效由 Phaser 承担。游戏世界实现优先用 Phaser 4.2.1 内置 API，再查 `.agents/skills/` 技能和对应版本文档。场景只编排生命周期，游戏规则保持在领域层。分层与无环依赖方向见 [src/AGENTS.md](src/AGENTS.md) 与 [架构总览](docs/architecture.md)。

引擎版本以 `package.json` 为准；升级 Phaser 时先核对 [补丁管理](docs/patches.md) 中的 P-001 锚点，再同步更新 `README.md`、`README.zh-CN.md` 和本规则。

## 2. 先定义游戏语义，再写实现代码

游戏代码里只出现有语义的名字，不出现解析过程的中间产物（如动画叫 `walk-east` / `idle-south`，地图属性叫 `blocked` / `exits` / `entities`，剧情行为叫 `dialogue` / `choice`）。

- **工程自包含**：运行、测试和普通构建只读取本仓库的源码、`public/`、`asset-source/` 和测试。
- **素材优先用原版**：素材缺失时先查 `../inoita` 工程的原版图集与切片表；没有就用该工程里的逆向技能从原版 APK 提取；确实没有时单独汇报缺口，不用临时生成图或职业图冒充。取到的素材复制进本仓库，构建仍只读本仓库。角色动作与武器像素特效制作先读 [角色动画工坊技能](.agents/skills/character-animation-craft/SKILL.md)。
- **内容直接在本仓库维护**：`public/content/` 是剧情、任务、地图和战斗数据的唯一源文件。发现和原版不一致时，去 `../inoita` 对照原版实现和素材，把修正直接写进本仓库的 JSON、类型或代码。增删物品定义时，同步核对剧情与掉落引用和背包分类统计（细则见 [物品与经济系统](docs/items-and-economy.md)）。
- **剧情独立创作**：`public/content/campaign.json` 是剧情、任务和角色摆放的源文件；新增字段先定义游戏含义、单位和消费方式，内容加载和构建共用校验器（细则见 [剧情与任务](docs/story-and-quests.md)）。
- **首次发行的存档格式为 1，正式版不兼容任何旧存档**：默认从空槽开始，本地（IndexedDB）与云端均读写当前格式（`SAVE_FORMAT = 1（开发期）`）；已有正式存档后结构变化直接递增 `SAVE_FORMAT`，旧格式不再读取，不写迁移代码（细则见 [本地存档与云存档](docs/save-and-cloud.md)）。
- **服务地址分开发与部署**：网页始终同源，不硬编码域名；Android 壳由内置内容服务在页面脚本前注入 `__inoitaEndpoints` 和原生桥，环境根地址统一维护在 `config/endpoints.json`（细则见 [部署与服务地址](docs/deployment-and-endpoints.md) 与 [Android 宿主与热更新](docs/android-and-update.md)）。

## 3. 测试与验证

默认按本次改动的行为和直接依赖选择相关测试文件：

```bash
npm test -- tests/combat.test.ts
```

该命令先做一次类型检查，再用 `node:test` 运行指定文件；不带文件参数时输出用法并退出。自动化测试平铺在 `tests/*.test.ts`（写法见 [tests/AGENTS.md](tests/AGENTS.md)）。

- TypeScript 改动需要类型检查；没有相关用例时运行 `npm run typecheck`（`tools/` 脚本改完运行 `npm run typecheck:tools`）。
- 源码或工具结构调整后运行 `npm run lint:code`（检查显式 `any`、空 `catch`、`@ts-*` 抑制、内联 `import(...)` 类型、直访 WebStorage、行数与圈复杂度上限及可擦除语法）。
- 内容、校验器或素材引用有变化时运行 `npm run validate:content`。
- 素材引用或图集映射变化时运行 `npm run audit:assets`（只检查保留集，不移动文件）。
- 内容构建链路（`tools/content-build.ts`、`tools/content-manifest.ts`、`tools/build.ts`）变化时运行 `npm run test:content-build`。
- 文档、`AGENTS.md` 或被引用源码路径变化时运行 `npm run lint:wiki`（`npm run deploy` 与 `npm run release:story` 自动串行拦截）。
- 相关检查通过后继续完成任务；只有新改动、新失败或尚未解决的疑点才扩大测试。全量单测 `npm run test:all`（不含两条 487 任务 E2E）仅在用户明确要求时运行；487 E2E 分别用 `npm run test:e2e:quests` / `npm run test:e2e:continuous` 单独运行；独立安装验收用 `npm run test:standalone`。

**验证不主动调用浏览器。** Playwright、headless Chrome 及等价手段都不自行启动；界面与真机运行效果交给用户验收，只有用户明确要求时才用浏览器。

每修复一个独立问题，完成代码/内容修正及必要验证后单独创建 Git 提交，提交说明写清修复行为和验证结果。

## 4. 本地服务与端口

| 端口 | 服务 | 启动方式 | 地址 |
|---|---|---|---|
| 443 | HTTPS 生产入口（nginx 终止 TLS，转发到 4014） | 系统 nginx | https://catgo.online/ |
| 4014 | 生产打包静态服务（直读 `dist/`，仅本机） | `inoita-game-v2.service` | http://127.0.0.1:4014/ |
| 4004 | 本地打包静态服务（直读 `dist/`，`npm run serve` 默认） | `npm run serve` | http://127.0.0.1:4004/ |
| 4003 | Vite 开发服务（代码读源码，`/content` 实时编译） | `npm run dev` | http://localhost:4003/ |

不确定端口占用时先执行 `ss -ltnp | grep -E '4003|4004|4014'`；已有监听直接复用，不要重复启动撞端口。4014 直接读磁盘 `dist/`，前端与内容 `npm run deploy` 构建完即生效，仅静态服务/云存档服务端代码改动才需重启进程。完整部署与缓存细则见 [部署与服务地址](docs/deployment-and-endpoints.md)。

## 5. 目录导航

```text
package.json           依赖与命令；Phaser 版本以这里为准
index.html             页面入口，Vite 从这里打包
vite.config.ts         开发服务 4003；打包产物放 dist/
tsconfig.json          类型检查；只用可擦除语法，测试用 node --test 直接跑 .ts
tsconfig.tools.json    tools/ 独立 TypeScript 检查配置 (npm run typecheck:tools)
docs/                  LLM Wiki 编译型工程知识库（总入口见 docs/index.md，日志见 docs/log.md）
src/                   游戏源码（分层护栏见 src/AGENTS.md）
  app.ts / main.ts     运行上下文与瘦装配根
  session-lifecycle.ts 纯 TS 会话、读档交接（session-handover）、压测（pressure-lifecycle）与 GM 桥接（gm-session-bridge）协调群
  application/         端口契约、内容加载/校验、存档与浏览器适配（AGENTS.md）
  domain/              会话、剧情、任务、通行、战斗与物品纯规则（AGENTS.md）
  scenes/              Phaser 场景生命周期与零 Phaser 世界协作者（AGENTS.md）
  rendering/           世界、纸娃娃衣柜、战斗表现与贴图租约（AGENTS.md）
  ui/                  布局、控制器与 dom/panels/hud/phaser 四子层（AGENTS.md）
  debug/               GM 动作层与因果任务跳转推导（AGENTS.md）
  generated/           五类图集紧凑映射生成物（AGENTS.md）
public/                运行时静态资源（图集页、地图、音频）与 content/*.json 唯一内容源
asset-source/          图集打包与内容去重用的原始源图（进 Git，不进发布包）
asset-archive/         构建裁剪移出的未引用运行时旧图副本（不进 Git）
config/                环境服务根地址 endpoints.json（AGENTS.md）
tests/                 平铺单元测试、helpers/ 与 support/ 闭环底座（AGENTS.md）
tools/                 构建、内容编译、图集、静态服务、云存档、热更新、APK 与 lint-wiki（AGENTS.md）
deploy/                nginx 站点配置（入口 deploy/nginx/catgo.online-web.conf）
android/               自带 Chromium 156 的 Cefrium Android 壳（AGENTS.md）
.agents/skills/        Phaser 4 技能集与角色动画工坊技能（.claude/skills 软链同步）
```

## 6. 常用命令

```bash
npm test -- tests/combat.test.ts   # 类型检查 + 指定用例
npm run typecheck                  # 只做类型检查
npm run typecheck:tools            # 校验 tools/ TypeScript CLI 与工具脚本
npm run lint:code                  # AST 静态门禁（any/空 catch/@ts 抑制/内联 import 类型/直访存储/行数与圈复杂度）
npm run lint:wiki                  # 校验 Wiki frontmatter、路径/命令锚点、互链、体量上限与软链
npm run validate:content           # 内容、校验器或素材引用变化时
npm run audit:assets               # 只检查素材保留集，不裁剪
npm run atlas:all                  # 重新生成图标/物件/界面/特效/角色全部无损 WebP 图集
npm run test:content-build         # 真实内容编译后跑最小战斗与剧情节点
npm run report:assets              # 素材源重复与生产构建口径报告
npm run audit:story                # 剧情角色台账与舞台演出内容审计
npm run audit:story:full           # 剧情审计 + 两条 487 E2E 串行回归
npm run release:story              # 剧情发版门禁：工具类型 + 代码/Wiki 巡检 + 内容校验 + 全闭环审计 + 存档测试 + 构建
npm run diag:list                  # 查看最近的手机端/客户端诊断会话
npm run diag:session -- <会话 id>   # 查看单个诊断会话完整时间线
npm run test:all                   # 用户明确要求全量单元测试时（不含 487 E2E）
npm run test:e2e:quests            # 487 任务逐一独立闭环 E2E（单独运行）
npm run test:e2e:continuous        # 487 任务一镜到底连续通关 E2E（单独运行）
npm run test:standalone            # 独立安装、类型检查与构建验收
npm run build                      # 校验、编译替换 dist/，并将未引用素材移入 asset-archive/
npm run build -- --no-prune        # 保留全部素材，仅执行引用检查
npm run deploy                     # 类型检查 + 代码/Wiki 巡检 + 构建 + 核对线上 HTTPS 入口与热更清单签名
npm run serve                      # 前台启动本地打包静态服务（默认 4004）
npm run dev                        # 启动开发服务器 http://localhost:4003/
npm run apk                        # 打包 Android 安装包（Cefrium/Chromium 156，需 JDK 25）
npm run verify:apk                 # 校验 APK 产物
npm run update:key                 # 首次生成热更新签名密钥（私钥在仓库外）
npm run patch:phaser               # 手动应用 Phaser 4.2.1 动态缓冲与帧缓冲清理补丁（P-001）
npm run verify:update -- --apk <APK 路径> --url <线上基址>
```

## 7. 性能优化九类总纲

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

## 8. 补丁管理

长期运行时补丁（含 Phaser PR #7420 动态缓冲补丁 P-001）、内容待核项与上线存档修补统一登记在 [docs/patches.md](docs/patches.md)，严格按该文件的准入标准、Done 清单与退役删除条件执行。
