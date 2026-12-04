# 艾诺迪亚4重制版 漏洞审计修复 第 3~6 波收官报告

- 最终分支：`main`（已推送 `origin/main`）
- 本轮起点：`ea233fa4`；最终 HEAD：`0df4ff4f`
- 本轮提交：39 个（含格式回退与审计记录提交），线性历史
- 边界：按用户最终指令已合并到 `main` 并推送；未部署、未上传、未启动浏览器或 Playwright
- 原始问题清单：`.audit/bug-audit-report.md`（59 条：P0 2 / P1 34 / P2 23）
- 决策台账：`.audit/bug-audit-2026-12-04.tsv`（追加式，未改动前两波历史行）

## 1. 总量与结论

| 分类 | 数量 |
|---|---:|
| 原始问题总数 | 59 |
| 前两波已完成（本轮未重复处理） | 22 |
| 用户明确跳过 | 5 |
| 本轮第 3~6 波完成 | 32 |
| 其中第 3 波 | 16 |
| 其中第 4 波 | 10 |
| 其中第 5 波 | 6 |
| 第 6 波 | 全量门禁、构建、APK 闭环与终审 |

**结论：32 条全部完成并单独提交；全量单测 4121 项中 4117 通过，4 条失败均为基线既有问题；生产构建通过；APK 已按最终代码重建并通过 `verify:apk`；`main` 已推送。**

## 2. 第 3 波（16 条）

| 问题 | 提交 | 结果 |
|---|---|---|
| P1-1 标题页加载失败后重试/返回主菜单卡死 | d832a7c1 | 重试守卫与菜单重启修复 |
| P1-2 600ms 消失结算期间换图，旧图剧情跑到新图 | 06fc3518 | 换图等旧图剧情演完 |
| P1-3 团灭与剧情同帧竞态，读档按钮失效 | 968ff3ad | 团灭后不再叠加剧情，释放 game 锁 |
| P1-10 阵亡主角交任务升级免费满血复活 | 9ce1167c | 经验照发，仅存活时 refill |
| P1-14 GM 穿墙/倍速跨会话继承 | 8ef642df | 离局/装会话复位 |
| P1-24 限帧时钟绕过 200ms 封顶 | 4471d784 | 按 `minFps`/`targetFps`/`inFocus` 封顶 |
| P1-26 `audio.json` 失败导致整局静音 | 106840ef | AudioCatalogRecovery 自动重试 |
| P2-5 阵亡队友残留仇恨虚高 | bb948b87 | 倒地清账本，嘲讽只认 active |
| P1-16 自定义触控整屏挡板盖死摇杆 | d62e4133 | 拆成按控件精准拦截区 |
| P1-17 状态栏 Buff 图标不刷新 | e9a2821d | 每帧差量重读条件列表 |
| P1-18 滚动手势后键盘选不了选项 | 2180c195 | 松手/取消/失焦复位 moved |
| P2-12 放大按钮拖动丢倍数 | 1ee1b231 | 拖动保留 userScale |
| P1-9 Boss 溅射忽略自身仇恨目标 | a984b266 | 改用兼容敌人的 currentTargetOf |
| P2-6 召唤寻点与创建参照坐标不一致 | 3e279183 | 共用施法者坐标，失败不毁旧召唤 |
| P2-18 朝东敌人点击框忽略 mirrorX | 2fd0bfde | 命中框水平翻转 |
| P2-21 换幕插值余量错位导致高刷抖动 | 6340944a | MovementWorld 对齐物理帧余量 |

第 3 波门禁：`typecheck` 通过、`lint:code` 493 文件 0 违规、27 个相关测试文件 284/284 通过。

## 3. 第 4 波（10 条）

| 问题 | 提交 | 结果 |
|---|---|---|
| P1-4 存档菜单背后起剧情并锁死键盘 | c3c5a63e | 存档期间暂挂自动剧情，菜单关闭补演 |
| P2-1 跨图转场丢弃待删敌人记录 | 35744b2e | 新图挂载后消费本图移除命令 |
| P1-7 拉地图失败误报存档损坏 | 73191b41 | 地图错误独立分类，云恢复停批 |
| P2-15 多标签页 401 误清新令牌 | 79ac99f2 | 令牌未变才清除，保留精确汇总 |
| P1-20 标题页弹窗键盘失灵/Esc 中断读档 | 8929b394 | 弹窗接管键盘，加载中吞 Esc |
| P2-11 改名/改密弹窗失焦后 Esc 失效 | ec6d7c02 | 文档级捕获 Esc |
| P2-16 删档/改名写失败静默 | fc36c52f | 可见失败提示 |
| P1-22 输入法拼字被打断、扩展汉字截断 | bf6d601a | 拼字期间不回写，按码点截断 |
| P1-21 商店异步加载抢界面/跨图旧商店 | d5f57c1a | 请求序号 + 会话/世界/地图/界面校验 |
| P2-8 阵亡主角喝泉水空提示并抽干 | 192bcae6 | 按返回值拦截，泉水不消耗 |

