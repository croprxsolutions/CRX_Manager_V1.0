import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PendingPayment } from '../../hooks/usePaymentRecovery';
import { supabase } from '../../lib/db';
import { formatExactCents } from '../../lib/money';
import Button from '../ui/Button';
import { parseLocalDate } from '../../lib/dateUtils';
import Card from '../ui/Card';

interface Props {
  payment: PendingPayment;
  canSeeHistory: boolean;
  message: string;
  onChecked: () => Promise<void>;
  /** Shown inside the invoice page's Record Payment dialog, whose title is the heading. */
  inDialog?: boolean;
}

function NoticeStart({ saved, inDialog }: { saved: boolean; inDialog: boolean }) {
  // The notice replaces the payment form, so the keyboard and screen reader start at the top of it.
  const start = useRef<HTMLHeadingElement & HTMLParagraphElement>(null);
  useEffect(() => { start.current?.focus(); }, []);

  return (
    <>
      {!inDialog && <h1 ref={start} tabIndex={-1} className="font-heading text-2xl font-semibold text-nav-dark focus:outline-none">
        {saved ? 'Payment already saved' : 'Check the previous payment'}
      </h1>}
      <p ref={inDialog ? start : undefined} data-autofocus={inDialog || undefined} tabIndex={inDialog ? -1 : undefined} className="focus:outline-none">
        {saved ? 'Do not enter this payment again.' : 'Confirmation was lost. The payment may already be saved. Do not enter it again until you know what happened.'}
      </p>
    </>
  );
}

export default function PaymentRecoveryNotice({ payment, canSeeHistory, message, onChecked, inDialog = false }: Props) {
  const [farm, setFarm] = useState<string | null>(null);
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadFarm() {
      try {
        const { data, error } = await supabase.from('customers').select('farm_name, account_number').eq('id', payment.customerId).maybeSingle();
        if (active) setFarm(error || !data?.farm_name ? '' : data.farm_name + (data.account_number ? ' #' + data.account_number : ''));
      } catch {
        if (active) setFarm('');
      }
    }
    void loadFarm();
    return () => { active = false; };
  }, [payment.customerId]);

  // Read with this login's own access, and only if it is still that farm's invoice.
  useEffect(() => {
    if (!payment.invoiceId) return;
    let active = true;
    supabase.from('invoices').select('invoice_number').eq('id', payment.invoiceId).eq('customer_id', payment.customerId).maybeSingle()
      .then(({ data }) => { if (active) setInvoiceNumber(data?.invoice_number ?? ''); }, () => { /* The farm, amount and date still show. */ });
    return () => { active = false; };
  }, [payment.invoiceId, payment.customerId]);

  const content = (
    <>
      <NoticeStart saved={payment.saved} inDialog={inDialog} />
      <p className="font-semibold">{farm ?? 'Looking up farm…'}{farm === '' && 'Farm unavailable — contact the office'} · {formatExactCents(BigInt(payment.cents))}{invoiceNumber && ` · invoice ${invoiceNumber}`}</p>
      <p>Payment date {parseLocalDate(payment.paymentDate).toLocaleDateString('en-US')}. Attempted {new Date(payment.started).toLocaleString('en-US', { timeZone: 'America/Chicago' })} Central. Near midnight, check the adjacent day too.</p>
      {!!payment.earlierDays?.length && <p>Also check the earlier payment dates: {payment.earlierDays.map(day => parseLocalDate(day).toLocaleDateString('en-US')).join(', ')}.</p>}
      {!payment.saved && <>
      {payment.override && <p>You chose Record Anyway. Check for an additional receipt beyond the earlier match.</p>}
      {canSeeHistory && farm ? (
        <p>Check <Link to="/payment-history" target="_blank" rel="noopener noreferrer" className="font-semibold underline">Payment History</Link> or ask the office to confirm the outcome.</p>
      ) : <p>Ask the office to confirm the outcome.</p>}
      <p>Even one matching receipt could be an earlier payment. A missing entry may still be processing. If unsure, wait for the office to verify.</p>
      </>}
      {message && <p role="alert">{message}</p>}
      <Button loading={checking} onClick={async () => {
        setChecking(true);
        try { await onChecked(); } finally { setChecking(false); }
      }}>{payment.saved ? 'Continue' : 'I checked the outcome — continue'}</Button>
      <p className="text-sm">{inDialog ? 'This closes the warning and reloads the invoice. Click Record payment again for a new payment.' : 'This opens a blank payment.'} It does not send or undo anything.</p>
    </>
  );
  return inDialog ? <div className="space-y-3">{content}</div> : <Card className="space-y-3">{content}</Card>;
}
