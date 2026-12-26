import { displaySettings } from '../application/display-settings.ts';
import { LOGIC_FRAME_MS, skillForMember, type SkillFeedbackEvent } from '../domain/battle.ts';
import type { BattleStateKey } from '../domain/battle-semantics.ts';
import { combatActor } from '../domain/combat-actor-lookup.ts';
import { CombatActionDispatcher } from '../domain/combat-action-dispatcher.ts';
import { feedbackPlan, selectFeedbackAssets, type HitEffectStyle } from '../domain/combat-feedback.ts';
import type { CombatFollowUpPort } from '../domain/combat-follow-ups.ts';
import type { ActionPlayback, AttackContact } from '../domain/combat.ts';
import type { ClipName } from '../domain/content.ts';
import { groundLootFor } from '../domain/ground-loot.ts';
import type { ManaPickup } from '../domain/items.ts';
import { recoverManaPickup, rollManaGem } from '../domain/mana-gems.ts';
import type { Point } from '../domain/navigation.ts';
import type { CompanionMember } from '../domain/party.ts';
import type { PhysicalHit } from '../domain/physical-hit.ts';
import type { RecoveryResult } from '../domain/recovery-items.ts';
import { skillClipName, skillClips, targetsEnemies } from '../domain/skill-action.ts';
import { costumeRecipe } from '../domain/wardrobe.ts';
import { setCharacterStealth } from '../rendering/character-stealth.ts';
import { setCharacterClip } from '../rendering/characters.ts';
import type { CombatPresenter } from '../rendering/combat-presenter.ts';
import type { WorldCombatActionOwner, WorldCombatHost } from './world-combat-types.ts';

/** Coordinates player/unit action dispatch, hit feedback presentation, recovery/mana, and state consequences. */
export class WorldCombatActionCoordinator implements WorldCombatActionOwner {
  private readonly host: WorldCombatHost;
  private readonly manualOffensiveSkills = new WeakMap<NonNullable<ActionPlayback['skill']>, number>();
  private readonly actionDispatchers = new WeakMap<CombatPresenter, CombatActionDispatcher>();
  private hitFeedbackFrame = -1;
  private readonly hitFeedbackClaims = new Set<string>();

  constructor(host: WorldCombatHost) {
    this.host = host;
  }

  useRecoveryItem(entry: string, userId = this.host.controlledId): RecoveryResult {
    const host = this.host;
    if (host.closed || host.defeats.defeated || host.app.suspended || !host.player?.container.active) {
      return { used: false, reason: 'unavailable' };
    }
    const members = host.activeParty.map(id => {
      const member = host.memberOf(id)!;
      return { id, player: member.player, setHealth: (v: number) => member.setHealth(v), setMana: (v: number) => member.setMana(v) };
    });
    const result = host.app.session.recovery.use(host.hero.bag, entry, members, userId, {
      sleeping: host.conditions.hasState(userId, 'sleep'),
      potionSickness: !host.conditions.canUseRecoveryItems(userId),
      weakened: host.conditions.hasState(userId, 'potion-recovery-halved'),
      recoveryBonus: !!host.app.session.party?.groupModifiers()['potion-recovery'],
      cooldownReductionMs: host.app.session.party?.groupModifiers()['potion-cooldown-ms'],
    });
    if (result.used) {
      host.outcomes.setPaused(host.app.locked);
      for (const id of result.effects) {
        const visual = host.visualOf(id);
        if (visual) host.outcomes.recover(visual);
      }
      host.app.audio?.ui('heal');
    }
    return result;
  }

  collectMana(pickup: ManaPickup, options: { present?: boolean } = {}): boolean {
    const host = this.host;
    const members = host.activeParty.map(id => {
      const member = host.memberOf(id)!;
      return { id, player: member.player, setMana: (v: number) => member.setMana(v) };
    });
    const collectorId = [host.controlledId, ...host.activeParty].find(id => (host.memberOf(id)?.player.health ?? 0) > 0);
    if (!collectorId) return false;
    const result = recoverManaPickup(pickup, members, collectorId);
    if (!result) return false;
    if (options.present !== false) {
      for (const id of result.effects) {
        const visual = host.visualOf(id);
        if (visual) host.outcomes.recover(visual);
      }
      host.app.audio?.ui('heal');
    }
    return true;
  }

