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
  onRetry: () => void;
}

/**
 * What the customer owes beside the money already on file, before a payment is taken. Display only: it applies nothing
 * and changes no amount. Nothing shows for a customer known to have neither prepay nor credits.
 */
export default function AccountPositionNote({ owedCents, prepayCents, prepayLoading = false, credits, seesWholeAccount, onRetry }: Props) {
  if (credits.status === 'loading' || prepayLoading) {
    return <p role="status" className="mb-3 text-sm text-secondary">Checking for prepay and open credits…</p>;
  }
  const failed = credits.status === 'failed' || prepayCents === null;
  const onFile = (prepayCents ?? 0) + credits.cents;
  if (!failed && onFile === 0) return null;
  const net = owedCents - onFile;

  const figures: Array<[string, string]> = [
    ['Open invoices', money(owedCents)],
    ['Unapplied prepay', prepayCents === null ? 'Not loaded' : money(prepayCents)],
    ['Open credit memos', credits.status === 'failed' ? 'Not loaded' : money(credits.cents)],
  ];
  if (!failed && seesWholeAccount) {
    figures.push(net < 0 ? ['Net account balance', `${money(-net)} in the customer's favor`] : ['Net account balance', money(net)]);
  }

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
          <button type="button" className="font-medium underline" onClick={onRetry}>Try again</button>
        </p>
      )}
      {onFile > 0 && (
        <p className="mt-1">
          Recording a payment does not use this money. Prepay and credit memos stay on file until someone applies them to an invoice.
        </p>
      )}
      {!seesWholeAccount && <p className="mt-1">Only invoices and credit memos under your name are counted.</p>}
    </section>
  );
}
