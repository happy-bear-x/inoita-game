# src/rendering

把 `domain` 的状态画到 Phaser 里：角色、地图、战斗表现和界面特效。

## 文件

- 角色/移动：`characters.ts`、`arcade-movement.ts`、`movement-world.ts`、`movement-interpolation.ts`、`character-visibility.ts`（定义结构化 `StealthVisualTarget` 接口，零反向依赖 `characters.ts`）、`control-skin.ts`、`depths.ts`。
- 地图/资源：`map-layers.ts`、`map-assets.ts`、`prop-atlas.ts`、`scene-assets.ts`、`character-atlas.ts`、`story-map-view.ts`。
- 资源所有权：`appearance-ownership.ts`、`texture-lifecycle.ts`。
- 战斗表现：`combat-presenter.ts`、`combat-effects.ts`、`combat-feedback.ts`、`combat-outcomes.ts`、`combat-assets.ts`、`combat-asset-descriptors.ts`、`resident-combat-assets.ts`、`combat-status-visuals.ts`、`combat-visual-coverage.ts`、`buff-loop-renderer.ts`、`state-markers.ts`、`status-color.ts`、`status-hud.ts`、`overhead-status.ts`、`target-focus.ts`、`target-focus-assets.ts`、`target-focus-pulse.ts`（`combat-status-visuals.ts` 的 `CombatStatusVisuals` 承担目标焦点脉冲、敌人点击矩形 `enemyTapRect`、头顶状态条目、Buff 持续特效与状态标记的帧同步）。
- 剧情/其他：`story-presenter.ts`（导出结构化 `StoryWorldHost`、`StoryStageHost` 接口，零反向依赖 `scenes/`）、`ground-loot.ts`、`pickup-messages.ts`、`quest-marker.ts`、`wardrobe.ts`、`outfit-pool.ts`、`composition-budget.ts`、`wardrobe-cache.ts`、`effects.ts`、`effect-animations.ts`、`effect-colors.ts`、`blend-modes.ts`、`webgl-recovery.ts`。

## 规则

