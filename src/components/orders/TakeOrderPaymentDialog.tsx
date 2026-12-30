/**
 * T1.3 order deposits (design approved 24 Dec, canvas page t13): the two office dialogs on an order.
 * Take payment (F12) records a check dated today and holds it for the order; what the order does not need goes to
 * customer prepay. Use customer prepay sets aside prepay the customer already has. The database decides and refuses
 * (take_order_payment, move_prepay_to_order); a refusal shows in the dialog and the form stays as typed.
 * A save owns what was typed: the form is locked while it runs. One gate for all three dialogs (useSave): a save is
 * sent only against fresh figures, and its answer is acted on only while the same visit to the order is still on screen.
 * A save that gets no answer is held above the dialogs, for the order (useOrderDepositSummary's slot): until the database answers it,
 * every one of the three shows it with one action that resends exactly it, so no second entry can be made meanwhile.
 */
import { useState, type ReactNode } from 'react';
import { AlertTriangle, CircleX, Info } from 'lucide-react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import { useToast } from '../ui/Toast';
import { Field } from '../prepay/RefundOrReturnParts';
import { inputClass, textareaClass } from '../prepay/formClasses';
import { useIsPhone } from '../../hooks/useIsPhone';
import type { OrderPayments } from '../../hooks/useOrderDepositSummary';
import type { PendingSave, PendingSlot, Saved } from '../../hooks/usePendingOrderSave';
import { hasRpcCode, RpcErrorCodes } from '../../lib/db';
import { todayInBusinessTz } from '../../lib/dateUtils';
import { centsToDollarInput, formatCents as fmt } from '../../lib/money';
import {
  answersPending, closedLine, formatEntryDate, isUncertainFailure, movePrepayToOrder, orderPaymentRefusal, readPositiveAmount, readRepeatRefusal,
  releaseOrderDeposit, resendFailure, takeOrderPayment, takePaymentToast, type DepositRelease,
} from '../../lib/orderDeposits';
import { duplicateCheckMessage, readDuplicateOutcome, useTwoTapRecordAnyway, type DuplicateOutcome } from '../../lib/paymentDuplicate';
import { RESEND_CUTOFF_MS } from '../../lib/pendingRetry';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import type { OrderDepositSummary } from '../../types';

interface BaseDialogProps {
  /** customer_id: the customer `customerName` is of. Take and move send it: the database refuses if the order has another by then. */
  order: { id: string; order_number: string; customer_id: string };
  customerName: string;
  userId: string;
  /**
   * Retry keys, one per exact request, kept by the page so they outlive this dialog: the same entry sent again (a lost
   * reply, a deadlock, a reopened dialog) replays the first answer instead of saving twice. Retired only on a save.
   */
  idem: { getKeyFor: (scope: string) => string; resetKeyFor: (scope: string) => void };
  /**
   * The page's read of the order's payments: whether its figures are fresh, its refresh (run after a refusal or a save
   * with no answer, and by Retry), and the ticket every answer is checked against.
   */
  pay: DialogPay;
  /** The order's save that got no answer, if any (held by the page's read of the payments for this visit). */
  slot: PendingSlot;
  onClose: () => void;
  /** `released`: set by a release, what it took off the hold (for the panel's next-step line). */
  /** `summary`: the order's figures right after this save; null after a resend, whose answer may be an older one. */
  onSaved: (summary: OrderDepositSummary | null, released?: number) => void;
}

type DialogPay = Pick<OrderPayments, 'fresh' | 'stale' | 'reload' | 'ticket'>;

interface DialogProps extends BaseDialogProps {
  /** The order's payments as last read: the figures shown, and what the amount opens filled with. */
  summary: OrderDepositSummary;
}

const OFF = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';
// What the save button points at when it is off: the warning to confirm, or why the figures cannot be used yet.
const WHY_ID = 'order-payment-why';
const STATE_ID = 'order-payment-figures';
const reportFailure = (err: unknown, action: string) =>
  Sentry.captureException(toSentryError(err), { tags: { source: 'order_payment', action } });

/** A refusal that asks to confirm a second one. `text`: the database's own sentence (a move, a release). */
type Warned = { entry: string; outcome: DuplicateOutcome; text?: string };

interface SaveRequest {
  what: string;
  noun: PendingSave['noun'];
  /** The confirm step's token. */
  token?: string;
  /** Sends the request and does what must happen even if the order was left: retire the key. */
  send: (token?: string) => Promise<Saved>;
  /** Retires the request's key: the same entry made again is then a new one. */
  forget: () => void;
  /** The warning when the refusal asks to confirm a second one; null for any other failure. */
  warn: (err: unknown) => Omit<Warned, 'entry'> | null;
  /** The words for any other failure. */
  fail: (err: unknown) => string;
}