第 4 波门禁：`typecheck`、`lint:code` 494 文件 0 违规，相关测试 480 项中 476 通过，4 条基线失败。

## 4. 第 5 波（6 条）

| 问题 | 提交 | 结果 |
|---|---|---|
| P1-11 背包喝药误用查看角色 | c918f208 | 改用当前操控角色并提示不可用 |
| P1-19 拖拽后键盘整局无法选物 | d540a0e4 | 只抑制本次松手点击 |
| P1-28 并发外观准备取消/pin 串台 | ef962bd3 | 按调用方隔离，等待者计数保护 pin |
| P2-13 “全部”按钮盖住“+”右缘 | bd5f5aa8 | 数量行三按钮互不重叠 |
| P2-19 延迟释放贴图不扣字节账 | f361025c | 真正移除时结账，clear 归零 |
| P2-10 删除两条未实现卷轴 | d83de6b4 | 删定义/保留表/掉落；按用户要求保持 `SAVE_FORMAT=1`，不升版本 |

P2-10 后续：`a512e2f2`、`97f625be` 是升格式方向的中间提交；用户随后明确要求存档保持 format 1，`da6f151f` 把 `SAVE_FORMAT` 改回 1，并删除只为升格式服务的离线清洗脚本。测试契约同步 `851ef91c`、`2a2c1edf`、`fcef7e49`。

第 5 波门禁：`typecheck`、`typecheck:tools`、`lint:code` 495 文件 0 违规、`lint:wiki`、`validate:content` 全过；相关测试 471 项中 469 通过，仅 2 条基线失败；`audit:assets --dist public` 保留 1579 / 归档 0（默认命令当时指向陈旧 `dist/`，构建后已复跑通过）。

## 5. 第 6 波：全量门禁、构建与 APK

- 全量单测：`npm run test:all`，**4121 tests / 4117 pass / 4 fail**；4 条均为基线既有，无新增回归。
- `npm run typecheck`：通过。
- `npm run typecheck:tools`：通过。
- `npm run lint:code`：495 个 TS 文件，0 违规。
- `npm run lint:wiki`：13 篇概念页、20 个 AGENTS.md，全部路径/命令/链接有效。
- `npm run validate:content`：maps 416，assets 12579。
- `npm run build`：`BUILD_EXIT=0`；`dist/` 138 MB；素材保留 1579 / 归档 0；更新清单已签名。
- `npm run audit:assets`（构建后）：通过，保留 1579 / 归档 0。
- `npm run apk -- --skip-web`：见下方“APK 结果”。
- `npm run verify:apk`：见下方“APK 结果”。

### 基线既有失败（未修改、未混入本次回归）

1. `tests/story-director-core.test.ts`：`任务就绪恢复交付人后请求一次世界投影`
2. `tests/story-director-core.test.ts`：`演出进行中恢复交付人时，等交还操作权后再投影`
3. `tests/story-menu-interactions.test.ts`：`dragging a save slot scrolls instead of saving or confirming an overwrite`
4. `tests/story-menu-interactions.test.ts`：`dragging a load slot scrolls instead of asking to load, and a tap afterwards still asks`

这 4 条在本轮相关改动合入前的集成 HEAD 上已独立复现。

### APK 结果

- 首次 `npm run apk -- --skip-web` 在 `:app:packageRelease` 因
  `android/keystore.properties` 的密码与 `~/.config/inoita/android-release.jks` 不匹配而失败。
- 按用户指引，从 `/home/sunflower/workspace/gameworkspace/inoita-game/android/keystore.properties`
  恢复了正确密码（`keytool -list` exit 0）。
- 存档格式改回 1 后，重新构建 `dist/` 并重建 APK。最终产物：
  `apk-out/Inotia-4-2.0.0.apk`，276.3 MB，
  sha256 `037fcb7d68eb35463aa82c6c8eabda9d32a16c89cd813e88ef1be7dfc0e3deee`，versionCode 20，
  源码 `0df4ff4f`。
