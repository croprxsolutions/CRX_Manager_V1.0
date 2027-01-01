import type { OpenCredits } from '../../hooks/useOpenCredits';
import { formatExactCents } from '../../lib/money';

const money = (cents: number) => (Number.isSafeInteger(cents) ? formatExactCents(BigInt(cents)) : 'Amount out of range');

interface Props {
  /** The open invoices on screen, in cents. */
  owedCents: number;
  /** Prepay not yet applied; null when it could not be read. */
  prepayCents: number | null;
  /** The prepay balance is being read again. */
  prepayLoading?: boolean;
  credits: OpenCredits;
  /** False for a sales rep, who reads only the invoices and credit memos under their own name: no net is shown. */
  seesWholeAccount: boolean;
  /** A payment is being saved: nothing may be read again under it. */
  disabled?: boolean;
  onRetry: () => void;
}

/** Each amount with its name; a figure still being read or not read says so, never $0. The net only when all are known. */
function figuresOf({ owedCents, prepayCents, prepayLoading, credits }: Pick<Props, 'owedCents' | 'prepayCents' | 'prepayLoading' | 'credits'>, withNet: boolean) {
  const prepay = prepayCents === null ? 'Not loaded' : money(prepayCents);
  const memos = { loading: 'Checking…', failed: 'Not loaded', ready: money(credits.cents) }[credits.status];
  const figures: Array<[string, string]> = [
    ['Open invoices', money(owedCents)],
    ['Unapplied prepay', prepayLoading ? 'Checking…' : prepay],
    ['Open credit memos', memos],
  ];
  if (withNet) {
    const net = owedCents - (prepayCents ?? 0) - credits.cents;
    figures.push(['Net account balance', net < 0 ? `${money(-net)} in the customer's favor` : money(net)]);
  }
  return figures;
}

/**
 * What the customer owes beside the money already on file, before a payment is taken. Display only: it applies nothing
 * and changes no amount. Nothing shows for a customer known to have neither prepay nor credits.
 */
export default function AccountPositionNote({ owedCents, prepayCents, prepayLoading = false, credits, seesWholeAccount, disabled = false, onRetry }: Props) {
  const retry = (label: string) => (
    <button type="button" className="font-medium underline disabled:opacity-50" disabled={disabled} onClick={onRetry}>{label}</button>
  );
  // A failed read is said at once, whatever the other one is doing.
  const failed = credits.status === 'failed' || (prepayCents === null && !prepayLoading);
  if (!failed && (credits.status === 'loading' || prepayLoading)) {
    return (
      <p className="mb-3 text-sm text-secondary">
        <span role="status">Checking for prepay and open credits…</span> {retry('Check again')}
      </p>
    );
  }
  const onFile = (prepayCents ?? 0) + credits.cents;
  if (!failed && onFile === 0) return null;
  const figures = figuresOf({ owedCents, prepayCents, prepayLoading, credits }, !failed && seesWholeAccount);

  return (
    <section aria-label="Account balance" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <dl className="flex flex-wrap gap-x-6 gap-y-1">
        {figures.map(([label, value]) => (
          <div key={label} className="flex gap-1.5">
            <dt>{label}:</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {failed && (
        <p role="alert" className="mt-1">
          The prepay or credits on file could not be loaded, so the net balance is not known.{' '}
          {retry('Try again')}
        </p>
      )}
      {onFile > 0 && (
        <p className="mt-1">
          Recording a payment does not use this money. Prepay and credit memos stay on file until someone applies them to an invoice.
        </p>
      )}
      {!seesWholeAccount && <p className="mt-1">Only the invoices you can open and the credit memos under your name are counted.</p>}
    </section>
  );
}