- 剧情更换外观时，正常播放和跳过都刷新主角、队员和剧情刚指定外观的人物。场景快照中其余人物的外观继续沿用。
- 本目录读取 `domain` 状态并绘制，规则变化和存档写入留在 `domain` 与 `application`。DOM 拾取提示（`pickup-messages.ts`）允许依赖 `ui/dom` 与 `ui/viewport`，这是现有例外，不扩大。
- 屏幕 HUD 的场景暂停、睡眠与恢复状态同步由 `ui/hud/scene-activity.ts`（`SceneActivity`）承接，`WorldHud` 统一装配并清理。
- 拾取提示是画布外的 DOM 元素，每帧按当前镜头投影定位。
- **脚下选中圈常驻。** `TargetFocus` 的绿圈跟当前受控角色，红圈优先跟该角色的动作/选中目标；移动清掉选择后回退到队友正在打的目标，最后退到队伍集火目标，佣兵继续攻击时圈不会消失。换目标后按原版 17 帧（30fps，约 567ms）做 80%..130% 缩放脉冲，之后常亮；脉冲按真实耗时推进，120/144Hz 屏不会播得更快。位置用 `displayPosition` 的脚点，深度取 `y - 0.5`，画在角色脚下；两张 24×18 小图不进 UI 图集，按原始路径走公共常驻包，切图与战斗结束都不释放。
- **头顶任务图标画在独立高深度层。** `quest-marker.ts` 的 `QuestMarker` 是世界场景自己的图片，深度 `10001`，高于树冠 `10000` 和前景物件；位置由 `WorldScene` 只对有标记的角色更新，舞台遮挡和人物显隐同步到图标。只有任务状态变化时换图，不逐帧扫全图。三张状态图进共享入口素材，小地图那份 DOM 图片另由资源池持有。
- 屏幕状态栏与小地图的图片由 DOM 资源池持有，布局共用 `controlViewport()` 返回的屏幕 CSS 宽高与安全区；地图贴图计划只为头顶血条保留 `overhead-frame` 和 `overhead-leader`。
- **职业与伙伴基础动作在标题页预载，技能动作按已学技能补齐。** `residentCombatAssets` 的 `baseOnlyClasses`/`baseOnlyCompanions` 只装非 `skill-` 动作；标题页公共预载所有职业与伙伴的基础动作。进图常驻包只传主角与已拥有成员的 `classIds`，这些职业的完整动作整套常驻；未拥有成员的技能动作不常驻，已学技能特效、召唤物和图标按技能配置补齐。构建期省略这些过滤，保留全量覆盖校验。
- 地图入口只扫描本次可能播放的剧情脚本来准备舞台演员；调用方未指定脚本时覆盖全部剧情。
- 地图和对白先加载演员的待机、行走与快照当前动作；剧情姿态和特效在实际执行前加载，跳过不等待画面，补画按快照恢复所需动作。敌人战斗素材仍覆盖其技能与递归召唤物。
- 角色图片按像素和切帧共用；全局动画另按帧数、帧率和循环方式登记，图片最后释放时清掉引用它的全部动画。
- **角色动作按页图集加载，页是纹理与常驻的单位。** 内容里的角色图层文件经 `character-atlas.ts` 映射到图集页；`file` 为空的换装动态纹理继续按图层键取图，不进图集。同一页装多个角色/动作，常驻包只要引用其中任一帧，整页就随常驻租约保留，不按帧拆分常驻；关卡结束释放页时，按全局动画记账清掉引用该页的角色/特效动画，下次播放发现帧失效再重建。动画缓存的身份要包含规范文件，不能只用页键，否则同页不同长条图会被误复用。
- **合成外观按游戏会话共用。** `OutfitPool` 按基础外观、配方和动作集合复用纹理与在途合成；`Wardrobe` 持有场景使用权，角色画面通过 `appearance-ownership.ts` 独立借住合成外观；衣柜关闭与角色销毁分别归还自己的使用权。缓存上限 8 套，正在使用或准备中的结果受保护；换会话清理旧池。缓存持有原始部件贴图，图形上下文恢复后仍可重绘。
- 外观缓存同时按颜色与模板缓冲估算 64 MiB 预算，创建新动作前优先释放闲置外观；在用和在途结果受保护。合成图片宽高按设备纹理/绘图缓冲限制检查，按引擎实际偶数尺寸记账。失败诊断记录演员、动作、宽高、设备上限、已分配估算量与上下文状态。
- 绘图上下文丢失时，外观合成等待引擎恢复，最多 15 秒；场景退出或最后一个请求取消立即结束等待。恢复后已完成且在用的外观原地重画，在途合成丢弃全部半成品后重试，最多重试两次；每次让帧和提交后核对恢复代次，完整合成后才交付。
- 外观配方与动作集合相同时直接复用本场景已持有的结果。合成按约 4ms 的工作段让出绘制，每次提交最多 128 个部件；等待下一帧的时间不算进下一段预算。取消最后一个请求时清理尚未交付的纹理，包括已经合成完成但调用方尚未接手的结果。
- `OutfitPool` 独立持有已加载的动作姿势；进图预热与合成共用同一份请求和结果，按池生命周期保留，清理时释放，不写回跨会话共用的衣柜目录。
- **衣柜预览只合成 `idle-south`，招募后再预拼整套。** 队伍面板选中时只准备预览需要的姿势；招募确认后用 `preparePartyMember(...,{full:true,pin:true})` 预拼整套并保留，最多 pin 两套，上阵/进战斗直接复用。伙伴外观走 `wardrobe-cache.ts` 的全局 LRU（上限 8 套），切换成员不会无上限堆积。
- **剧情舞台快照共享演员外观引用。** `story-presenter` 只复制演员外壳，外观对象按引用共享；开发/测试模式冻结外观，任何原地改外观都会立刻报错。不要为了“保险”恢复逐角色深拷贝。
- **舞台快照按抓取时的真实画面生成。** 镜头滚动、角色位置、可见性和动画帧/播放状态都可能在没有替换逻辑舞台的情况下变化；`captureStage` 每次都要从当前 Scene 读取，不能只按逻辑状态缓存整份快照。
- **跳过剧情只推进逻辑舞台。** 首次切入跳过前先抓取当前实际坐标和镜头；舞台启动、地图与演员素材准备期间也能取消画面等待，迟到结果按取消信号和版本检查清理。跳过信号中止后，`StoryPresenter` 只改逻辑快照（舞台解析、演员坐标与显隐），不重建地图和角色；选择或任务弹窗之前由 `flushStage` 按逻辑快照补画一次，补画期间由 `setBackdrop` 盖全屏黑底遮住加载过程，补完撤掉黑底露出对应画面。`flushStage` 必须走正常舞台加载，缺的贴图、角色和衣柜资源当场补齐；新增演出动作时要同时决定它在跳过路径里改哪些逻辑状态。读档后立即跳过也恢复各张已准备地图上的角色位置，以及当时的音乐和环境音。
- 剧情收放武器时，`town-pose` 通过 `StoryStageScene.refreshActorAppearance` 只刷新主角外观。途中跳过就取消本次外观准备，按新的持武姿态继续剧情。其他场景仍可使用同一套装备外观。正常播放时如果单独刷新失败，再重建舞台。
- 剧情走位开始前按实际舞台地形确定终点，正常播放、开场跳过和途中跳过共用该点。角色、跟随镜头和舞台快照一起落位。跳过没有画面时先用 `storyWalkOrigin` 把逻辑坐标还原成正常落位会站上的位置，和正常播放从同一个可站点解析。未绘制的舞台只借用地图数据，临时导航随换图或演出结束释放。
- 跳过期间继续执行音乐切换和停音命令，让后续画面与正式世界继承正确的声音状态。
- 舞台快照保存地图褪色开关，重建舞台和跳过后补画时恢复色调。
- **队伍单位被内容机关压住时要能自愈。** 火焰、路障、宝箱这类不会自己移动的 `content` 实体算落位障碍；移动自愈、GM 脱困和强制位移都要按整盒避开所有角色，不能只看地形。
- **位置平滑只登记会动的角色。** 静态 NPC、宝箱、门不进入插值采样，静态深度在注册和落位时写一次；会动角色和临时获得移动意图的静态角色才进入采样与每帧深度遍历。采样点复用共用坐标，位置没变或禁用时把 previous/current 收敛到当前点；瞬移、移除、重新启用和停下时清理或收敛移动名单。
- **通行查询复用形状与脚点坐标。** `MovementWorld` 在碰撞盒和翻转不变时交回同一个 `NavigationShape`；高频查询用 `positionInto` 把脚点写进调用方坐标，不再每次新建两层对象。
- **强制位移只接受整个身体站得住的落点。** 脚点可站但身体压墙的兜底会制造卡墙，不要恢复；找不到落点时由技能层朝目标方向退到最远可站点。
- 动画名用游戏概念：`walk-east`、`idle-south`，不拼接帧号或方向偏移。
- 受击闪光结束后重新应用当前状态颜色；没有状态颜色时关闭颜色滤镜。图层、逻辑帧或状态未变也要恢复。
- 角色切动作按图层位置复用 Sprite，只增删数量变化的部分；每次接手仍换新 `layers` 数组，旧动作按数组身份判断能否收尾。切换清理旧动作的完成监听，保留潜行透明度、状态色和连续行走进度。
- 每个角色 Sprite 最多缓存一套本地动作序列，纹理、帧序或时长变化时替换；普通源纹理保留到缓存释放，合成外观继续由 `OutfitPool` 管理。换外观与销毁时清掉局部动画和使用权。
- 沿用现有纹理、depth、filter 的组织方式；Phaser 4 写法以 `.agents/skills/` 和 4.2.1 文档为准。
- **飞行物方向不变时只更新位置。** `renderFlight` 在 heading 未变时不要 `removeAll` 重画特效层；只有换向才切 clip。纵坐标对应的 depth 没变时跳过写入，水平飞行不重复触发显示列表排序。
- **持续增益循环特效复用容器。** `BuffLoopRenderer` 复用 Set、数组和特效编号，成员未变时只推进帧龄；视觉结果仍按角色隔离，视觉替换、特效销毁、层序变化和素材迟到就绪时重新同步。
- **技能资源按使用者持有完整清单。** `loadSceneAssets` 内部只下载缺失项，调用方登记全部所需资源；新清单准备成功且仍对应当前技能与装备时，先安装新使用权再释放旧清单，离队和关图释放对应使用者。
- 职业人物贴图保留基础动作与已学技能四向动画；敌人和召唤物按普攻连段、技能自定义动作及指令动作准备，递归包含伙伴成长和追击动作中的召唤物。
- **特效图集动画按全局 AnimationManager 记账。** Phaser 的 `anims`/`textures` 是全游戏共用；纹理最后一个租约释放时，必须按全局动画表删掉所有引用其 Frame 的特效动画。播放前发现帧已失效要删掉重建（`effects.ts`），不能直接播旧动画。
- **删纹理前先看画面是否还在用它。** 租约只统计加载方，菜单预览、旧场景对象这些画面使用方没有租约。租约归零统一走 `texture-lifecycle.ts` 的 `releaseTextureWhenUnused`：扫描仍可见的场景与容器，有引用就推迟到帧后检查，引用消失再删，并记 `texture-retained`。其余直接删除的路径必须自己保证引用者已经不在了：地图图层先销毁图片再删合成贴图，补帧重建前确认没有其他租约，纹理创建失败时只回滚本次新建的那张。
- **角色画面直接持有合成外观。** `OutfitPool` 按外观对象在 `appearance-ownership.ts` 登记借用入口；`characters.ts` 在创建或更换图层前取得使用权，替换成功后归还旧外观，容器销毁时归还当前外观。隐藏或暂停仍保留；池清理后已有角色可继续持有，旧外观不能再创建新角色。部分图层替换失败先销毁画面再释放，普通图集继续按动画与素材租约持有。预览的单动作外观与世界整套外观分别准备。
- **看不见的命中和过多的暴击装饰不再生成。** `CombatFeedback.show` 先按镜头可视区外扩 520px 判断目标位置；镜头外直接跳过特效和数字。同一帧、同一出手者的多次命中传同一个 `decorationGroup`，一组只放一次光环和爆闪（落在该组第一个暴击目标上）；同帧装饰总量仍以 8 个封顶，主体冲击与伤害数字按目标逐个生成，避免范围暴击把整屏填满。
- **命中特效和伤害数字复用容器与动画。** 命中特效走 `EffectPool`：同一片段播完只隐藏，下次从第 0 帧重播同一批 Sprite。伤害数字按「一个数字一个容器」组织：容器里每位数字一个精灵，位数变化只增减精灵，容器在 `CombatFeedback` 内复用；数字动画按「图集页 + 帧序列 + 帧率」在全局动画表里只建一次，帧表和动画键按同一身份缓存，命中时不再重建；每次命中的反馈计划只算一遍。进图装配战斗时先 `warm()` 建好命中特效和数字容器，首次命中不再现场建。每次命中现建容器、现拼帧序列或直接销毁会重新引入 GC 尖峰；只有槽位用满、片段换类和关图才销毁。升级、恢复、敌人消失这些结算特效仍走 `EffectPool`。
- **贴图齐全时直接取得使用权。** `loadSceneAssets` 按纹理与帧完整性先检查，全部齐全或空列表时不进入写入队列；只有缺项或修复残帧才排队。
- **同一纹理键同一时刻只允许一个写入者。** Phaser 的 Loader 不保证在场景关闭时中止在途文件，取消只结束等待，不把写入权交给第二次请求；`loadSceneAssets` 按纹理管理器登记在途写入，后来者先等这次写入落定，再决定复用还是自己下载。文件完成、进度或出错时通过微任务补推 `load.update()`，避免页面隐藏停掉动画帧后批次在首批并发处冻住；停摆兜底计时只在页面可见时累计，切回前台时补推队列并重新计时；前台真的停摆时解绑旧的 `update` 监听并重置卡在加载态的 Loader，避免阻塞后续批次。场景关闭后 Loader 不再发事件，要按 `File.state` 轮询到文件真正结束，不能按固定秒数猜；孤儿纹理只在没有租约时交给 `releaseTextureWhenUnused`，不直接删。所有纹理下载都必须走 `loadSceneAssets`，不要绕过它直接调 `scene.load` 写纹理库。
- 性能敏感的改动先在线上入口/APK 上实测基线，再决定是否新增对象或逐帧逻辑。
- **特殊怪只在原版的位置标记。** 小地图按全图已生成的 `specialRank` 非零怪物画星标，精英和 Boss 共用 `minimap-special`；选中特殊目标时顶部面板在血条下方画三星。地图角色头顶不加常驻 Boss 图标。
- **可交互点共用原版橙色圆环。** 宝箱、泉水、商店、旅店、灵魂治疗师、融合器和古剑都通过 `StoryMinimap.updateInteractions` 使用 `minimap-interact`；纵向抬 3 像素，与任务标记同一高度。有任务图标时只显示任务图标。
- 特效容器持有当前动画贴图到销毁；转向飞弹另持有全部方向。循环效果缺图时保留逻辑状态，素材到齐后重建，按当前帧龄显示。

