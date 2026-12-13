import type { ReceivingCondition } from '../types';
import { exactDecimalSum } from './chemCalculator';
import { supabase } from './db';

// Fresh submissions only. A committed retry already reduced these balances.
export async function checkShortBalances(items: { po_item_id: string; condition: string; quantity: number }[]) {
  const shorts = items.filter(item => item.condition === 'short');
  if (!shorts.length) return null;
  const { data, error } = await supabase.from('purchase_order_items')
    .select('id, quantity_ordered, quantity_received')
    .in('id', shorts.map(item => item.po_item_id));
  if (error) return 'Could not verify the PO balance. Reload and check the order before receiving.';
  for (const item of shorts) {
    const line = data?.find(row => row.id === item.po_item_id);
    const balance = line && exactDecimalSum([line.quantity_ordered, -line.quantity_received, -item.quantity]);
    if (!balance) return 'Could not verify the PO balance. Reload and check the order before receiving.';
    if (balance.coefficient <= 0n) return 'The PO balance changed. Review the order and choose Good if no balance will remain.';
  }
  return null;
}

export type UsableReceivingCondition = Extract<ReceivingCondition, 'good' | 'short'>;

export const ENDED_RECEIPT_HELP = 'This saved request is no longer pending. Reload and check receiving history before entering another shipment.';

export const USABLE_RECEIVING_CONDITIONS: { value: UsableReceivingCondition; label: string }[] = [
  { value: 'good', label: 'Good' },
  { value: 'short', label: 'Short' },
];

export function isUsableReceivingCondition(condition: string): condition is UsableReceivingCondition {
  return USABLE_RECEIVING_CONDITIONS.some((option) => option.value === condition);
}

export const USABLE_RECEIVING_HELP = 'Enter only usable goods. Use Good for planned partial shipments. Choose Short when fewer usable goods arrived than expected and a balance remains. Filled lines are Good. Set aside damaged goods, wrong products, and mixed goods. Report them using Create Task on the purchase order.';

export const BLOCKED_RECEIPT_HELP = 'Check receiving history with an admin before recording these goods again. Use the clear option here once the retry window ends.';