/**
 * The one gate every save in these dialogs goes through. `entry` names what is on the form.
 * - Sent only against fresh figures (read, not stale, no read running) and while no save of this order is pending.
 *   While it runs the form is locked.
 * - Its answer, the toast too, is acted on only if the ticket taken when it was sent still holds (the same visit).
 * - No answer: the request is frozen and held for the order (slot), and the dialog shows it until it is answered.
 * - A refusal that asks to confirm a second one becomes a warning for that entry: only its confirm step sends again.
 */
function useSave(pay: DialogPay, slot: PendingSlot, entry: string, onSaved: BaseDialogProps['onSaved']) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [warned, setWarned] = useState<Warned | null>(null);
  // The warning belongs to the entry it was given for. A changed entry is a new try, also when it is changed back.
  if (warned && warned.entry !== entry) setWarned(null);
  const warning = warned?.entry === entry ? warned : undefined;
  const blocked = !pay.fresh;

  const run = async (request: SaveRequest) => {
    if (saving || blocked || slot.pending || (warning && !request.token)) return;
    const here = pay.ticket();
    setRefused(null);
    setSaving(true);
    let result: Saved;
    // Timed from the send, not from the failure: the server's receipt dates from when it got the request.
    const sentAt = Date.now();
    try {
      result = await request.send(request.token);
    } catch (err) {
      if (!here()) return;
      setSaving(false);
      // The figures may have moved under the refusal, or the save may have landed: read them again.
      if (isUncertainFailure(err)) {
        slot.hold({ what: request.what, noun: request.noun, sentAt, failure: request.fail(err), send: () => request.send(request.token), fail: request.fail, forget: request.forget });
        pay.reload();
        return;
      }
      const next = request.warn(err);
      setWarned(next && { ...next, entry });
      if (next) return;
      setRefused(request.fail(err));
      pay.reload();
      return;
    }
    if (!here()) return;
    setSaving(false);
    toast('success', result.toast);
    onSaved(result.summary, result.released);
  };
  // Whether a press would send now: only then does the form freeze what it sends (its amount, its day).
  const ready = !saving && !blocked && !slot.pending;
  return { saving, refused, refuse: setRefused, warning, blocked, ready, locked: saving, run };
}

/**
 * The save of this order that got no answer, in whichever of the three dialogs is open: its one action resends exactly
 * it. Only the database's answer for its key decides it (answersPending): no answer again, a lost session or a refusal
 * raised before the key is looked up keeps it here. A refusal after that hands the form back with the refusal.
 */
function PendingSaveView({ slot, pay, title, subtitle, onClose, onSaved, onRefused }: {
  slot: PendingSlot & { pending: PendingSave }; pay: DialogPay; title: string; subtitle: string; onClose: () => void;
  onSaved: BaseDialogProps['onSaved']; onRefused: (text: string) => void;
}) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const { pending } = slot;
  // Past the server's receipt window the same key could be saved a second time: it is checked by hand, never resent.
  // Read when the window opens, and again when its button is pressed (a window left open past the limit).
  const pastWindow = () => Date.now() - pending.sentAt > RESEND_CUTOFF_MS;
  const [expired, setExpired] = useState(pastWindow);
  if (expired) {
    // The entry was checked by hand: made again, it is a new one, never a replay of an answer the server still keeps.
    const close = () => { pending.forget(); slot.clear(); onClose(); };
    return (
      <Modal open onClose={close} title={title} subtitle={subtitle} footer={<div className="flex w-full justify-end"><Button variant="secondary" onClick={close}>Close</Button></div>}>
        <p role="alert" className="flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] text-nav-dark">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" aria-hidden="true" />
          <span>This entry was sent about a day ago and got no answer. Check the list on the order and the customer's prepay before entering it again.</span>
        </p>
      </Modal>
    );
  }
  const resend = async () => {
    if (saving) return;
    if (pastWindow()) { setExpired(true); return; }
    const here = pay.ticket();
    setSaving(true);
    try {
      const result = await pending.send();
      if (!here()) return;
      slot.clear();
      toast('success', result.toast);
      // The database answers a key it knows with what it answered the first time: others may have saved since.
      onSaved(null, result.released);
    } catch (err) {
      if (!here()) return;
      setSaving(false);
      if (answersPending(err)) {
        slot.clear();
        onRefused(pending.fail(err));
        pay.reload();
        return;
      }
      slot.hold({ ...pending, failure: resendFailure(err, pending.fail(err)) });
    }
  };
  return (
    <Modal open onClose={onClose} closeDisabled={saving} title={title} subtitle={subtitle}
      footer={
        <Footer saving={saving} savingText="Sending it again…" onClose={onClose}>
          <Button onClick={() => void resend()} loading={saving} aria-busy={saving}>{`Send the same ${pending.noun} again`}</Button>
        </Footer>
      }
    >
      <div role="alert" className="flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] text-nav-dark">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" aria-hidden="true" />
        <div>
          <strong>{`Your last ${pending.what} got no answer. Find out what happened before entering another.`}</strong>
          <div>{pending.failure}</div>
        </div>
      </div>
    </Modal>
  );
}