- `loadSceneAssets` 支持独立取消信号；排队期间取消立即退出，取消预取只释放该请求，常驻加载场景继续运行，迟到写入按写入登记结算，无主时走纹理退役。标题预载和进图把各自的信号交给加载器。

- 受击闪白按图层混合方式选顶点着色：普通与乘色层用 FILL，ADD/SCREEN 发光层用白色 OVERLAY，保持不透明黑底为黑色。换动作复用精灵时重新选模式；渲染后恢复本次所有接触过的图层，包括已被替换的旧层。

- 剧情动作的等待时长只控制脚本推进；动画自然结束后按 storyPoseHold 保持末帧或回待机，转向保留姿态进度。重建舞台恢复完成监听，换动作、跳过和释放清理旧监听。

- 城镇外观由 costumeRecipe 的 townPose 选择四向站立/行走（配备 `town-idle-*`/`town-walk-*` 背负姿态的武器优先使用其专属城镇动作，其余共用徒手城镇动作），武器与技能仍由实际装备决定；外观池按最终姿态映射复用纹理。

- 剧情收放武器按快照重建主角外观并保留当前动作及进度；跳过时只改逻辑快照，补画与正常播放使用同一姿态覆盖。

- 剧情舞台的世界查询绑定所属会话；会话结束后正常操作按取消结束，舞台释放在没有所属世界时直接完成，不恢复其他会话的地图音乐。`StoryPresenter` 在开场与 `restoreStage` 时按 `movement.position(player)` 记录正式世界真实起点 `worldOrigin`，节点提交发生正式 `travel` 后按 `StoryWorldState.locationRevision` 推进基线，保证多节点或重试后的 `retainPlayerPosition` 演出仍能准确判断主角是否被脚本移动。

- `loadSceneAssets(consumer, assets, options)` 的 consumer 表示请求所属场景，底层文件统一交给已登记的图片加载场景；options 的 lifetime 为 scene 时随请求场景关闭归还，manual 时交付后由调用方归还。等待中两种方式均响应场景关闭与 signal 取消，交付前重新检查取消状态。

## 验证

```bash
npm run typecheck
npm test -- tests/buff-loop-renderer.test.ts
npm test -- tests/movement-content-recovery.test.ts
npm test -- tests/state-markers.test.ts
npm test -- tests/target-focus-pulse.test.ts
npm test -- tests/target-focus-world.test.ts
npm test -- tests/story-skip.test.ts tests/story-stage-isolation.test.ts
```
