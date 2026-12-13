import type { ReceivingCondition } from '../types';

export type UsableReceivingCondition = Extract<ReceivingCondition, 'good' | 'short'>;

export const USABLE_RECEIVING_CONDITIONS: { value: UsableReceivingCondition; label: string }[] = [
  { value: 'good', label: 'Good' },
  { value: 'short', label: 'Short' },
];

export function isUsableReceivingCondition(condition: string): condition is UsableReceivingCondition {
  return USABLE_RECEIVING_CONDITIONS.some((option) => option.value === condition);
}

export const USABLE_RECEIVING_HELP = 'Enter only usable goods. Use Good for planned partial shipments. Choose Short when fewer usable goods arrived than expected and a balance remains. Filled lines are Good. Set aside damaged goods, wrong products, and mixed goods. Report them using Create Task on the purchase order.';

export const BLOCKED_RECEIPT_HELP = 'Check receiving history with an admin before recording these goods again. Use the clear option here once the retry window ends.';