// Every input of a dialog sits in one of these: disabled as a whole while the save owns the entry.
const FORM = 'flex min-w-0 flex-col gap-3.5';

/** Why a new save cannot be sent yet: the figures are being read again, or the last read failed (with its Retry). */
function FiguresState({ pay }: { pay: DialogPay }) {
  if (pay.fresh) return null;
  if (!pay.stale) return <p id={STATE_ID} role="status" className="text-xs text-secondary">Refreshing the figures…</p>;
  return (
    <p id={STATE_ID} className="flex flex-wrap items-center gap-2 text-xs text-amber-800">
      Could not refresh. Figures may be out of date.
      <Button variant="secondary" size="sm" onClick={pay.reload}>Retry</Button>
    </p>
  );
}

function OrderFigures({ summary, pay }: { summary: OrderDepositSummary; pay: DialogPay }) {
  // Still to collect is the database's figure (still owed or not yet invoiced on the order, less what is held; never
  // more than order total less held and paid), not a sum of the others.
  const figures: Array<[string, number]> = [
    ['Order total', summary.order_total_cents], ['Held for this order', summary.held_cents], ['Still to collect', summary.balance_cents],
  ];
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-cream-dark bg-cream px-3.5 py-3">
      <dl className="grid grid-cols-3 gap-3">
        {figures.map(([label, cents]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-secondary">{label}</dt>
            <dd className="font-semibold tabular-nums text-nav-dark">{fmt(cents)}</dd>
          </div>
        ))}
      </dl>
      {summary.paid_other_cents > 0 && (
        <p className="text-xs text-secondary"><span className="tabular-nums">{fmt(summary.paid_other_cents)}</span> paid on its invoices (payments, prepay, credits, discounts or write-offs).</p>
      )}
      <FiguresState pay={pay} />
    </div>
  );
}

// The refusal on screen, which an off save button points at when the order closed while the dialog was open.
const REFUSED_ID = 'order-payment-refused';

function Refusal({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p id={REFUSED_ID} role="alert" className="flex gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-[13px] text-red-700">
      <CircleX className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>{text}</span>
    </p>
  );
}

function AmountField({ id, label = 'Amount', value, onChange, error, helper, focusFirst }: {
  id: string; label?: string; value: string; onChange: (v: string) => void; error?: string; helper: ReactNode; focusFirst?: boolean;
}) {
  return (
    <Field id={id} label={label} required error={error} helper={helper}>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-500" aria-hidden="true">$</span>
        <input id={id} inputMode="decimal" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error}
          aria-describedby={`${id}-help`} className={`${inputClass(error)} pl-7 tabular-nums`} data-autofocus={focusFirst || undefined} />
      </div>
    </Field>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-2 text-[13px] text-secondary">
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>{children}</span>
    </p>
  );
}

function Footer({ saving, savingText, onClose, children }: { saving: boolean; savingText: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="flex w-full flex-col-reverse gap-2.5 md:flex-row md:justify-end">
      <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
      {saving && <span role="status" className="sr-only">{savingText}</span>}
      {children}
    </div>
  );
}

/**
 * The confirm step of a refusal that asks whether this really is a second one, inside the dialog: two separate taps.
 * `labels`: the two button texts (Record Anyway, then Confirm Record Anyway, when not given).
 */
