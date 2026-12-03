/** Payment History's M9 parts: the ⋯ menu (Mark check as returned, Void payment last), status, phone card, dialog. */
import type { ReactNode } from 'react';
import { Ban, DollarSign, Lock, RotateCcw, XCircle } from 'lucide-react';
import Card from '../ui/Card';
import ActionMenu, { type ActionMenuItem } from '../ui/ActionMenu';
import Badge from '../ui/Badge';
import RefundOrReturnDialog from './RefundOrReturnDialog';
import { alreadyReturnedReason, RETURN_NOT_CHECK_REASON } from '../../lib/m9Reversals';
import { formatCents as fmt, formatCentsMinus, formatExactCents, formatExactCentsMinus } from '../../lib/money';
import { parseLocalDate } from '../../lib/dateUtils';
import { receivedNote, type ReceivedRow, type ReceivedTotals } from '../../lib/paymentsReceived';

export interface PaymentRow {
  id: string;
  customer_id: string;
  farm_name: string;
  is_active: boolean;
  payment_method: string | null;
  check_number: string | null;
  reference_number: string | null;
  total_payment_cents: number;
  payment_date: string | null;
  created_at: string;
  /** X3/X7: a returned check's negative row on the day it was recorded (no expand, no menu). */
  returnOf?: ReceivedRow;
}

const reference = (r: PaymentRow) => r.check_number || r.reference_number || '';

/** The admin's ⋯ menu on an active payment: Mark check as returned, then Void payment as the red last item. */
export function PaymentActions<T extends PaymentRow>({ r, returnedOn, onReturn, onVoid }: {
  r: T; returnedOn: string | undefined; onReturn: (r: T) => void; onVoid: (r: T) => void;
}) {
  if (!r.is_active) return null;
  const notCheck = r.payment_method !== 'check';
  const items: ActionMenuItem[] = [{
    id: 'return', label: 'Mark check as returned',
    icon: returnedOn || notCheck ? <Lock className="h-4 w-4" /> : <RotateCcw className="h-4 w-4" />,
    disabled: !!returnedOn || notCheck,
    disabledReason: returnedOn ? alreadyReturnedReason(returnedOn) : RETURN_NOT_CHECK_REASON(r.payment_method),
    description: `Returns all of check ${reference(r)} (${fmt(r.total_payment_cents || 0)}). Opens with the check picked.`,
    onAction: () => onReturn(r),
  }];
  // A returned check is never voided (the server refuses PAYMENT_RETURNED).
  if (!returnedOn) items.push({ id: 'void', label: 'Void payment', icon: <Ban className="h-4 w-4" />, danger: true, onAction: () => onVoid(r) });
  return (
    <div className="flex justify-end">
      <ActionMenu label={`More actions for ${r.payment_method || 'payment'} ${reference(r)}`.trim()} items={items} />
    </div>
  );
}

const shortDay = (ymd: string) => parseLocalDate(ymd).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const longDay = (ymd: string) => parseLocalDate(ymd).toLocaleDateString();

/** returnedOn: the day its return was recorded ("Returned Nov 20"). A return row says "Returned check". */
export function PaymentStatus({ r, returnedOn }: { r: PaymentRow; returnedOn: string | undefined }) {
  if (r.returnOf) {
    return <Badge variant="danger" normalCase className="gap-1 lg:whitespace-nowrap"><RotateCcw className="h-3 w-3" aria-hidden="true" />Returned check</Badge>;
  }
  if (returnedOn) return <Badge variant="danger" normalCase className="lg:whitespace-nowrap">Returned {shortDay(returnedOn)}</Badge>;
  return r.is_active ? <Badge variant="success">Active</Badge> : <Badge variant="danger">Voided</Badge>;
}

/** A total: a true minus and red when negative (a returned check). */
export function PaymentTotal({ cents }: { cents: number }) {
  return <span className={`font-medium tabular-nums whitespace-nowrap ${cents < 0 ? 'text-red-700' : ''}`}>{formatCentsMinus(cents)}</span>;
}

