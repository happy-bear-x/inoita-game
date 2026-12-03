export function actionHealing(amount: number, healingPowerRate: number): number {
  const rate = Math.max(0, healingPowerRate);
  return rate > 0 ? Math.trunc(amount * rate / 1000) : amount;
}