  dropMana(casterId: string, damage: number, target: Point | undefined, rule: 'skill' | 'weapon' = 'weapon'): void {
    const host = this.host;
    const map = host.scene.map;
    if (!map || !target) return;
    const item = 'mana-gem';
    const pickup = host.app.items.items[item].pickup!;
    const member = host.memberOf(casterId);
    const bag = host.hero.bag;
    const equipment = member ? bag.equipmentItems(bag.equipmentFor(casterId)) : {};
    const weapon = equipment['main-hand'] ?? equipment['off-hand'];
    const actor = host.movement.actor(host.controlledVisual);
    const landing = rollManaGem(
      pickup,
      damage,
      rule,
      weapon ? host.app.items.items[weapon].kind : undefined,
      target,
      point => host.movement.navigation.canStand(actor, point) && host.movement.navigation.sameTerrainRegion(actor.position(), point),
    );
    if (!landing) return;
    const clip = pickup.hitDrop.directions[landing.direction].clip;
    groundLootFor(host.app.session).addFlying(map.id, target, landing, item, (clip.frames * 1000) / clip.frameRate);
  }

  dispatcherFor(presenter: CombatPresenter): CombatActionDispatcher {
    const host = this.host;
    const existing = this.actionDispatchers.get(presenter);
    if (existing) return existing;
    const isFriendlyOwner = () =>
      presenter === host.presenter ||
      host.party.allies.some(ally => ally.presenter === presenter) ||
      host.enemies.arena.some(enemy => enemy.presenter === presenter && !!enemy.summonedBy && !!host.memberOf(enemy.summonedBy));
    const summons = host.enemies.summonFactory();
    const dispatcher = new CombatActionDispatcher({
      runtime: host.runtime,
      catalog: host.app.battleCatalog,
      actor: id => host.combatant(id),
      candidates: () => host.combatants(),
      hasLineOfAttack: (from, to) => host.movement.navigation.hasLineOfAttack(from, to),
      random: () => Math.random(),
      viewport: () => {
        const c = host.scene.cameras.main;
        return { width: c.width / c.zoomX, height: c.height / c.zoomY };
      },
      pose: (action, index) => presenter.projectFrame(action, index),
      effect: (name, variant, position, placement, id) => presenter.renderEffect(name, variant, position, placement, id),
      flight: event => presenter.renderFlight(event),
      screen: value => presenter.screenFill(value),
      notify: (name, data) => host.scene.events.emit(name, data),
      canSummonAt: (position, bounds) =>
        host.movement.navigation.canPlaceBody({ collision: bounds }, position) &&
        (!isFriendlyOwner() || !host.party.isBlockedByStoryRegion(position, host.party.forbiddenRegionsForFollower())),
      nearestSummonSpot: (position, bounds, preferred) => {
        const regions = isFriendlyOwner() ? host.party.forbiddenRegionsForFollower(position) : [];
        const allowed = regions.length ? (point: Point) => !host.party.isBlockedByStoryRegion(point, regions) : undefined;
        return host.movement.navigation.nearestReachableBody({ collision: bounds }, position, preferred, undefined, [], allowed, allowed);
      },
      beginSummons: id => summons.begin(id),
      summon: (ownerId, enemyId, position) => summons.create(ownerId, enemyId, position)?.entity.id,
    });
    this.actionDispatchers.set(presenter, dispatcher);
    return dispatcher;
  }

  playAction(presenter: CombatPresenter, action: ActionPlayback, frame: (index: number) => void, complete: () => void): () => void {
    const host = this.host;
    host.enemies.awareness.action(
      action.caster,
      { state: 'attacking', targetId: action.target?.id, skill: action.skill },
      action.target,
      (host.app.session.combatTick ?? 0) * LOGIC_FRAME_MS,
    );
    const visual = host.visualOf(action.caster.id)!;
    const name = action.skill
      ? (action.skill.clips?.[action.facing] ?? skillClipName(action.skill.id, action.facing))
      : action.basicAttack?.clips[action.facing];
    const clip = name ? visual.actor.clips[name as keyof typeof visual.actor.clips] : undefined;
    const clear = presenter.play(action);
    const layers = visual.layers;
    const manualRevision = action.skill ? this.manualOffensiveSkills.get(action.skill) : undefined;
    const cancel = host.runtime.play(
      action,
      { sourceFrames: clip?.frames ?? 1, frameDurationMs: action.basicAttack?.frameDurationMs ?? LOGIC_FRAME_MS },
      frame,
      () => {
        complete();
        if (manualRevision !== undefined && manualRevision === host.party.controlRevision && host.controlledId === action.caster.id) {
          host.scene.offensiveSkillCompleted(action.caster.id);
        }
      },
    );
    return () => {
      cancel();
      clear();
      const idle = `idle-${action.facing}` as ClipName;
      if (visual.container.active && visual.layers === layers && visual.actor.clips[idle]) {
        setCharacterClip(host.scene.phaserScene, visual, idle, true);
      }
    };
  }

