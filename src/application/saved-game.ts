import { newStorySession, type StoryClassCatalog } from '../domain/story-class.ts';
import { captureSaveGame, isReadableSaveFormat, restoreSaveGame, saveSummary, sessionClassId, type SaveGame } from '../domain/save-game.ts';
import { hasLivingParty, mergePreservedCheckpointProgress, type CheckpointSnapshot } from '../domain/session-checkpoint.ts';
import { prepareCombatRestore } from '../domain/combat-snapshot.ts';
import type { Campaign } from '../domain/campaign.ts';
import type { WorldIndex } from '../domain/content.ts';
import type { ItemCatalog } from '../domain/items.ts';
import type { CharacterStatsCatalog } from '../domain/character-stats.ts';
import type { BattleCatalog } from '../domain/battle.ts';
import type { CompanionCatalog } from '../domain/party.ts';
import type { SaveWorldReason, SaveWorldResult, StoryWorldViewSnapshot } from './world-snapshot.ts';
import type { Session } from '../domain/session.ts';
import type { MenuPanels } from '../domain/menu-panels.ts';
import { validateSceneSnapshot } from '../domain/scene-snapshot.ts';

export interface SavedGameContent {
  campaign: Campaign; world: WorldIndex; storyClasses: StoryClassCatalog; items: ItemCatalog;
  characterStats: CharacterStatsCatalog; battleCatalog: BattleCatalog; companions: CompanionCatalog;
}

/** 从此次保存绑定的会话和世界现场生成一条完整的记录。 */
export function captureSessionSave(session: Session | undefined, world: WorldIndex | undefined, source: {
  storyClasses: StoryClassCatalog; menuPanels: Pick<MenuPanels, 'character'>; captureSaveWorld?(): SaveWorldResult;
}, screenshot?: string): { ok: true; record: SaveGame<StoryWorldViewSnapshot> } | { ok: false; reason: SaveWorldReason } {
  if (!session || !world) return { ok: false, reason: 'not-ready' };
  const capture = source.captureSaveWorld?.();
  if (!capture?.ok) return { ok: false, reason: capture?.reason ?? 'not-ready' };
  const classId = sessionClassId(session) ?? '';
  const name = source.storyClasses.classes.find(value => value.id === classId)?.name ?? classId;
  const actor = world.actors[session.campaign.start.actor];
  const portraits = source.menuPanels.character.portraits;
  const portrait = (portraits[actor.portrait ?? 'kiyan'] ?? portraits.kiyan).image;
  const summary = saveSummary(session, capture.map, { name, portrait }, screenshot);
  return { ok: true, record: captureSaveGame(session, capture.world, summary) };
}

/** 校验并规范化存档/检查点共用的世界快照与目标地图。 */
function prepareWorldSnapshot(
  rawWorld: StoryWorldViewSnapshot,
  expectedMapId: string,
  content: SavedGameContent,
  label: '存档' | '检查点',
) {
  const world = structuredClone(rawWorld), location = world?.location;
  const map = content.world.maps.find(entry => entry.id === location?.map);
  if (!map || expectedMapId !== location.map || !Number.isFinite(location.x) || !Number.isFinite(location.y) ||
    !['north', 'south', 'east', 'west'].includes(location.facing)) throw new Error(`${label}记录的地图或位置无效`);
  if (!Array.isArray(world.generatedEntities) || new Set(world.generatedEntities.map(entity => entity.id)).size !== world.generatedEntities.length ||
    world.generatedEntities.some(entity => !content.world.actors[entity.actor] || !Number.isFinite(entity.x) || !Number.isFinite(entity.y))) throw new Error(`${label}记录的地图人物无效`);
  const contacts = world.triggerContacts;
  if (contacts !== undefined && (!contacts || [contacts.regions, contacts.characters, contacts.nearEvents].some(
    ids => !Array.isArray(ids) || ids.some(id => typeof id !== 'string')))) throw new Error(`${label}记录的剧情接触无效`);
  // 缺场景快照时，位置由 `location` 与剧情世界状态重新投影。
  if (world.scene) {
    validateSceneSnapshot(world.scene);
    if (world.scene.visit?.generatedEntities.some(entity => !content.world.actors[entity.actor]))
      throw new Error(`${label}记录的地图人物无效`);
    if (world.scene.visit) {
      const enemyIds = new Set(content.battleCatalog.enemies.map(enemy => enemy.id));
      if (world.scene.visit.roster.enemies.some(enemy => !enemyIds.has(enemy.enemyId)) ||
        world.scene.visit.breakableRolls.some(([, enemyId]) => !enemyIds.has(enemyId)))
        throw new Error(`${label}记录的地图敌人无效`);
    }
    const player = world.scene.actors.find(actor => actor.id === 'player');
    if (world.scene.map !== location.map || !player || player.x !== location.x || player.y !== location.y || player.facing !== location.facing)
      throw new Error(`${label}场景与主角位置不一致`);
  }
  return { world, map };
}

