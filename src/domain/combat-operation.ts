export type CombatOperation =
  | { kind: 'keep' }
  | { kind: 'set' | 'add' | 'subtract'; amount: number }
  | { kind: 'multiply'; factor: number }
  | { kind: 'divide'; divisor: number }
  | { kind: 'multiply-thousandth' | 'increase-thousandth' | 'decrease-thousandth'; ratePerThousand: number };

export interface AttributeModifier { attribute: string; operation: CombatOperation }

export function applyAttributeModifiers(attribute: string, base: number, modifiers: readonly AttributeModifier[]): number {
  let value = base;
  for (const modifier of modifiers) if (modifier.attribute === attribute) value = applyCombatOperation(value, modifier.operation);
  return value;
}

export function applyCombatOperation(current: number, operation: CombatOperation): number {
  switch (operation.kind) {
    case 'keep': return current;
    case 'set': return operation.amount;
    case 'add': return current + operation.amount;
    case 'subtract': return current - operation.amount;
    case 'multiply': return current * operation.factor;
    case 'divide': return operation.divisor ? Math.trunc(current / operation.divisor) : 0;
    case 'multiply-thousandth': return Math.trunc(current * operation.ratePerThousand / 1000);
    case 'increase-thousandth': return Math.trunc(current * (1000 + operation.ratePerThousand) / 1000);
    case 'decrease-thousandth': return Math.trunc(current * (1000 - operation.ratePerThousand) / 1000);
  }
}