  presentActionFrame(presenter: CombatPresenter, ...args: Parameters<CombatActionDispatcher['frame']>): void {
    this.host.hitResolution.run(() => this.dispatcherFor(presenter).frame(...args));
  }

  skillFeedback(action: ActionPlayback, event: SkillFeedbackEvent): void {
    if (event.shake) this.host.feedback.startShake();
    if (event.sound && this.host.memberOf(action.caster.id)) this.host.app.audio?.effect(event.sound);
  }

  showBuffApplication(sourceId: string, targetId: string, effect: string): void {
    const host = this.host;
    const member = host.memberOf(targetId);
    const enemy = combatActor(host.enemies.arena, targetId, actor => actor.key);
    const health = member?.player.health ?? (enemy ? host.roster.enemySnapshot(targetId, enemy.definition, host.hero.level)?.health : 0) ?? 0;
    const follows = health > 0 && !host.pendingDefeats.has(targetId) && !host.defeats.fallen.has(targetId);
    host.presenterFor(sourceId)?.showBuffApplication(targetId, effect, follows);
  }

  followUpPort(casterId: string): CombatFollowUpPort {
    const host = this.host;
    const view = () => host.presenterFor(casterId);
    return {
      catalog: host.app.battleCatalog,
      runtime: host.runtime,
      random: () => Math.random(),
      active: () => !host.closed && !host.defeats.defeated,
      actor: id => host.combatant(id),
      loadout: id => {
        const current = host.stats.reactionSkills(id);
        return current ? { classId: current.classId, skills: current.loadout } : undefined;
      },
      casterStrikes: (id, strikes) => {
        const presenter = view();
        if (presenter) this.dispatcherFor(presenter).casterStrikes(id, strikes);
      },
      flight: {
        actor: id => host.combatant(id),
        emit: event => view()?.renderFlight(event),
        effect: (name, position) => view()?.renderEffect(name, 'default', position),
      },
      execute: (owner, target, skillId, level, action, origin) =>
        host.settlement.runSkillUnitSequence({ casterId: owner, skillId, level, action, origin, selectedTargetId: target }),
    };
  }

  applyStateConsequences(id: string, states: readonly BattleStateKey[]): void {
    const host = this.host;
    if (!states.some(state => state === 'immobilized' || state === 'stealthed')) {
      this.interruptDisabled(id);
      return;
    }
    host.conditions.clearTemporary(id);
    host.party.partyControllers.get(id)?.cancel(true);
    const visual = host.visualOf(id);
    if (visual) host.movement.stop(visual);
    if (id === 'player') host.party.heroAi?.disable();
    else combatActor(host.party.allies, id, actor => actor.id)?.ai.disable();
    combatActor(host.enemies.arena, id, actor => actor.key)?.controller?.disable();
    if (states.includes('stealthed')) {
      if (visual) setCharacterStealth(visual, true);
      const target = host.combatant(id);
      for (const actor of host.combatants()) {
        if (target && actor.team !== target.team) {
          host.party.partyControllers.get(actor.id)?.targetRemoved(id);
          if (actor.id === 'player') host.party.heroAi?.targetRemoved(id);
          else combatActor(host.party.allies, actor.id, entry => entry.id)?.ai.targetRemoved(id);
          combatActor(host.enemies.arena, actor.id, entry => entry.key)?.controller?.targetRemoved(id);
        }
      }
      if (host.focusTargetId === id) {
        host.focusTargetId = undefined;
        host.scene.refreshCombatTarget();
      }
    }
  }

  private interruptDisabled(actorId: string): void {
    const host = this.host;
    if (!host.conditions.cannotAct(actorId)) return;
    host.conditions.clearTemporary(actorId);
    if (host.memberOf(actorId)) {
      host.party.partyControllers.get(actorId)?.cancel(true);
      const visual = host.visualOf(actorId);
      if (visual) host.movement.stop(visual);
      if (actorId === 'player') host.party.heroAi?.disable();
      else combatActor(host.party.allies, actorId, actor => actor.id)?.ai.disable();
    } else {
      combatActor(host.enemies.arena, actorId, actor => actor.key)?.controller?.disable();
    }
  }

  private claimHitFeedback(casterId: string, kind: string): boolean {
    const frame = this.host.scene.game?.loop?.frame;
    if (frame === undefined) return true;
    if (frame !== this.hitFeedbackFrame) {
      this.hitFeedbackFrame = frame;
      this.hitFeedbackClaims.clear();
    }
    const key = `${casterId}:${kind}`;
    if (this.hitFeedbackClaims.has(key)) return false;
    this.hitFeedbackClaims.add(key);
    return true;
  }

