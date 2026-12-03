const OFFHAND_WEAPON_CHANCE_PER_MILLE = new Map<string, number>([['dagger', 140], ['longsword', 100], ['axe', 90], ['mace', 90]]);
const LEATHER_OFFHAND_CHANCE_PER_MILLE = 50;
const NATIVE_CHANCE_ROLL_MAX = 999;

export function baseOffhandAttackChance(classId: string, offhandKind: string, armorKind: string, dualWieldClasses: readonly string[]): number {
  if (!dualWieldClasses.includes(classId)) return 0;
  const weapon = OFFHAND_WEAPON_CHANCE_PER_MILLE.get(offhandKind) ?? 0;
  return weapon + (armorKind === 'leather' ? LEATHER_OFFHAND_CHANCE_PER_MILLE : 0);
}

export function chooseDualWield(classId: string, hasOffhandWeapon: boolean, ports: { random: () => number; chance: () => number }, dualWieldClasses: readonly string[]): boolean {
  if (!dualWieldClasses.includes(classId) || !hasOffhandWeapon) return false;
  const roll = Math.min(NATIVE_CHANCE_ROLL_MAX, Math.floor(ports.random() * NATIVE_CHANCE_ROLL_MAX) + 1);
  return roll < Math.max(0, ports.chance());
}

export function offhandPhysicalAttack(physicalAttack: number, mainHandPower: number, offhandPower: number): number {
  return Math.floor((physicalAttack - mainHandPower) / 2) + offhandPower;
}