/** 补齐已持有解锁道具领取记录，校验存活队伍并确保受控人存活，最后规范化战斗快照。 */
function finalizeRestoredCandidate(
  session: Session,
  world: StoryWorldViewSnapshot,
  map: WorldIndex['maps'][number],
  content: SavedGameContent,
  noSurvivorMessage: string,
) {
  const seeded = new Set<string>();
  for (const entry of session.bag.entries) {
    const definition = content.items.items[entry.item];
    if (definition?.use?.kind === 'recipe' || definition?.use?.kind === 'box' || entry.item.startsWith('sealed-skillbook'))
      seeded.add(entry.item);
  }
  for (const [id, definition] of Object.entries(content.items.items)) {
    if (definition.use?.kind === 'recipe' && definition.use.recipes?.some(recipe => session.bag.learnedRecipes.includes(recipe)))
      seeded.add(id);
  }
  session.seedReservedClaims(seeded);
  if (!session.hasLivingMember) throw new Error(noSurvivorMessage);
  if (session.party && !session.party.alive(session.party.controlledId)) {
    session.party.switchControl(session.party.livingIds[0]!);
  }
  if (world.world) world.world = prepareCombatRestore(world.world, content.battleCatalog, session.party?.activeIds ?? []);
  return { session, world, map };
}

export function prepareSavedGame(game: SaveGame<StoryWorldViewSnapshot>, content: SavedGameContent) {
  if (!isReadableSaveFormat(game.format)) throw new Error('存档版本不受支持');
  const selected = content.storyClasses.classes.find(entry => entry.id === game.summary.classId);
  if (!selected) throw new Error('存档记录的职业在当前内容里不存在');
  const { world, map } = prepareWorldSnapshot(game.world, game.summary.mapId, content, '存档');
  const session = newStorySession(content.campaign, content.world.actors[content.campaign.start.actor], selected,
    content.items, content.characterStats, content.battleCatalog, content.companions);
  restoreSaveGame(session, game);
  return finalizeRestoredCandidate(session, world, map, content, '存档没有存活队员');
}

/**
 * 为「返回检查点」准备独立的新候选会话与世界快照，与正式读档共享同一套校验和重建不变量。
 * 中途失败不触碰当前正在运行的会话或场景；已拔出的古老武器从当前会话合并保留。
 */
export function prepareCheckpointGame(
  checkpoint: CheckpointSnapshot<StoryWorldViewSnapshot>,
  content: SavedGameContent,
  currentSession?: Pick<Session, 'legendaryWeapons'>,
) {
  if (!hasLivingParty(checkpoint.session)) throw new Error('检查点里没有可战斗的队员');
  const classId = checkpoint.session.classId;
  const selected = content.storyClasses.classes.find(entry => entry.id === classId);
  if (!selected) throw new Error('检查点记录的职业在当前内容里不存在');
  const expectedMap = checkpoint.summary?.mapId ?? checkpoint.world?.location?.map ?? '';
  const { world, map } = prepareWorldSnapshot(checkpoint.world, expectedMap, content, '检查点');
  const session = newStorySession(content.campaign, content.world.actors[content.campaign.start.actor], selected,
    content.items, content.characterStats, content.battleCatalog, content.companions);
  const restoredState = mergePreservedCheckpointProgress(checkpoint.session, currentSession);
  session.restoreState(restoredState);
  return finalizeRestoredCandidate(session, world, map, content, '检查点里没有可战斗的队员');
}
