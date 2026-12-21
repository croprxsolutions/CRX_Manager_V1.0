import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PendingPayment } from '../../hooks/usePaymentRecovery';
import { supabase } from '../../lib/db';
import { formatExactCents } from '../../lib/money';
import Button from '../ui/Button';
import Card from '../ui/Card';

interface Props {
  payment: PendingPayment;
  canSeeHistory: boolean;
  message: string;
  onChecked: () => Promise<void>;
}

export default function PaymentRecoveryNotice({ payment, canSeeHistory, message, onChecked }: Props) {
  const [farm, setFarm] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadFarm() {
      try {
        const { data, error } = await supabase.from('customers').select('farm_name').eq('id', payment.customerId).maybeSingle();
        if (active) setFarm(error ? '' : data?.farm_name ?? '');
      } catch {
        if (active) setFarm('');
      }
    }
    void loadFarm();
    return () => { active = false; };
  }, [payment.customerId]);

  return (
    <Card className="space-y-3">
      <h1 className="text-xl font-semibold text-nav-dark">Check the previous payment</h1>
      <p>Confirmation was lost. The payment may already be saved. Do not enter it again until you know what happened.</p>
      <p className="font-semibold">{farm ?? 'Looking up farm…'}{farm === '' && 'Farm unavailable — contact the office'} · {formatExactCents(BigInt(payment.cents))}</p>
      <p>Payment date {payment.paymentDate}. Sent {new Date(payment.started).toLocaleString()}. Near midnight, check the adjacent day too.</p>
      {!!payment.earlierDays?.length && <p>Also check the earlier payment dates: {payment.earlierDays.join(', ')}.</p>}
      {payment.override && <p>You chose Record Anyway. Check for an additional receipt beyond the earlier match.</p>}
      {canSeeHistory && farm ? (
        <p>Check <Link to="/payment-history" target="_blank" rel="noopener noreferrer" className="font-semibold underline">Payment History</Link> or ask the office to confirm the outcome.</p>
      ) : <p>Ask the office to confirm the outcome.</p>}
      <p>Even one matching receipt could be an earlier payment. A missing entry may still be processing. If unsure, wait for the office to verify.</p>
      {message && <p role="alert">{message}</p>}
      <Button loading={checking} onClick={async () => {
        setChecking(true);
        try { await onChecked(); } finally { setChecking(false); }
      }}>I checked the outcome — continue</Button>
      <p className="text-sm">This opens a blank payment. It does not send or undo anything.</p>
    </Card>
  );
}
