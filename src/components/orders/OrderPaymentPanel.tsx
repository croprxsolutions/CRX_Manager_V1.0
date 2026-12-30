/**
 * T1.3 order deposits (design approved 24 Dec, canvas page t13; the fallback, 24 Dec): "Payments on this order",
 * under the order's money summary. What is held for this order, what its invoices were paid, what is still to
 * collect, and every line behind it: a check taken, prepay moved in, money released. Nothing applies held money by
 * itself: admin or Office release it to customer prepay, then apply prepay to the invoice on the Prepay screen.
 * Admin and Office take payments here; a sales rep on the customer reads it. Money comes from
 * get_order_deposit_summary in whole cents, and so does whether the order can still take a payment (order_open);
 * this panel only shows it.
 */
import { useCallback, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, RefreshCw, Wallet } from 'lucide-react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Skeleton from '../ui/Skeleton';
import TakeOrderPaymentDialog, { ReleaseOrderDepositDialog, UseCustomerPrepayDialog } from './TakeOrderPaymentDialog';
import type { PendingSlot } from '../../hooks/usePendingOrderSave';
import { useAuth } from '../../contexts/AuthContext';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { useIsBelowXl, useIsPhone } from '../../hooks/useIsPhone';
import type { OrderPayments } from '../../hooks/useOrderDepositSummary';
import { formatCents as fmt } from '../../lib/money';
import {
  closedLine, depositRows, formatEntryDate, heldLine, orderPaymentActions, PREPAY_APPLY_STATUSES, type DepositRelease, type DepositRow, type PaymentAction,
} from '../../lib/orderDeposits';
import type { OrderDepositSummary } from '../../types';

export type OrderPaymentDialogKind = 'take' | 'prepay';

interface OrderPaymentPanelProps {
  order: { id: string; order_number: string; customer_id: string };
  customerName: string;
  /** For the link to the customer's Prepay screen after a release. */
  customerId?: string;
  pay: OrderPayments;
  /** The order's invoices as the page shows them: a balance left on one is where freight, tax and other charges are paid. */
  invoices?: Array<{ id: string; balance_cents?: number | null; customer_id?: string | null; status?: string | null }>;
  /** Which dialog is open. The page owns it, so its More actions menu opens the same two dialogs. */
  dialog: OrderPaymentDialogKind | null;
  onDialog: (dialog: OrderPaymentDialogKind | null) => void;
  /** After a save: the page re-reads the order and its invoices. */
  onChanged: () => void;
}

const PHONE_ROWS = 5;
// The table with its Release column needs about this much room; in a narrower card the lines stack as on a phone.
const TABLE_MIN_PX = 560;
const WHY_ID = 'order-payments-why';
const OFF = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';
// 44px where a finger presses it (a phone, a tablet at any width).
const TOUCH = 'pointer-coarse:min-h-11';

/**
 * True while the element is too narrow for the table. It follows the card's own width, not the window's: a tablet
 * with the sidebar open leaves the card less room than a phone's layout breakpoint would suggest.
 */
function useTooNarrowForTable() {
  const [narrow, setNarrow] = useState(false);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    // 0 is "not laid out yet": keep the table.
    const read = () => setNarrow(el.clientWidth > 0 && el.clientWidth < TABLE_MIN_PX);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, narrow] as const;
}

/** `onRelease` is set only for a viewer who may release (admin or Office). `releaseOff`: the figures are not fresh. */
interface RowsProps { rows: DepositRow[]; onRelease?: (release: DepositRelease) => void; releaseOff?: boolean }

/** Quiet on purpose, never red: it moves nothing out of the customer's money. */
function ReleaseButton({ release, onRelease, off, label }: { release: DepositRelease; onRelease: (release: DepositRelease) => void; off?: boolean; label?: string }) {
  return (
    <Button variant="secondary" size="sm" className={`max-md:min-h-11 ${TOUCH}`} aria-label={label ?? `Release ${release.from}`} disabled={off} onClick={() => onRelease(release)}>
      Release
    </Button>
  );
}

/** A line's reference text, with every invoice number kept on one line. */
function Reference({ text }: { text: string }) {
  return <>{text.split(/(\bINV-[\w-]+)/).map((part, i) => (i % 2 ? <span key={i} className="whitespace-nowrap">{part}</span> : part))}</>;
}