function ConfirmSecond({ outcome, saving, onRecord, labels, children }: {
  outcome: DuplicateOutcome; saving: boolean; onRecord: () => void; labels?: [string, string]; children: (armed: boolean) => ReactNode;
}) {
  const recordAnyway = useTwoTapRecordAnyway(outcome);
  const armed = recordAnyway.label !== 'Record Anyway';
  return (
    <div id={WHY_ID} role="alert" className="flex flex-col gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] text-nav-dark">
      <div className="flex gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" aria-hidden="true" />
        <div>{children(armed)}</div>
      </div>
      <div>
        <Button variant="secondary" loading={saving} onClick={() => recordAnyway.confirm(onRecord)}
          className={armed ? 'border-amber-700! bg-amber-700! text-white! hover:bg-amber-800!' : 'border-amber-600! text-amber-800!'}>
          {labels ? labels[armed ? 1 : 0] : recordAnyway.label}
        </Button>
      </div>
    </div>
  );
}

/** The Payments page's duplicate-check warning: Record Anyway, then Confirm Record Anyway. */
function DuplicateWarning({ outcome, checkNumber, amountCents, saving, onRecord }: {
  outcome: DuplicateOutcome; checkNumber: string; amountCents: number; saving: boolean; onRecord: () => void;
}) {
  const first = outcome.refusal?.matches[0];
  const more = (outcome.refusal?.matchCount ?? 0) - 1;
  return (
    <ConfirmSecond outcome={outcome} saving={saving} onRecord={onRecord}>
      {(armed) => (
        <>
          <strong>Check {checkNumber} was already recorded for this customer.</strong>
          <div>
            {first && <>Earlier receipt: {first.paymentDate ? `${formatEntryDate(first.paymentDate)}, ` : ''}<span className="tabular-nums">{fmt(first.totalCents)}</span>.{more > 0 ? ` And ${more} more.` : ''} </>}
            Nothing is saved yet.
          </div>
          <div>{armed ? `Confirm to save a second check ${checkNumber} for ${fmt(amountCents)}.` : 'Typing slip? Fix the number. A real second check? Record it anyway.'}</div>
        </>
      )}
    </ConfirmSecond>
  );
}

/** The same check number, move or release is already on this order (ORDER_DEPOSIT_DUPLICATE): the database's sentence, then the two taps. */
function RepeatWarning({ warning, verb, saving, onRecord }: { warning: Warned; verb: 'Record' | 'Move' | 'Release'; saving: boolean; onRecord: () => void }) {
  return (
    <ConfirmSecond outcome={warning.outcome} saving={saving} onRecord={onRecord} labels={[`${verb} anyway`, `Confirm ${verb.toLowerCase()} anyway`]}>
      {() => <><strong>{warning.text}</strong> Nothing is saved yet.</>}
    </ConfirmSecond>
  );
}

/** The warning for a check, a move or a release the database asks to confirm; null when the refusal is anything else (or has no token to confirm with). */
function repeatWarning(err: unknown): Omit<Warned, 'entry'> | null {
  const repeat = readRepeatRefusal(err);
  return repeat?.outcome.refusal ? repeat : null;
}

/**
 * What the save button is when it cannot send: off, and pointing at the reason. `problem`: the id of the field whose
 * message says why (more than may be moved or released, or the order no longer takes a payment).
 */
const offBecause = (save: { warning?: Warned; blocked: boolean }, problem?: string) => {
  if (save.warning || save.blocked) return { 'aria-disabled': true, 'aria-describedby': save.warning ? WHY_ID : STATE_ID };
  return problem ? { 'aria-disabled': true, 'aria-describedby': problem } : {};
};

/** Notes on a payment. On a phone, with a warning or a refusal on screen, it folds to one line until asked for. */
function NotesField({ value, onChange, crowded, hint }: { value: string; onChange: (v: string) => void; crowded: boolean; hint?: string }) {
  const isPhone = useIsPhone();
  const [opened, setOpened] = useState(false);
  if (isPhone && crowded && !value && !opened) {
    return <div><Button variant="ghost" aria-expanded={false} onClick={() => setOpened(true)}>+ Add a note (optional)</Button></div>;
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor="take-notes" className="text-sm font-medium text-secondary">Notes (optional)</label>
      <textarea id="take-notes" value={value} onChange={(e) => onChange(e.target.value)} rows={2} maxLength={2000}
        placeholder="For example: handed over at the counter" aria-describedby={hint ? 'take-notes-help' : undefined} className={textareaClass()} />
      {hint && <p id="take-notes-help" className="text-xs text-secondary">{hint}</p>}
    </div>
  );
}

/** Under Amount: what the amount is, or how much of it the order does not need. */
function TakeAmountHelp({ extraCents, neededCents }: { extraCents: number; neededCents: number }) {
  if (neededCents <= 0) return <>The whole check goes to customer prepay.</>;
  if (extraCents <= 0) return <>What is still to collect. Change it for a part payment.</>;
  return (
    <span role="status" className="flex gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-nav-dark">
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-amber-800" aria-hidden="true" />
      <span><strong className="tabular-nums">{fmt(extraCents)}</strong> goes to customer prepay. The order only needs <span className="tabular-nums">{fmt(neededCents)}</span>.</span>
    </span>
  );
}