- `npm run verify:apk`：全部检查通过（应用名/版本/minSdk/targetSdk/启动 Activity/权限/横屏/
  软键盘/诊断网络安全策略/Cefrium/内置内容服务/arm64/更新指针与清单签名/
  2361 个清单文件哈希/2367 个游戏文件与 dist 逐字节一致/入口 index.html）。
- 签名属性文件在 `.gitignore` 内，未进 Git。

## 6. 文档同步

P2-10 删除了两条卷轴，最终保持 `SAVE_FORMAT=1`，已同步：

- `AGENTS.md`、`src/domain/AGENTS.md`：`SAVE_FORMAT = 1`（兼容现有云存档）
- `docs/index.md`、`docs/items-and-economy.md`、`docs/save-and-cloud.md`、`docs/log.md`
- `public/assets/ui/menu-icons.*` 与 `src/generated/icon-atlas.ts` 已重建（452 帧）

其余条目为单点修复且未改契约，按项目规则只写提交说明。

## 7. 云存档处理结果

- 云存档文件最终保持 **format 1**。处理过程中曾按“直接改云档”的指令升到 2，用户随后明确要求版本保持 1，于是从备份恢复为 format 1，并把客户端代码改回 1。
- 备份：`.cloud-save/saves.backup-20261204T135902Z`（11 个文件，全部 format 1）。
- 当前 `.cloud-save/saves/*`：11 个文件，全部信封 `version=1`、`format=1`、`game.format=1`，废卷轴引用 0。
- 服务端读取路径已验证：`createCloudSaveStore({dataDir:'.cloud-save'})` 的 `listSaves` 返回 11 条且 `format=1`，`downloadSave(account, 0)` 返回 `game.format=1` 的存档。云存档服务按请求读磁盘，无需重启。
- 客户端：`src/domain/save-game.ts` 的 `SAVE_FORMAT=1`，`saveFormatStatus(1)` 返回 `ok`；网页 `dist/` 与 APK 均按该代码重建。进游戏下载云存档可用，版本保持 1。
- 本地 IndexedDB 旧档无需迁移，仍是 format 1；用云存档覆盖本地即可保留进度。

## 8. Attention（reviewed by fable）

1. **存档格式最终保持 1，不再是破坏性变更。** 云档与本地旧档都按 format 1 读取；11 个云档已恢复为 format 1，客户端与 APK 均已按 1 重建。
2. **离线清洗脚本已删除。** 它只是为升到 format 2 服务的；格式保持 1 后没有正确语义，因此随 `da6f151f` 一并移除。
3. **第 1~2 波台账哈希是重放前的分支提交，不在集成历史上。** 异构终审用 `git patch-id` 逐个比对，18 个补丁与集成提交一一对应，功能证据成立；按台账哈希无法直接 bisect。
4. **P1-2 的 `changingMap` 复位边界。** “等待期间地图已被别处改变”的提前返回分支没有复位 `changingMap`；当前所有换图路径都会重启场景并由 `init()` 复位，低概率；若将来出现不重启场景的换图路径，需补复位。
5. **P1-4 的模态独占范围。** `modalExclusive()` 在菜单打开时一律不再独占；已覆盖“剧情选项叠菜单”，但“加载/报错遮罩叠菜单”未覆盖，按键可能同时落到菜单层。实际触发面小。
6. **其他已记录残留：** P2-6 真实创建失败时起手已扣的蓝/冷却无法回退；P1-17 每逻辑帧重建条件列表的有界小分配；P1-19 0ms 宏任务解除抑制在 Esc/失焦取消后的边界；P1-28 所有调用方取消仍会跑完共享加载；P1-7 检查点恢复仍直接抛地图原始错误；P2-1 仅覆盖正常 world-entry 路径；P1-21 地图更新晚于商店加载的窄窗口；P2-15 客户端直接采用另一标签页令牌不额外校验；P1-26 固定 5 秒重试无退避。

## 9. 分支与后续

- 最终分支 `main`，HEAD `0df4ff4f`，已推送 `origin/main`，本地与远程一致。
- 已删除 16 个 `audit/*` 临时分支和 15 个旧工作树，只保留 `main` 一个工作树；远程没有多余分支。
- 工作树干净。
- 待用户验收：界面/真机触感、APK 安装与热更新。