  showHit(event: AttackContact, hit: PhysicalHit, options: { style?: HitEffectStyle; periodic?: boolean; sound?: boolean }): void {
    const host = this.host;
    const caster = combatActor(host.enemies.arena, event.casterId, actor => actor.key);
    const target = combatActor(host.enemies.arena, event.targetId, actor => actor.key);
    const belongsToControlled = (id: string) =>
      id === host.controlledId || host.enemies.arena.some(enemy => enemy.key === id && enemy.summonedBy === host.controlledId);
    const feedback = {
      hit,
      style: options.style ?? ('weapon' as const),
      periodic: !!options.periodic,
      casterControlled: event.casterId === host.controlledId,
      targetParty: !!host.memberOf(event.targetId),
      targetFriendly: !!host.memberOf(event.targetId) || !!host.memberOf(target?.summonedBy ?? ''),
      involvesControlled: belongsToControlled(event.casterId) || belongsToControlled(event.targetId),
    };
    const plan = feedbackPlan(feedback);
    const selection = selectFeedbackAssets(feedback, host.app.battleCatalog.feedback, Math.random, displaySettings.criticalDecorations, plan);
    const visual = host.visualOf(event.targetId);
    if (!visual?.container.active) return;
    host.feedback.show(feedback, visual, selection, plan, { decorationGroup: event.casterId });
    if (plan.flash) host.statusVisuals.flash(visual, host.scene.phaserScene);
    if (options.sound) {
      if (host.memberOf(event.casterId) && this.claimHitFeedback(event.casterId, `weapon:${hit.kind}`)) {
        const equipment = host.hero.bag.equipmentItems(host.hero.bag.equipmentFor(event.casterId));
        const item = equipment['main-hand'];
        host.app.audio?.playerHit(item ? host.app.items.items[item].kind : 'unarmed', hit.kind, target?.definition.id);
      }
      if (hit.kind === 'shield-block' && host.memberOf(event.targetId) && this.claimHitFeedback(event.casterId, 'shield')) {
        host.app.audio?.shieldBlock();
      }
    }
    if (hit.damage > 0) {
      if (!options.periodic && caster && this.claimHitFeedback(event.casterId, 'attack')) host.app.audio?.monsterAttack(caster.definition.id);
      if (options.periodic && target && this.claimHitFeedback(event.casterId, 'periodic')) host.app.audio?.periodicDamage();
    }
  }

  attack(key?: string): void {
    const host = this.host;
    if (!host.scene.canCombatControl || host.closed || host.defeats.defeated) return;
    if (key && !!host.combat?.activeAction()?.skill) return;
    if (key && !host.conditions.canUseSkillShortcuts(host.controlledId)) return;
    if (host.conditions.cannotAct(host.controlledId)) return;
    const skill = key ? skillForMember(host.app.battleCatalog, host.controlledId, key) : undefined;
    if (key && !skill?.action) return;
    const member = host.memberOf(host.controlledId)!;
    if (key && host.controlledId === 'player' && !host.app.session.skills.isEquipped(key)) return;
    const overrides = costumeRecipe(
      host.app.wardrobe,
      host.app.items,
      host.hero.bag.equipmentItems(host.hero.bag.equipmentFor(host.controlledId)),
      member.classId,
      member === host.hero ? undefined : (member as CompanionMember).definition.actor,
    ).actions;
    const selected = key && key in overrides ? overrides[key] : skill?.action;
    const action =
      selected && skill?.action
        ? {
            ...selected,
            hitEffectStyle: skill.action.hitEffectStyle,
            usesSkillDamageBuff: skill.action.usesSkillDamageBuff,
            combatUnits: skill.action.combatUnits,
            repeat: skill.action.repeat
              ? { ...skill.action.repeat, restartAfterFrame: selected.repeat?.restartAfterFrame ?? skill.action.repeat.restartAfterFrame }
              : undefined,
          }
        : selected;
    if (key && !action) {
      host.app.ui.showInstant('该技能需要装备对应武器');
      return;
    }
    const level = key ? host.skillConfiguration(host.controlledId, member).draft(host.app.battleCatalog, member.classId).levels[key] : undefined;
    if (key && !level) return;
    const manaCost = key ? host.stats.skillManaCost(host.controlledId, key, level) : undefined;
    const clips = host.controlledId === 'player' || !key ? undefined : skillClips(key);
    const requested = action ? { id: key!, action, level, manaCost, clips } : undefined;
    if (requested && targetsEnemies(action!)) this.manualOffensiveSkills.set(requested, host.party.controlRevision);
    host.runtime.request({ actorId: host.controlledId, mode: action ? 'manual' : 'normal', skill: requested });
  }
}