/** Phone: each payment is a card (customer and total, then date, method, status and the ⋯ menu, then its note). */
export function PaymentMobileRow({ r, status, actions, note }: { r: PaymentRow; status: ReactNode; actions: ReactNode; note: string | null }) {
  const day = r.payment_date ? longDay(r.payment_date) : new Date(r.created_at).toLocaleDateString();
  return (
    <div className={`px-4 py-3.5 ${r.returnOf ? 'border-l-[3px] border-red-200 bg-red-50/55' : ''}`}>
      <div className="flex items-baseline justify-between gap-3"><b className="text-nav-dark">{r.farm_name}</b><b><PaymentTotal cents={r.total_payment_cents || 0} /></b></div>
      {/* On a narrow phone a long reference pushes the status and menu to their own line, never off the card. */}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-secondary">
        {/* A check number and a status never break across lines. */}
        <span>{day} · <span className="whitespace-nowrap"><span className="capitalize">{r.payment_method || '—'}</span> {reference(r)}</span></span>
        <span className="ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap">{status}{actions}</span>
      </div>
      {note && <p className="mt-1 text-xs text-secondary">{note}</p>}
    </div>
  );
}

/** "Mark check as returned" from a payment row: the returned-check form with this payment picked (M9). */
export function ReturnCheckDialog({ payment, onClose, onRecorded }: { payment: PaymentRow | null; onClose: () => void; onRecorded: () => void }) {
  if (!payment) return null;
  return (
    <RefundOrReturnDialog key={payment.id} open onClose={onClose} onRecorded={onRecorded} customerId={payment.customer_id}
      farmName={payment.farm_name} allocationSetId={payment.id} fromLabel="Payment History" />
  );
}

/** The Prepay Credits note: how many checks entered there the totals include, and any that came back. */
function prepayNote(count: number, cents: bigint, cameBack: number): string | null {
  if (count === 0 && cameBack === 0) return null;
  const back = cameBack === 1 ? ' One came back: its Returned check row is listed.'
    : cameBack > 1 ? ` ${cameBack} came back: their Returned check rows are listed.` : '';
  return `Totals include ${count} check(s) entered on Prepay Credits (${formatExactCents(cents)}), not listed below.${back} Export CSV lists each one.`;
}

function SummaryCard({ icon, tint, label, children }: { icon: ReactNode; tint: string; label: string; children: ReactNode }) {
  return (
    <Card>
      <div className="flex items-center gap-3 mb-2">
        <div className={`w-10 h-10 rounded-lg ${tint} flex items-center justify-center`}>{icon}</div>
        <span className="text-sm text-secondary">{label}</span>
      </div>
      {children}
    </Card>
  );
}

/** X3/X7: Payments Received (as Month-End counts it), Total Payments, Voided Payments and the Prepay Credits note. */
export function PaymentHistoryCards({ totals, listed, voided, caption, cameBack }: {
  totals: ReceivedTotals; listed: number; voided: number; caption: string; cameBack: number;
}) {
  const note = prepayNote(totals.prepayCount, totals.prepayCents, cameBack);
  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <SummaryCard icon={<DollarSign className="w-5 h-5 text-crx-green" />} tint="bg-crx-green-light" label="Payments Received">
          <p className={`text-2xl font-semibold font-heading ${totals.cents < 0n ? 'text-red-700' : 'text-crx-green'}`}>{formatExactCentsMinus(totals.cents)}</p>
          <p className="text-xs font-medium text-nav-dark mt-1">{receivedNote(totals.count, totals.returnedCount, totals.returnedCents)}</p>
          <p className="text-xs text-secondary">{caption}</p>
        </SummaryCard>
        <SummaryCard icon={<DollarSign className="w-5 h-5 text-blue-600" />} tint="bg-blue-50" label="Total Payments">
          <p className="text-2xl font-semibold font-heading text-blue-600">{listed + totals.prepayCount + totals.legacyCount}</p>
          <p className="text-xs text-secondary mt-1">{caption}</p>
        </SummaryCard>
        <SummaryCard icon={<XCircle className="w-5 h-5 text-red-600" />} tint="bg-red-50" label="Voided Payments">
          <p className="text-2xl font-semibold font-heading text-red-600">{voided}</p>
          <p className="text-xs text-secondary mt-1">payments dated {caption}</p>
        </SummaryCard>
      </div>
      {note && <p className="text-sm text-secondary">{note}</p>}
    </>
  );
}