/** What a failed Take payment says. A duplicate the database gave no token for cannot be recorded anyway from here. */
function takeRefusalText(err: unknown, checkNumber: string): string {
  const dup = readDuplicateOutcome(err);
  if (dup) return duplicateCheckMessage(dup, checkNumber);
  const keepCheck = hasRpcCode(err, RpcErrorCodes.ORDER_NOT_OPEN) ? ' To keep the check, record it under Payments for this customer.' : '';
  return orderPaymentRefusal(err, 'Then take the payment again.') + keepCheck;
}

/** What is typed, or (until it is typed) what the figures read now say. An amount a save was sent with stays. */
function useAmount(fallback: string) {
  const [typed, setTyped] = useState<string | null>(null);
  return [typed ?? fallback, setTyped] as const;
}

/**
 * The customer the window opened with: the one the clerk saw, and whose check is in hand. It stays while the window is
 * open, so an order given to another customer meanwhile is refused (ORDER_CHANGED), never paid with the first one's check.
 */
function useShownCustomer(id: string, name: string) {
  return useState({ id, name })[0];
}

/** A check number the database can compare (letters or digits, as _normalize_check_ref_20261213 keeps). */
function checkNumberProblem(check: string): string | undefined {
  if (!check) return 'Enter the check number.';
  return /[\p{L}\p{N}]/u.test(check) ? undefined : 'Enter the check number (letters or digits).';
}

/** The question a check is asked about: its number is already on this order (any amount), or already recorded for the customer at this amount. */
function TakeWarning({ warning, amountCents, onRecord, ...rest }: {
  warning?: Warned; checkNumber: string; amountCents: number | null; saving: boolean; onRecord: (token?: string) => void;
}) {
  if (!warning || amountCents === null) return null;
  const record = () => onRecord(warning.outcome.refusal?.token);
  return warning.text ? <RepeatWarning warning={warning} verb="Record" saving={rest.saving} onRecord={record} />
    : <DuplicateWarning outcome={warning.outcome} amountCents={amountCents} onRecord={record} {...rest} />;
}