function RowsTable({ rows, onRelease, releaseOff }: RowsProps) {
  const actions = !!onRelease && rows.some((row) => row.release);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-200 text-left text-xs font-medium text-secondary">
            <th scope="col" className="py-2 pr-4 font-medium">Date</th>
            <th scope="col" className="py-2 pr-4 font-medium">What happened</th>
            <th scope="col" className="py-2 pr-4 font-medium">Reference</th>
            <th scope="col" className="py-2 pr-4 text-right font-medium">Amount</th>
            <th scope="col" className="py-2 text-right font-medium">Held after</th>
            {actions && <th scope="col" className="py-2 pl-4"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map((row) => (
            <tr key={row.key}>
              <td className="whitespace-nowrap py-2.5 pr-4 text-secondary">{formatEntryDate(row.date)}</td>
              <th scope="row" className="py-2.5 pr-4 text-left font-medium text-nav-dark">{row.label}</th>
              <td className="py-2.5 pr-4 text-secondary wrap-anywhere">
                <Reference text={row.reference} />
                {/* As a phone says "Still held on it", for whoever can release it. */}
                {onRelease && row.release && <span className="whitespace-nowrap tabular-nums">{` · ${fmt(row.release.stillHeldCents)} still held`}</span>}
              </td>
              <td className="whitespace-nowrap py-2.5 pr-4 text-right font-medium tabular-nums text-nav-dark">{row.amount}</td>
              <td className="whitespace-nowrap py-2.5 text-right tabular-nums text-secondary">{fmt(row.heldAfterCents)}</td>
              {actions && <td className="py-1.5 pl-4 text-right">{row.release && <ReleaseButton release={row.release} onRelease={onRelease} off={releaseOff} />}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Phones and narrow cards: each line stacks, "Held after" stays, and a long history shows its newest five first. */
function RowsList({ rows, onRelease, releaseOff }: RowsProps) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, PHONE_ROWS);
  return (
    <>
      <ul className="divide-y divide-gray-100">
        {shown.map((row) => (
          <li key={row.key} className="flex flex-col gap-0.5 py-2.5 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 font-medium text-nav-dark">{row.label}</span>
              <strong className="whitespace-nowrap tabular-nums text-nav-dark">{row.amount}</strong>
            </div>
            <div className="flex items-baseline justify-between gap-3 text-xs text-secondary">
              <span className="min-w-0 wrap-anywhere">{formatEntryDate(row.date)}{row.reference && <> · <Reference text={row.reference} /></>}</span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">Held after {fmt(row.heldAfterCents)}</span>
            </div>
            {onRelease && row.release && (
              <div className="mt-1 flex items-center justify-between gap-3 text-xs text-secondary">
                <span className="min-w-0 tabular-nums">Still held on it: {fmt(row.release.stillHeldCents)}</span>
                <ReleaseButton release={row.release} onRelease={onRelease} off={releaseOff} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {rows.length > shown.length && (
        <Button variant="secondary" className={`mt-2 w-full ${TOUCH}`} onClick={() => setAll(true)}>Show {rows.length - shown.length} earlier</Button>
      )}
    </>
  );
}

/** How the database works out "Still to collect" (balance_cents): order total, held and paid are its ceiling, not its sum. */
const STILL_CAPTION = "What this customer still owes or will be billed for on this order, up to the order total, less what is held.";

function Figures({ summary }: { summary: OrderDepositSummary }) {
  // What the order's invoices no longer owe by any route (released deposit applied, a payment, a credit, a write-off)
  // is its own figure. Still to collect is the database's own figure, not a sum of these.
  const { held_cents: held, paid_other_cents: other } = summary;
  return (
    <div className="min-w-0">
      <dl className="flex flex-wrap gap-x-8 gap-y-2 [&>div]:max-w-[230px]">
        <div>
          <dt className="text-xs text-secondary">Held for this order</dt>
          <dd className={`text-xl font-semibold tabular-nums ${held > 0 ? 'text-crx-green' : 'text-nav-dark'}`}>{fmt(held)}</dd>
        </div>
        {other > 0 && (
          <div>
            <dt className="text-xs text-secondary">Paid on its invoices</dt>
            <dd className="text-xl font-semibold tabular-nums text-nav-dark">{fmt(other)}</dd>
            <dd className="text-xs text-secondary">Payments, prepay, credits, discounts or write-offs</dd>
          </div>
        )}
        {/* Only an open order still has money to collect here. */}
        {summary.order_open && (
          <div>
            <dt className="text-xs text-secondary">Still to collect</dt>
            <dd className={`text-xl font-semibold tabular-nums ${summary.balance_cents > 0 ? 'text-red-800' : 'text-crx-green'}`}>{fmt(summary.balance_cents)}</dd>
            <dd className="text-xs text-secondary">{STILL_CAPTION}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

/** A button that stays focusable when it is off, so its reason is read out and shown. */
function ActionButton({ label, action, primary, onPress }: { label: string; action: PaymentAction; primary: boolean; onPress: () => void }) {
  return (
    <Button variant={primary ? 'primary' : 'secondary'} className={`w-full md:w-auto ${TOUCH} ${OFF}`}
      aria-disabled={action.disabled || undefined} aria-describedby={action.disabled ? WHY_ID : undefined} onClick={() => { if (!action.disabled) onPress(); }}>
      {label}
    </Button>
  );
}

function Warning({ title, detail, retry, onRetry }: { title: string; detail?: string; retry: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-nav-dark">
      <div className="flex gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" aria-hidden="true" />
        <div>
          <strong>{title}</strong>
          {detail && <div className="text-secondary">{detail}</div>}
        </div>
      </div>
      <Button variant="secondary" className={TOUCH} icon={<RefreshCw className="h-4 w-4" />} onClick={onRetry}>{retry}</Button>
    </div>
  );
}

/** Loading, not allowed, failed, or shown but not refreshed: what the panel says above (or instead of) the payment lines. */
function LoadState({ pay }: { pay: OrderPayments }) {
  if (pay.load === 'loading') {
    return (
      <div role="status" className="flex flex-col gap-2">
        <span className="sr-only">Loading payments…</span>
        <Skeleton className="h-9 w-56" /><Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (pay.load === 'denied') return <p className="text-sm text-secondary">You can't see the payments on this order. Ask the office.</p>;
  if (pay.load === 'failed') {
    return <Warning title="Couldn't load the payments on this order." detail="The order and its invoices are fine. Check your connection, then try again." retry="Try again" onRetry={pay.reload} />;
  }
  // The figures below are the last ones read. The payment buttons stay off until a read succeeds.
  return pay.stale ? <Warning title="Could not refresh. Figures may be out of date." retry="Retry" onRetry={pay.reload} /> : null;
}

/**
 * The one line about held money (heldLine). On a closed or cancelled order that still holds money it asks for the
 * release, with Release beside it for admin and Office when one credit holds it; with more, each line below has its own.
 */
function HeldNote({ summary, rows, owing, onRelease, off }: {
  summary: OrderDepositSummary; rows: DepositRow[]; owing: number[]; onRelease?: (release: DepositRelease) => void; off: boolean;
}) {
  const line = heldLine(summary, !!onRelease, owing);
  if (!line) return null;
  const held = rows.flatMap((row) => (row.release ? [row.release] : []));
  const latest = held.length === 1 ? held[0] : undefined;
  if (!line.ended) return <p className="text-[13px] text-secondary wrap-anywhere">{line.text}</p>;
  return (
    <p className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] text-nav-dark">
      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-800" aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">{line.text}</span>
      {onRelease && latest && <ReleaseButton release={latest} onRelease={onRelease} off={off} label="Release what is still held" />}
    </p>
  );
}

/**
 * "<lead> Apply it to the invoice on the Prepay screen.", with the way to the customer's Prepay workspace when the page
 * gave the customer: an inline link, or on a phone a 44px button under the sentence. `guard`: the standing line about
 * the customer's prepay, green-tinted with a wallet icon.
 */
function ApplyOnPrepay({ lead, customerId, guard }: { lead: string; customerId?: string; guard?: boolean }) {
  const isPhone = useIsPhone();
  const navigate = useNavigate();
  const to = customerId ? `/prepay?tab=workspace&customer=${encodeURIComponent(customerId)}` : null;
  const name = to && !isPhone ? <Link to={to} className="font-medium text-crx-green hover:underline">Prepay screen</Link> : 'Prepay screen';
  const box = guard ? 'rounded-xl border border-crx-green/30 bg-crx-green-tint px-3 py-2.5' : '';
  return (
    <div className={`flex flex-col items-start gap-2 ${box}`}>
      <p role={guard ? undefined : 'status'} className="flex gap-2 text-[13px] text-nav-dark wrap-anywhere">
        {guard && <Wallet className="mt-0.5 h-4 w-4 shrink-0 text-crx-green" aria-hidden="true" />}
        <span>{lead} Apply it to the invoice on the {name}.</span>
      </p>
      {to && isPhone && <Button variant="secondary" className="min-h-11 w-full" onClick={() => navigate(to)}>Open Prepay screen</Button>}
    </div>
  );
}

/**
 * After a release (`released`, on this order) and the standing prepay line (`freePrepay` above 0): the next step. With
 * the standing line on screen the release line only says what was released, so the instruction is said once.
 */
function NextSteps({ released, orderId, freePrepay, customerId, summary }: {
  released: { orderId: string; cents?: number } | null; orderId: string; freePrepay: number; customerId?: string; summary: OrderDepositSummary | null;
}) {
  const lead = released?.cents && released.orderId === orderId ? `Released ${fmt(released.cents)} to prepay.` : null;
  // A cancelled, voided or deleted order has no invoice to apply it to.
  const noInvoice = !!summary && ['cancelled', 'voided', 'deleted'].includes(summary.order_state);
  return (
    <>
      {lead && (freePrepay > 0 || noInvoice ? <p role="status" className="text-[13px] text-nav-dark">{lead}</p> : <ApplyOnPrepay lead={lead} customerId={customerId} />)}
      {freePrepay > 0 && <ApplyOnPrepay lead={`This customer has ${fmt(freePrepay)} in prepay.`} customerId={customerId} guard />}
    </>
  );
}

function NoPayments({ summary, canTake }: { summary: OrderDepositSummary; canTake: boolean }) {
  return (
    <p className="rounded-xl border border-dashed border-gray-300 px-4 py-5 text-sm text-secondary">
      {/* An order paid on its invoices (or written off) has payments: it only has no deposit. */}
      <strong className="text-nav-dark">{summary.paid_other_cents > 0 ? 'No deposit was taken on this order.' : 'No payments on this order yet.'}</strong>
      {canTake && summary.order_open && ' Take a check when the grower hands one over, or hold part of their prepay for this order. It stays held for this order until someone releases it.'}
    </p>
  );
}

/** Why Release is off on a closed order while the figures are read again. On an open one the line under the payment buttons says it. */
function ClosedRefreshing({ summary, pay }: { summary: OrderDepositSummary; pay: OrderPayments }) {
  if (summary.order_open || pay.fresh || pay.stale) return null;
  return <p role="status" className="text-xs text-secondary">Refreshing the figures…</p>;
}

/** The payment lines and, for admin and Office, the Release dialog a line with money still held opens. */
function Lines({ order, customerName, pay, slot, summary, canTake, owing, onSaved }: Pick<OrderPaymentPanelProps, 'order' | 'customerName' | 'pay'> & {
  slot: PendingSlot; summary: OrderDepositSummary; canTake: boolean; owing: number[]; onSaved: (next: OrderDepositSummary | null, released?: number) => void;
}) {
  const { role, profile } = useAuth();
  const isPhone = useIsPhone();
  const [box, narrow] = useTooNarrowForTable();
  const userId = profile?.id ?? '';
  // Held here, not in the dialog: a retry key has to outlive a closed and reopened dialog.
  const releaseKeys = useIdempotencyKey('release_order_deposit', userId);
  // Tied to its order: the page is reused across /orders/:id.
  const [releasing, setReleasing] = useState<{ orderId: string; target: DepositRelease } | null>(null);
  // One left open on another order is dropped, so coming back to that order does not reopen it.
  if (releasing && releasing.orderId !== order.id) setReleasing(null);
  // A late answer for another order must not close this order's dialog.
  const close = () => setReleasing((now) => (now?.orderId === order.id ? null : now));
  const rows = depositRows(summary.entries);
  // Admin and Office release, wherever money is still held (a cancelled or closed order too). release_order_deposit refuses anyone else.
  const canRelease = (role === 'admin' || role === 'office') && !!userId;
  // Opening it reads the figures again; it sends nothing until that read is in.
  const openRelease = canRelease ? (release: DepositRelease) => { pay.reload(); setReleasing({ orderId: order.id, target: release }); } : undefined;
  const opened = canRelease && releasing?.orderId === order.id ? releasing.target : null;
  // The dialog's figures follow a re-read of the payments: a line that no longer offers a release has nothing held.
  const target = opened && (rows.find((row) => row.release?.creditId === opened.creditId)?.release ?? { ...opened, stillHeldCents: 0 });
  const Rows = isPhone || narrow ? RowsList : RowsTable;
  if (rows.length === 0) return <NoPayments summary={summary} canTake={canTake} />;
  return (
    <div ref={box} className="flex min-w-0 flex-col gap-3">
      <HeldNote summary={summary} rows={rows} owing={owing} onRelease={openRelease} off={!pay.fresh} />
      {/* Release is off until the figures are fresh (not stale, not being read again): what is still held may have changed. */}
      <Rows rows={rows} releaseOff={!pay.fresh} onRelease={openRelease} />
      {openRelease && <ClosedRefreshing summary={summary} pay={pay} />}
      {target && (
        <ReleaseOrderDepositDialog key={`${order.id} ${target.creditId}`} order={order} customerName={customerName} target={target} userId={userId}
          idem={releaseKeys} pay={pay} slot={slot} onClose={close}
          onSaved={(next, released) => { close(); onSaved(next, released); }} />
      )}
    </div>
  );
}

/** A save with no answer, after its dialog was closed: said in the panel too, with the way back to it. */
function PendingLine({ pending, hidden, onCheck }: { pending: PendingSlot['pending']; hidden: boolean; onCheck: (dialog: OrderPaymentDialogKind) => void }) {
  if (!pending || hidden) return null;
  return (
    <p className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] text-nav-dark">
      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-800" aria-hidden="true" />
      <span>{`A ${pending.what} got no answer.`}</span>
      <Button variant="secondary" size="sm" onClick={() => onCheck(pending.noun === 'move' ? 'prepay' : 'take')}>Check what happened</Button>
    </p>
  );
}

/** The two office buttons and the one line under them: why one is off, or what prepay there is to use. */
function Actions({ canTake, actions, summary, prepayFirst, onDialog }: {
  canTake: boolean; actions: ReturnType<typeof orderPaymentActions>; summary: OrderDepositSummary | null; prepayFirst: boolean;
  onDialog: (dialog: OrderPaymentDialogKind) => void;
}) {
  const stacked = useIsBelowXl();
  // Closed or cancelled (order_open false): no payment buttons, for anyone; release stays on the lines. Only admin and
  // Office record payments, so only they are told where. The header is stacked then: this sits left, under the figures.
  const closed = summary && closedLine(summary, canTake);
  if (closed) return <p className="text-sm text-secondary">{closed}</p>;
  if (!canTake) return <p className="text-xs text-secondary xl:max-w-xs xl:text-right">The office takes payments. You can see them here.</p>;
  const why = actions.take.reason ?? actions.prepay.reason ?? (summary ? `Customer prepay available: ${fmt(summary.free_prepay_cents)}` : '');
  const prepay = <ActionButton key="prepay" label="Use customer prepay" action={actions.prepay} primary={false} onPress={() => onDialog('prepay')} />;
  // On a paid order a new check would only go to customer prepay: still possible, no longer the main action. Nor is it
  // while the customer has prepay to apply to an invoice that owes (prepayFirst): that would ask for a second check.
  const take = <ActionButton key="take" label="Take payment" action={actions.take} primary={!prepayFirst && (!summary || summary.balance_cents > 0)} onPress={() => onDialog('take')} />;
  return (
    <div className="flex flex-col gap-1.5 xl:items-end">
      {/* Take payment leads on a phone and a tablet (the buttons sit under the figures, read left to right) and closes the row on a desktop. */}
      <div className="flex flex-col gap-2 md:flex-row">{stacked ? [take, prepay] : [prepay, take]}</div>
      <p id={WHY_ID} className="text-xs text-secondary wrap-anywhere xl:max-w-xs xl:text-right">{why}</p>
    </div>
  );
}

/**
 * What each invoice prepay can be applied to still owes, above zero: billed to the order's own customer and posted or
 * overdue, as the Prepay workspace lists them. A draft, or another payer's Bill Split invoice, cannot take it.
 */
const owingOf = (invoices: NonNullable<OrderPaymentPanelProps['invoices']>, customerId?: string) =>
  invoices.flatMap((invoice) => ((invoice.balance_cents ?? 0) > 0 && invoice.customer_id === customerId
    && (PREPAY_APPLY_STATUSES as readonly (string | null | undefined)[]).includes(invoice.status) ? [invoice.balance_cents as number] : []));

/**
 * The customer's free prepay, for admin and Office, on an open order an invoice of which still owes; 0 otherwise. Said
 * for as long as it is true, not only after a release, so nobody asks the grower for a second check.
 */
const prepayToApply = (canTake: boolean, summary: OrderDepositSummary | null, owing: number[]) =>
  (canTake && summary?.order_open && owing.length > 0 ? summary.free_prepay_cents : 0);

// Figures and buttons side by side from xl; stacked on a closed or cancelled order, whose sentence sits under the figures.
const headerRow = (summary: OrderDepositSummary | null) => (summary && !summary.order_open ? '' : 'xl:flex-row xl:items-start xl:justify-between');

export default function OrderPaymentPanel({ order, customerName, customerId, pay, invoices = [], dialog, onDialog, onChanged }: OrderPaymentPanelProps) {
  const { role, profile } = useAuth();
  const userId = profile?.id ?? '';
  // Held here, not in the dialogs: a retry key has to outlive a closed and reopened dialog.
  const takeKeys = useIdempotencyKey('take_order_payment', userId);
  const prepayKeys = useIdempotencyKey('move_prepay_to_order', userId);
  // A save of this order that got no answer, held by the page's read for all three dialogs, for this visit only.
  const { slot } = pay;
  const canTake = role === 'admin' || role === 'office';
  const { summary } = pay;
  // The last summary read: an open dialog keeps its figures (and stays open) if a later read fails or is refused.
  const [kept, setKept] = useState(summary);
  if (summary && summary !== kept) setKept(summary);
  const forDialog = summary ?? (kept?.order_id === order.id ? kept : null);
  const owing = owingOf(invoices, customerId);
  // Any balance left on an invoice of the order (a draft too) is where freight, tax and other charges are paid.
  const actions = orderPaymentActions(pay.load, summary, {
    stale: pay.stale, refreshing: !pay.fresh, invoicesOwe: invoices.some((invoice) => (invoice.balance_cents ?? 0) > 0),
  });
  // After a release (from its dialog, or resent from another): the next step, for this order only.
  const [released, setReleased] = useState<{ orderId: string; cents?: number } | null>(null);
  const freePrepay = prepayToApply(canTake, summary, owing);
  // The summary a save returns shows at once (a resend returns none); it is read again so the page and the panel agree.
  const saved = (next: OrderDepositSummary | null, cents?: number) => {
    if (next) pay.setSummary(next);
    pay.reload(); onDialog(null); onChanged();
    setReleased({ orderId: order.id, cents });
  };
  // A dialog opens on the figures as the database has them now: reading them again turns its save off (not fresh)
  // until the read is in, and an amount nobody has typed then follows it.
  const open = (kind: OrderPaymentDialogKind) => { pay.reload(); onDialog(kind); };
  const dialogProps = forDialog && userId && canTake
    ? { order, customerName, summary: forDialog, pay, slot, userId, onClose: () => onDialog(null), onSaved: saved }
    : null;

  return (
    <Card>
      <section aria-labelledby="order-payments-title" className="flex flex-col gap-4">
        <div className={`flex flex-col gap-3 ${headerRow(summary)}`}>
          <div className="min-w-0">
            <h2 id="order-payments-title" className="text-base font-semibold text-nav-dark">Payments on this order</h2>
            {summary && <div className="mt-2"><Figures summary={summary} /></div>}
          </div>
          {pay.load !== 'denied' && <Actions canTake={canTake} actions={actions} summary={summary} prepayFirst={freePrepay > 0} onDialog={open} />}
        </div>
        <LoadState pay={pay} />
        <PendingLine pending={slot.pending} hidden={!!dialog} onCheck={open} />
        <NextSteps released={released} orderId={order.id} freePrepay={freePrepay} customerId={customerId} summary={summary} />
        {summary && <Lines order={order} customerName={customerName} pay={pay} slot={slot} summary={summary} canTake={canTake} owing={owing} onSaved={saved} />}
      </section>
      {/* Once open, a dialog stays until it is closed or saved: re-read figures that turn its button off never take it (and what was typed) away. */}
      {dialogProps && dialog === 'take' && <TakeOrderPaymentDialog key={order.id} {...dialogProps} idem={takeKeys} />}
      {dialogProps && dialog === 'prepay' && <UseCustomerPrepayDialog key={order.id} {...dialogProps} idem={prepayKeys} />}
    </Card>
  );
}
