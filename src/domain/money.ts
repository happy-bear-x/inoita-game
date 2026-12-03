const COPPER_PER_SILVER = 100;
const COPPER_PER_GOLD = COPPER_PER_SILVER * 100;
const MAX_DISPLAYED_COPPER = COPPER_PER_GOLD * 9999 + COPPER_PER_SILVER * 99 + 99;

export function splitMoney(amount: number): { gold: number; silver: number; copper: number } {
  const value = Math.min(MAX_DISPLAYED_COPPER, Math.max(0, Math.floor(amount)));
  return { gold: Math.floor(value / COPPER_PER_GOLD), silver: Math.floor(value / COPPER_PER_SILVER) % COPPER_PER_SILVER, copper: value % COPPER_PER_SILVER };
}

export function moneyText(amount: number): string {
  const { gold, silver, copper } = splitMoney(amount), parts: string[] = [];
  if (gold) parts.push(`${gold}金`);
  if (silver) parts.push(`${silver}银`);
  if (copper || !parts.length) parts.push(`${copper}铜`);
  return parts.join('');
}
