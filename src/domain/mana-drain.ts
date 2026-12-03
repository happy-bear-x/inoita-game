export function drainMana(amount: number, targetMana: number, casterMana: number, casterMaxMana: number) {
  const gain = Math.max(0, Math.trunc(amount));
  return { targetMana: Math.max(0, targetMana - gain), casterMana: Math.min(casterMaxMana, casterMana + gain) };
}
