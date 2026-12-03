# tests

平铺单元测试、487 任务全闭环 E2E 与独立构建烟雾验收。

## 文件与前缀索引

- `tests/*.test.ts`：全部测试入口平铺在根目录，按子系统前缀检索：
  - 架构与文档：`domain-dag-and-session-collaborators`、`composition-services`、`session-*`、`wiki-lint`。
  - 剧情与任务：`quest-e2e-quests`、`quest-e2e-continuous`（487 任务全闭环 E2E，分别单独运行）、`quest-e2e-mechanisms`、`story-*`、`quest-*`、`interaction`、`world-interaction`。
  - 战斗、AI 与职业：`combat-*`、`skill-*`、`action-*`、`buff-*`、`enemy-*`、`party-*`、`mercenary-*`、`spear-class-integration`。
  - 物品与经济：`bag*`、`inventory`、`drops*`、`loot-*`、`reserved-*`、`story-equipment`、`shop*`、`crafting`、`material-gifts`、`lamp-merchant`。
  - 界面、渲染与图集：`dom-*`、`story-menu-interactions`、`world-hud`、`wardrobe`、`texture-lifecycle`、`*-atlas`、`phaser-framebuffer`、`warrior-viewer`。
  - 存档、云端、更新与调试：`save-game`、`saved-game*`、`save-storage-idb`、`cloud-save*`、`endpoints`、`serve-built`、`update-manifest`、`gm-*`。
- `standalone.mjs`（`npm run test:standalone` 独立安装与生产构建验收）与 `content-build-smoke.mjs`（`npm run test:content-build` 编译产物战斗/剧情烟雾测试）。
- `helpers/`、`support/`：共用测试驱动、替身与 E2E 底座（非测试入口）。
- `fixtures/`：`map-prop-baseline.json` 与 `story-actor-ledger.json` 台账基线（变更时须显式更新并说明原因）。

## 红线与不变量

- **平铺入口与可擦除语法**：`tools/test.ts` 只接受 `tests/*.test.ts` 文件参数（不带参数打印用法退出）；Node 直接剥离类型运行 `.ts`，严禁使用 `enum`、`namespace` 与构造函数参数属性。
- **行为契约与替身同步**：断言面向外部可观察行为与状态边界，不绑死私有实现；生产共享接口新增/修改方法时同步补齐测试替身；严禁通过 `.prototype` 反射篡改生产类私有方法。
- **验收纪律**：全量 `npm run test:all` 仅在用户明确要求时执行；自动化测试严禁自行启动浏览器或 headless Chrome。
- **487 E2E 单独运行**：`quest-e2e-quests.test.ts` 与 `quest-e2e-continuous.test.ts` 不进入 `npm run test:all`；分别用 `npm run test:e2e:quests` / `npm run test:e2e:continuous` 运行，`npm run audit:story:full` 会串行跑两者。

## 关联 Wiki 与验证

- 关联概念页：[知识库总目录](../docs/index.md)、[剧情与任务](../docs/story-and-quests.md)、[战斗与 AI](../docs/combat-and-ai.md)。
- 验证：`npm test -- tests/combat.test.ts`；`npm run audit:story`；`npm run test:e2e:quests` / `npm run test:e2e:continuous`（487 E2E，单独运行）；`npm run test:content-build`；`npm run lint:wiki`。