export default function TakeOrderPaymentDialog({ order, customerName, summary, pay, slot, userId, idem, onClose, onSaved }: DialogProps) {
  // Until it is typed, the amount is what is still to collect as last read.
  const [amount, setAmount] = useAmount(summary.balance_cents > 0 ? centsToDollarInput(summary.balance_cents) : '');
  const [checkNumber, setCheckNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [tried, setTried] = useState(false);
  const shown = useShownCustomer(order.customer_id, customerName);

  const read = readPositiveAmount(amount);
  const check = checkNumber.trim();
  const checkError = checkNumberProblem(check);
  // Whole cents on both sides: what the order does not need goes to customer prepay.
  const extraCents = read.cents === null ? 0 : Math.max(0, read.cents - summary.balance_cents);
  // The warning belongs to the try it was given for: a changed amount, number or note is a different one.
  const { saving, refused, refuse, warning, blocked, ready, locked, run } = useSave(pay, slot, JSON.stringify([read.cents, check, notes.trim()]), onSaved);

  // `token` is Record Anyway: the same request and the same key again, with the database's duplicate token. The day is
  // today in Chicago when a button is pressed, Record Anyway too: the database takes no other. After midnight that is
  // a new request, whose old token the database does not accept: it asks once more. (A try with no answer is frozen in the slot.)
  const save = (token?: string) => {
    setTried(true);
    const cents = read.cents;
    if (cents === null || checkError || closed || !ready) return;
    const day = todayInBusinessTz();
    setAmount(amount);
    const scope = JSON.stringify([order.id, cents, check, day, notes.trim()]);
    void run({
      what: `payment of ${fmt(cents)} (check ${check})`, noun: 'payment',
      token,
      forget: () => idem.resetKeyFor(scope),
      send: async (duplicateToken) => {
        const result = await takeOrderPayment({
          orderId: order.id, amountCents: cents, checkNumber: check, paymentDate: day, notes: notes.trim(),
          performedBy: userId, idempotencyKey: idem.getKeyFor(scope), duplicateToken, shownCustomerId: shown.id,
        });
        idem.resetKeyFor(scope);
        return { toast: takePaymentToast(order.order_number, result), summary: result.order_summary };
      },
      // A duplicate refusal saved nothing; its key stays for Record Anyway.
      // Two of them: the check number at this amount anywhere for the customer, and at any amount on this order.
      warn: (err) => { const dup = readDuplicateOutcome(err); return dup?.refusal ? { outcome: dup } : repeatWarning(err); },
      fail: (err) => {
        if (!readDuplicateOutcome(err) && !readRepeatRefusal(err)) reportFailure(err, 'take_order_payment');
        return takeRefusalText(err, check);
      },
    });
  };

  const closed = closedRefusal(summary);
  const takeLabel = read.cents === null || closed ? 'Take payment' : `Take ${fmt(read.cents)}${extraCents > 0 ? ` (${fmt(extraCents)} to prepay)` : ''}`;
  const subtitle = `${order.order_number} · ${shown.name}`;
  if (slot.pending) {
    return <PendingSaveView slot={{ ...slot, pending: slot.pending }} pay={pay} title="Take payment" subtitle={subtitle} onClose={onClose} onSaved={onSaved} onRefused={refuse} />;
  }

  return (
    <Modal open onClose={onClose} closeDisabled={saving} title="Take payment" subtitle={subtitle}
      footer={
        <Footer saving={saving} savingText="Saving the payment…" onClose={onClose}>
          <Button onClick={() => save()} loading={saving} aria-busy={saving} {...offBecause({ warning, blocked }, closed ? REFUSED_ID : undefined)} className={OFF}>
            {saving ? 'Saving…' : takeLabel}
          </Button>
        </Footer>
      }
    >
      {/* Above the fieldset: Retry works on a closed order too. */}
      <div className={`${FORM} mb-3.5`}>
        <Refusal text={refused ?? closed} />
        <OrderFigures summary={summary} pay={pay} />
      </div>
      <fieldset disabled={locked || !!closed} className={FORM}>
        <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
          <AmountField id="take-amount" value={amount} onChange={setAmount} error={tried ? read.error : undefined} helper={closed ? undefined : <TakeAmountHelp extraCents={extraCents} neededCents={summary.balance_cents} />} />
          <Field id="take-check" label="Check number" required error={tried ? checkError : undefined} helper={`Check · today, ${formatEntryDate(todayInBusinessTz())}`}>
            <input id="take-check" autoComplete="off" value={checkNumber} onChange={(e) => setCheckNumber(e.target.value)} placeholder="On the check"
              aria-required="true" aria-invalid={tried && !!checkError} aria-describedby="take-check-help" className={inputClass(tried ? checkError : undefined)} data-autofocus />
          </Field>
        </div>
        <TakeWarning warning={warning} checkNumber={check} amountCents={read.cents} saving={saving} onRecord={save} />
        <NotesField value={notes} onChange={setNotes} crowded={!!warning || !!refused}
          hint={summary.balance_cents <= 0 ? 'This note is kept only when part of the check is held for the order.' : undefined} />
        <Note>The money is held for this order until someone releases it. Cash, ACH or a back-dated check: record it under Payments, then use customer prepay here.</Note>
      </fieldset>
    </Modal>
  );
}

/**
 * Closed or cancelled while a Take or Use prepay window was open (a re-read): said as a refusal, the fields greyed and
 * the main button off. null while the order takes a payment.
 */
function closedRefusal(summary: OrderDepositSummary): string | null {
  const closed = closedLine(summary);
  return closed && `${closed} Nothing was saved.`;
}

function prepayProblem(cents: number | null, summary: OrderDepositSummary): string | undefined {
  if (cents === null) return undefined;
  if (cents > summary.free_prepay_cents) {
    return `Only ${fmt(summary.free_prepay_cents)} of customer prepay is available. Enter ${fmt(summary.free_prepay_cents)} or less.`;
  }
  return cents > summary.balance_cents ? `This order only needs ${fmt(summary.balance_cents)}. Enter ${fmt(summary.balance_cents)} or less.` : undefined;
}

export function UseCustomerPrepayDialog({ order, customerName, summary, pay, slot, userId, idem, onClose, onSaved }: DialogProps) {
  // Until it is typed, the smaller of the free prepay and what is still to collect, as last read.
  const [amount, setAmount] = useAmount(centsToDollarInput(Math.max(0, Math.min(summary.free_prepay_cents, summary.balance_cents))));
  const [tried, setTried] = useState(false);
  const shown = useShownCustomer(order.customer_id, customerName);

  const read = readPositiveAmount(amount);
  // The request, and so its retry key and any warning given for it.
  const scope = JSON.stringify([order.id, read.cents]);
  const { saving, refused, refuse, warning, blocked, ready, locked, run } = useSave(pay, slot, scope, onSaved);
  // Checked against the figures as read now, a typed amount too. (A try with no answer is not on this form: it is in the slot.)
  const closed = closedRefusal(summary);
  const problem = prepayProblem(read.cents, summary);
  // Over the free prepay or over what the order needs shows at once; a blank or $0.00 only after Move is pressed.
  const error = problem ?? (tried ? read.error : undefined);

  // `token` is the confirm step: the same request and the same key again, with the database's token.
  const move = (token?: string) => {
    setTried(true);
    const cents = read.cents;
    if (cents === null || problem || closed || !ready) return;
    setAmount(amount);
    void run({
      what: `move of ${fmt(cents)}`, noun: 'move',
      token,
      forget: () => idem.resetKeyFor(scope),
      send: async (duplicateToken) => {
        const result = await movePrepayToOrder({
          orderId: order.id, amountCents: cents, performedBy: userId, idempotencyKey: idem.getKeyFor(scope), duplicateToken, shownCustomerId: shown.id,
        });
        idem.resetKeyFor(scope);
        return { toast: `Moved ${fmt(result.moved_cents)} of customer prepay to ${order.order_number}`, summary: result.order_summary };
      },
      warn: repeatWarning,
      fail: (err) => {
        if (!readRepeatRefusal(err)) reportFailure(err, 'move_prepay_to_order');
        return orderPaymentRefusal(err, 'Then move the prepay again.');
      },
    });
  };

  const leftCents = read.cents === null ? null : summary.free_prepay_cents - read.cents;
  const helper = leftCents === null || leftCents < 0 ? 'Prepay the customer already has.'
    : `${leftCents === 0 ? 'All the available prepay. ' : ''}After this, ${fmt(leftCents)} stays available.`;
  const subtitle = `${order.order_number} · ${shown.name}`;
  if (slot.pending) {
    return <PendingSaveView slot={{ ...slot, pending: slot.pending }} pay={pay} title="Use customer prepay" subtitle={subtitle} onClose={onClose} onSaved={onSaved} onRefused={refuse} />;
  }

  return (
    <Modal open onClose={onClose} closeDisabled={saving} title="Use customer prepay" subtitle={subtitle}
      footer={
        <Footer saving={saving} savingText="Moving the prepay…" onClose={onClose}>
          <Button onClick={() => move()} loading={saving} aria-busy={saving} {...offBecause({ warning, blocked }, closed ? REFUSED_ID : problem && 'prepay-amount-help')} className={OFF}>
            {saving ? 'Saving…' : read.cents === null || problem || closed ? 'Move to this order' : `Move ${fmt(read.cents)} to this order`}
          </Button>
        </Footer>
      }
    >
      {/* Above the fieldset: Retry works on a closed order too. */}
      <div className={`${FORM} mb-3.5`}>
        <Refusal text={refused ?? closed} />
        <OrderFigures summary={summary} pay={pay} />
      </div>
      <fieldset disabled={locked || !!closed} className={FORM}>
        <p className="flex items-center justify-between gap-3 rounded-xl border border-cream-dark px-3.5 py-3 text-sm">
          <span className="text-secondary">Customer prepay available</span>
          <strong className="tabular-nums text-nav-dark">{fmt(summary.free_prepay_cents)}</strong>
        </p>
        <AmountField id="prepay-amount" value={amount} onChange={setAmount} error={error} helper={helper} focusFirst />
        {warning && <RepeatWarning warning={warning} verb="Move" saving={saving} onRecord={() => move(warning.outcome.refusal?.token)} />}
        <Note>No new money comes in. This sets aside prepay the customer already has for this order. It stays held until someone releases it.</Note>
      </fieldset>
    </Modal>
  );
}

function releaseProblem(cents: number | null, target: DepositRelease): string | undefined {
  return cents !== null && cents > target.stillHeldCents
    ? `Only ${fmt(target.stillHeldCents)} is still held on this ${target.isCheck ? 'check' : 'prepay'}. Enter ${fmt(target.stillHeldCents)} or less.`
    : undefined;
}

/**
 * Admin and Office only (the panel offers it to no one else, and release_order_deposit refuses anyone else): take a
 * hold off a check or prepay, back to the customer's prepay. It is how held money reaches an invoice (release, then
 * apply prepay on the Prepay screen), and how a hold taken on the wrong order or for the wrong amount is undone.
 */
export function ReleaseOrderDepositDialog({ order, customerName, target, pay, slot, userId, idem, onClose, onSaved }: BaseDialogProps & { target: DepositRelease }) {
  // Until it is typed, all that is still held on the line as last read.
  const [amount, setAmount] = useAmount(centsToDollarInput(target.stillHeldCents));
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);

  const read = readPositiveAmount(amount);
  const note = reason.trim();
  // The request, and so its retry key and any warning given for it.
  const scope = JSON.stringify([order.id, target.creditId, read.cents, note]);
  const { saving, refused, refuse, warning, blocked, ready, locked, run } = useSave(pay, slot, scope, onSaved);
  const problem = releaseProblem(read.cents, target);
  // More than is held shows at once; a blank or $0.00 amount and a missing reason only after Release is pressed.
  const amountError = problem ?? (tried || amount.trim() ? read.error : undefined);
  const reasonError = tried && !note ? 'Say why, in a few words.' : undefined;
  const noun = target.isCheck ? 'check' : 'prepay';

  // `token` is the confirm step: the same request and the same key again, with the database's token.
  const release = (token?: string) => {
    setTried(true);
    const cents = read.cents;
    if (cents === null || problem || !note || !ready) return;
    setAmount(amount);
    void run({
      what: `release of ${fmt(cents)}`, noun: 'release',
      token,
      forget: () => idem.resetKeyFor(scope),
      send: async (duplicateToken) => {
        const result = await releaseOrderDeposit({
          orderId: order.id, creditId: target.creditId, amountCents: cents, note, performedBy: userId, idempotencyKey: idem.getKeyFor(scope), duplicateToken,
        });
        idem.resetKeyFor(scope);
        return { toast: `Released ${fmt(result.released_cents)} to customer prepay`, summary: result.order_summary, released: result.released_cents };
      },
      warn: repeatWarning,
      fail: (err) => {
        if (!readRepeatRefusal(err)) reportFailure(err, 'release_order_deposit');
        return orderPaymentRefusal(err, 'Then release it again.');
      },
    });
  };

  const figures: Array<[string, string]> = [
    ['From', `${target.from} · ${formatEntryDate(target.date)}`],
    // What the check or the credit was for when it was held; left out when the hold line does not carry it.
    ...(target.creditAmountCents === null ? [] : [[target.isCheck ? 'Check amount' : 'Prepay amount', fmt(target.creditAmountCents)] as [string, string]]),
    ['Still held on it', fmt(target.stillHeldCents)],
  ];
  const subtitle = `${order.order_number} · ${customerName}`;
  if (slot.pending) {
    return <PendingSaveView slot={{ ...slot, pending: slot.pending }} pay={pay} title="Release to customer prepay" subtitle={subtitle} onClose={onClose} onSaved={onSaved} onRefused={refuse} />;
  }

  return (
    <Modal open onClose={onClose} closeDisabled={saving} title="Release to customer prepay" subtitle={subtitle}
      footer={
        <Footer saving={saving} savingText="Releasing…" onClose={onClose}>
          <Button onClick={() => release()} loading={saving} aria-busy={saving} {...offBecause({ warning, blocked }, problem && 'release-amount-help')} className={OFF}>
            {saving ? 'Saving…' : read.cents === null || problem ? 'Release' : `Release ${fmt(read.cents)}`}
          </Button>
        </Footer>
      }
    >
      <fieldset disabled={locked} className={FORM}>
        <Refusal text={refused} />
        <dl className="flex flex-col gap-1.5 rounded-xl border border-cream-dark bg-cream px-3.5 py-3 text-sm">
          {figures.map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-3">
              <dt className="text-secondary">{label}</dt>
              <dd className="font-semibold tabular-nums text-nav-dark">{value}</dd>
            </div>
          ))}
        </dl>
        <FiguresState pay={pay} />
        <AmountField id="release-amount" label="Amount to release" value={amount} onChange={setAmount} error={amountError}
          helper={`All that is still held on this ${noun}. Lower it to release only part.`} />
        <Field id="release-reason" label="Reason" required error={reasonError}>
          <textarea id="release-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={2000}
            placeholder="For example: to pay INV-3051" aria-required="true" aria-invalid={!!reasonError}
            aria-describedby="release-reason-help" className={textareaClass(reasonError)} data-autofocus />
        </Field>
        {warning && <RepeatWarning warning={warning} verb="Release" saving={saving} onRecord={() => release(warning.outcome.refusal?.token)} />}
        <Note>The money stays with the customer as prepay. It is no longer held for this order. To pay an invoice with it, apply it on the Prepay screen.</Note>
      </fieldset>
    </Modal>
  );
}
