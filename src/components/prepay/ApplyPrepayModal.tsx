import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import Button from '../ui/Button';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import { useToast } from '../ui/Toast';
import { readDollarEntry } from '../../lib/parseCents';
import { localToday, todayInBusinessTz } from '../../lib/dateUtils';
import { prepayFullCents } from '../../lib/earlyPay';
import { formatCents as fmt } from '../../lib/money';
import type { PendingAllocation } from './usePrepayBatchSave';
import { prepayOriginLabel, type PrepayOriginFields } from './prepayOrigin';

export interface PrepayBucket extends PrepayOriginFields {
  bucket_label: string | null;
  original_amount_cents: number;
  balance_cents: number;
  created_at: string;
}

export interface UnpaidInvoice {
  id: string;
  invoice_number: string;
  invoice_type?: string;
  total_amount_cents: number;
  balance_cents: number;
  discount_earned_cents?: number | null;
  due_date: string | null;
  created_at: string;
}

export type EarlyPayOffers = Record<string, { offerCents: number; discountDate: string }>;

/** Splits one prepay bucket over the customer's unpaid invoices and stages the lines. */
export default function ApplyPrepayModal({ applyBucket, invoices, earlyPayOffers, blocked, pendingByBucket, pendingByInvoice, onStage, onClose }: {
  applyBucket: PrepayBucket;
  invoices: UnpaidInvoice[];
  earlyPayOffers: EarlyPayOffers;
  blocked: boolean;
  pendingByBucket: (bucketId: string) => number;
  pendingByInvoice: (invoiceId: string) => number;
  onStage: (lines: PendingAllocation[]) => void;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [applyAmounts, setApplyAmounts] = useState<Record<string, string>>({});
  const today = localToday();

  const handleConfirmApply = () => {
    if (blocked) return;
    const newAllocations: PendingAllocation[] = [];
    let totalApplied = 0;
    const bucketRemaining = applyBucket.balance_cents - pendingByBucket(applyBucket.id);

    for (const [invoiceId, amountStr] of Object.entries(applyAmounts)) {
      const { cents, problem } = readDollarEntry(amountStr);
      if (cents === null) {
        const invNumber = invoices.find((i) => i.id === invoiceId)?.invoice_number;
        toast('error', invNumber ? `${invNumber}: ${problem}` : problem);
        return;
      }
      if (cents <= 0) continue;
      totalApplied += cents;
      newAllocations.push({
        prepay_credit_id: applyBucket.id,
        invoice_id: invoiceId,
        amount_cents: cents,
      });
    }

    if (newAllocations.length === 0) {
      toast('error', 'Enter an amount for at least one invoice');
      return;
    }

    if (totalApplied > bucketRemaining) {
      toast('error', `Total ($${(totalApplied / 100).toFixed(2)}) exceeds bucket balance (${fmt(bucketRemaining)})`);
      return;
    }

    // Validate per-invoice caps
    for (const alloc of newAllocations) {
      const inv = invoices.find((i) => i.id === alloc.invoice_id);
      if (!inv) continue;
      const invRemaining = inv.balance_cents - pendingByInvoice(inv.id);
      if (alloc.amount_cents > invRemaining) {
        toast('error', `Amount exceeds remaining balance for ${inv.invoice_number}`);
        return;
      }
    }

    onStage(newAllocations);
    onClose();
    toast('success', `Staged ${fmt(totalApplied)} in allocations`);
  };

  const handleApplyFull = (invoiceId: string) => {
    const bucketRemaining = applyBucket.balance_cents - pendingByBucket(applyBucket.id);
    const inv = invoices.find((i) => i.id === invoiceId);
    if (!inv) return;
    const full = prepayFullCents({ balanceCents: inv.balance_cents, pendingCents: pendingByInvoice(inv.id), bucketCents: bucketRemaining },
      earlyPayOffers[inv.id] ?? null, todayInBusinessTz());
    setApplyAmounts((prev) => ({ ...prev, [invoiceId]: (full.cents / 100).toFixed(2) }));
  };

  return (
    <Modal open onClose={onClose} title={`Apply: ${applyBucket.bucket_label || 'General'}`}>
        <div className="space-y-4">
          <div className="bg-gray-50 p-3 rounded-lg">
            <div className="flex justify-between text-sm">
              <span className="text-secondary">Available in this bucket</span>
              <span className="font-semibold text-crx-green">
                {fmt(applyBucket.balance_cents - pendingByBucket(applyBucket.id))}
              </span>
            </div>
            <p className="text-xs text-secondary mt-1">{prepayOriginLabel(applyBucket)}</p>
          </div>

          {applyBucket.bucket_label && (
            <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              “{applyBucket.bucket_label}” is only a note about what this money is for. It can pay any invoice below, whatever that invoice is for, so check it is what the customer wants.
            </p>
          )}

          <div className="space-y-3 max-h-64 overflow-y-auto">
            {invoices.map((inv) => {
              const invRemaining = inv.balance_cents - pendingByInvoice(inv.id);
              if (invRemaining <= 0) return null;
              return (
                <div key={inv.id} className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg">
                  <div className="flex-1">
                    <p className="text-sm font-medium text-nav-dark">{inv.invoice_number}</p>
                    <p className="text-xs text-secondary">
                      Remaining: {fmt(invRemaining)}
                      {inv.due_date && inv.due_date < today && <span className="text-red-600 ml-1">(overdue)</span>}
                    </p>
                    {earlyPayOffers[inv.id] && todayInBusinessTz() <= earlyPayOffers[inv.id].discountDate && (
                      <p className="text-xs text-emerald-800">
                        Full takes the {fmt(earlyPayOffers[inv.id].offerCents)} early-pay discount (pays {fmt(Math.max(invRemaining - earlyPayOffers[inv.id].offerCents, 0))}).
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      type="text"
                      inputMode="decimal"
                      aria-label={`Amount for ${inv.invoice_number}`}
                      value={applyAmounts[inv.id] ?? ''}
                      onChange={(e) => setApplyAmounts((prev) => ({ ...prev, [inv.id]: e.target.value }))}
                      placeholder="0.00"
                      className="w-28"
                    />
                    <button
                      onClick={() => handleApplyFull(inv.id)}
                      className="text-xs text-crx-green hover:underline whitespace-nowrap"
                    >
                      Full
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <Button variant="ghost" onClick={() => onClose()}>Cancel</Button>
            <Button onClick={handleConfirmApply} icon={<ArrowRight className="w-4 h-4" />}>
              Stage Allocations
            </Button>
          </div>
        </div>
    </Modal>
  );
}
