import { useEffect } from 'react';
import { useOpenCredits } from '../../hooks/useOpenCredits';
import { agingCents } from '../../lib/arAging';
import { formatCents } from '../../lib/money';
import type { ARAgingPricedRow } from '../../types';

interface Props {
  customerId: string;
  /** Today's aging row: owed, credits and prepay read together. Null when the customer has no open invoice. */
  aging: ARAgingPricedRow | null;
  /** Prepay not yet applied; null when it could not be read. Used only without an aging row. */
  prepayCents: number | null;
  /** False for a sales rep, who reads only some of the credit memos: with no aging row, no net is shown to them. */
  seesWholeAccount: boolean;
}

/** The customer's open invoices less the credit memos and prepay on file. Display only: it applies nothing. */
export default function CustomerNetBalance({ customerId, aging, prepayCents, seesWholeAccount }: Props) {
  const { credits, loadCredits } = useOpenCredits();
  // The aging report lists only customers who owe something, so a customer with only credits is read here.
  const readHere = aging === null && seesWholeAccount;
  useEffect(() => { if (readHere) void loadCredits(customerId); }, [readHere, customerId, loadCredits]);

  if (!aging && !seesWholeAccount) return null;
  if (!aging && credits.status === 'loading') return null;
  if (!aging && (credits.status === 'failed' || prepayCents === null)) {
    return (
      <p role="alert" className="mt-3 text-sm text-red-600">
        The {credits.status === 'failed' ? 'open credit memos' : 'prepay credits'} could not be loaded, so the net balance is not known.{' '}
        {credits.status === 'failed'
          ? <button type="button" className="font-medium underline" onClick={() => void loadCredits(customerId)}>Try again</button>
          : 'Reload the page to try again.'}
      </p>
    );
  }
  const owed = aging ? agingCents(aging.total_outstanding) : 0;
  const memos = aging ? aging.open_credit_cents ?? 0 : credits.cents;
  const prepay = aging ? aging.prepay_balance_cents ?? 0 : prepayCents ?? 0;
  if (memos === 0 && prepay === 0) return null;
  const net = owed - memos - prepay;
  return (
    <p className="mt-3 text-sm text-nav-dark">
      Net account balance: <span className="font-semibold">{net < 0 ? `${formatCents(-net)} in the customer's favor` : formatCents(net)}</span>
      <span className="text-secondary">
        {' '}({formatCents(owed)} open invoices, less {formatCents(memos)} open credit memos and {formatCents(prepay)} unapplied prepay)
      </span>
    </p>
  );
}
