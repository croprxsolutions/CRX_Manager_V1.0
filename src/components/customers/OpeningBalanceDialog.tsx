/**
 * OpeningBalanceDialog — M14 (design approved 3 Dec, canvas page m14 B1–B5): the admin dialog "Opening balance".
 * Owes us posts an "Opening balance" invoice; Is in credit adds a prepay credit. Two warnings never block (an earlier
 * opening balance; a CRX invoice dated earlier). The database (record_opening_balance) decides and refuses; a refusal
 * shows at the top with "Nothing was saved".
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CircleX, FilePlus2, Wallet } from 'lucide-react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import DatePicker from '../ui/DatePicker';
import { useToast } from '../ui/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { supabase, assertRpcResult } from '../../lib/db';
import { CriticalActionHandledError, runCriticalAction } from '../../lib/criticalAction';
import { sanitizeError } from '../../lib/errorSanitizer';
import { parseDollarsToCents } from '../../lib/parseCents';
import { formatCents as fmt } from '../../lib/money';
import { parseLocalDate, todayInBusinessTz } from '../../lib/dateUtils';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { loadClosedPeriods, openWindowText, type ClosedPeriod } from '../../lib/m9Reversals';
import {
  dueHelp, earlierInvoiceWarning, identicalEntries, loadFirstInvoiceDay, openingErrors, openingRetryKey, previewText, type OpeningBalance, type OpeningErrors, type OpeningKind,
} from '../../lib/openingBalances';
import { Choice, Field } from '../prepay/RefundOrReturnParts';
import { inputClass, textareaClass } from '../prepay/formClasses';

interface Props {
  open: boolean;
  onClose: () => void;
  /** After it was recorded: reload the financials. */
  onRecorded: () => void;
  customerId: string;
  farmName: string;
  /** The customer's opening balances already recorded (the "Already has" warning). */
  existing: OpeningBalance[];
  /** The list above has been read: saving waits for it, so the duplicate checks see every earlier entry. */
  existingReady: boolean;
}

const shortDay = (ymd: string) => parseLocalDate(ymd).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const monthName = (ymd: string) => parseLocalDate(ymd).toLocaleDateString('en-US', { month: 'long' });
/** The server's plain refusals (no Sentry report): role, closed month, bad input, unknown customer. */
const CLOSED_MONTH = /falls in closed accounting period/;
const EXPECTED_REFUSAL = /^(INSUFFICIENT_ROLE|INVALID_AMOUNT|AS_OF_IN_FUTURE|BAD_VALUE|CUSTOMER_NOT_FOUND|CUSTOMER_REQUIRED)\b|falls in closed accounting period/;
/** "Nothing was saved. …": the banner at the top of the dialog (design B5). */
function refusalText(error: { message?: string }, asOf: string, expected: boolean): string {
  if (!expected) return `This may or may not have saved (${sanitizeError(error)}). Press the button again to finish it with these same details, or Cancel and check the customer's opening balances first.`;
  return CLOSED_MONTH.test(error.message ?? '')
    ? `Nothing was saved. ${monthName(asOf)} was closed on Month-End while this was open. Reopen ${monthName(asOf)} there, or record it in the next open month.`
    : `Nothing was saved. ${sanitizeError(error)}`;
}
/** "2 fields need a fix: Amount owed, As of." */
function fixLine(errors: OpeningErrors, kind: OpeningKind): string {
  const keys = Object.keys(errors);
  const names = keys.map((k) => (k === 'amount' ? (kind === 'owed' ? 'Amount owed' : 'Credit amount') : k === 'due' ? 'Due date' : 'As of'));
  return `${keys.length} field${keys.length === 1 ? ' needs' : 's need'} a fix: ${names.join(', ')}.`;
}

export default function OpeningBalanceDialog({ open, onClose, onRecorded, customerId, farmName, existing, existingReady }: Props) {
  const { profile } = useAuth();
  const { toast } = useToast();
  const today = todayInBusinessTz();
  const [kind, setKind] = useState<OpeningKind>('owed');
  const [amount, setAmount] = useState('');
  const [asOf, setAsOf] = useState<string | null>(today);
  const [due, setDue] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [closed, setClosed] = useState<ClosedPeriod[]>([]);
  const [firstInvoiceDay, setFirstInvoiceDay] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setFirstInvoiceDay(null);
    // Both are previews only: a failed read leaves the hint out and never blocks a save.
    loadClosedPeriods().then((c) => { if (live) setClosed(c); }).catch((err) => Sentry.captureException(toSentryError(err), { extra: { context: 'm14_closed_periods' } }));
    loadFirstInvoiceDay(customerId).then((d) => { if (live) setFirstInvoiceDay(d); }).catch((err) => Sentry.captureException(toSentryError(err), { extra: { context: 'm14_first_invoice' } }));
    return () => { live = false; };
  }, [open, customerId]);

  const amountCents = parseDollarsToCents(amount);
  const errors = openingErrors({ amountCents: amount.trim() ? amountCents : 0, asOf, today, closed, due: kind === 'owed' ? due : null });
  const errorCount = Object.keys(errors).length;
  const err = (k: keyof typeof errors) => (tried ? errors[k] : undefined);
  const earlier = kind === 'owed' ? earlierInvoiceWarning(firstInvoiceDay, asOf, closed, today) : null;
  const latest = existing.find((o) => o.active);
  const dueSent = kind === 'owed' && due && due !== asOf ? due : null;
  // A send whose outcome is unknown may have saved: the form stays as sent (only Record again, or Cancel) until it closes.
  const [uncertain, setUncertain] = useState(false);
  // Same kind, amount and date as one already recorded: saved only once the admin ticks "record a second one". The tick
  // belongs to the entry it was given for; changing the kind, amount or date takes it back.
  const identical = identicalEntries(existing, kind, amountCents, asOf);
  const entryId = JSON.stringify([kind, amountCents, asOf, identical.length]);
  const [secondOkFor, setSecondOkFor] = useState<string | null>(null);
  const secondOk = secondOkFor === entryId;
  const setSecondOk = (v: boolean) => setSecondOkFor(v ? entryId : null);

  const reset = () => { setKind('owed'); setAmount(''); setAsOf(today); setDue(null); setNote(''); setTried(false); setRefused(null); setUncertain(false); setSecondOkFor(null); };
  // Closing after an unknown outcome reloads the financials, so a save that did land shows before anyone enters it again.
  const close = () => { if (saving) return; if (uncertain) onRecorded(); reset(); onClose(); };

  const record = async () => {
    setTried(true);
    if (!existingReady || errorCount || amountCents === null || !asOf || (identical.length > 0 && !secondOk)) return;
    setRefused(null);
    const sentKey = openingRetryKey({ actorId: profile?.id || '', customerId, kind, amountCents, asOf, due: dueSent, note: note.trim(), copy: secondOk ? identical.length : 0,
      voided: identicalEntries(existing, kind, amountCents, asOf, false).length });
    const result = await runCriticalAction({
      action: async () => {
        const { data, error } = await supabase.rpc('record_opening_balance', {
          p_customer_id: customerId, p_kind: kind, p_amount_cents: amountCents, p_as_of: asOf,
          p_due_date: dueSent ?? undefined, p_note: note.trim() || undefined, p_idempotency_key: sentKey,
        });
        if (error) {
          const expected = EXPECTED_REFUSAL.test(error.message ?? '');
          setRefused(refusalText(error, asOf, expected));
          // A plain refusal saved nothing; anything else may have saved.
          if (expected) setUncertain(false);
          else {
            setUncertain(true);
            Sentry.captureException(toSentryError(error), { tags: { source: 'critical_action', action: 'record_opening_balance' } });
          }
          throw new CriticalActionHandledError('refused');
        }
        return assertRpcResult<{ invoice_id: string | null; invoice_number: string | null }>(data, 'record_opening_balance');
      },
      toast,
      setLoading: setSaving,
      sentryTag: 'record_opening_balance',
    });
    if (!result) return;
    toast('success', `Opening balance recorded${result.invoice_number ? ` · ${result.invoice_number}` : ''}`);
    onRecorded();
    reset();
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      closeDisabled={saving}
      title="Opening balance"
      subtitle={`${farmName} · from Chem Man`}
      maxWidth="max-w-2xl"
      footer={
        <div className="flex w-full flex-col-reverse gap-2.5 md:flex-row md:items-center md:justify-end">
          {tried && errorCount > 0 && (
            <span role="alert" className="text-center text-[13px] text-red-600 max-md:order-last md:mr-auto md:text-left">{fixLine(errors, kind)}</span>
          )}
          <Button variant="ghost" onClick={close} disabled={saving} className="max-md:order-first max-md:min-h-11">Cancel</Button>
          <Button onClick={record} loading={saving} disabled={!existingReady} className="max-md:min-h-11">
            {saving ? 'Recording…' : latest ? 'Add another opening balance' : 'Record opening balance'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3.5">
        {refused && (
          <p role="alert" className="flex gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-[13px] text-red-700">
            <CircleX className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>{refused}</span>
          </p>
        )}
        {latest && (
          <p className="flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span><b>Already has an opening balance of {fmt(latest.cents)} from {shortDay(latest.day)}</b>
              {latest.invoiceId && <> on <Link to={`/invoices/${latest.invoiceId}`} className="font-semibold text-inherit underline">{latest.invoiceNumber}</Link></>}.
              {' '}Add another only for a missing amount. A wrong one is fixed on its invoice.</span>
          </p>
        )}
        {identical.length > 0 && (
          <label className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-800">
            <input type="checkbox" checked={secondOk} onChange={(e) => setSecondOk(e.target.checked)} disabled={saving || uncertain} className="mt-0.5 h-4 w-4 shrink-0 accent-crx-green" />
            <span><b>The same opening balance is already recorded</b> ({fmt(identical[0].cents)} {kind === 'owed' ? 'owed' : 'in credit'}, as of {shortDay(identical[0].day)}). Tick to record a second, separate one.</span>
          </label>
        )}
        <fieldset disabled={saving || uncertain} className="m-0 flex min-w-0 flex-col gap-3.5 border-0 p-0">
        <OpeningFields kind={kind} setKind={setKind} amount={amount} setAmount={setAmount} asOf={asOf} setAsOf={setAsOf}
          due={due} setDue={setDue} dueSent={dueSent} note={note} setNote={setNote} err={err} closed={closed} today={today}
          earlier={earlier} preview={previewText(kind, farmName, amountCents)} />
        </fieldset>
      </div>
    </Modal>
  );
}

function OpeningFields({ kind, setKind, amount, setAmount, asOf, setAsOf, due, setDue, dueSent, note, setNote, err, closed, today, earlier, preview }: {
  kind: OpeningKind; setKind: (k: OpeningKind) => void; amount: string; setAmount: (v: string) => void;
  asOf: string | null; setAsOf: (v: string | null) => void; due: string | null; setDue: (v: string | null) => void; dueSent: string | null;
  note: string; setNote: (v: string) => void; err: (k: keyof OpeningErrors) => string | undefined; closed: ClosedPeriod[]; today: string;
  earlier: ReturnType<typeof earlierInvoiceWarning>; preview: string;
}) {
  return (
    <>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-secondary">On switch day, this customer…</legend>
        <div className="grid gap-3 min-[360px]:grid-cols-2">
          <Choice checked={kind === 'owed'} onPick={() => setKind('owed')} icon={<FilePlus2 className="h-4 w-4" />} title="Owes us" text="Posts an invoice they owe" />
          <Choice checked={kind === 'credit'} onPick={() => setKind('credit')} icon={<Wallet className="h-4 w-4" />} title="Is in credit" text="Adds prepay they can use" />
        </div>
      </fieldset>
      <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        <Field id="m14-amount" label={kind === 'owed' ? 'Amount owed' : 'Credit amount'} required error={err('amount')}>
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-500" aria-hidden="true">$</span>
            <input id="m14-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={!!err('amount')}
              aria-describedby="m14-amount-help" className={`${inputClass(err('amount'))} pl-7 tabular-nums`} data-autofocus />
          </div>
        </Field>
        <div className="flex min-w-0 flex-col gap-1.5">
          <DatePicker label="As of *" value={asOf} onChange={setAsOf} error={err('asOf')}
            helper={`Open month only: ${openWindowText(closed, today)}`} />
        </div>
        {kind === 'owed' && (
          <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
            <DatePicker label="Due date (optional)" value={due ?? asOf} onChange={setDue} error={err('due')} helper={dueHelp(dueSent, asOf, today)} />
          </div>
        )}
      </div>
      {earlier && (
        <p className="flex flex-wrap items-center gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-800">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{earlier.text}</span>
          {earlier.useDay && (
            <Button variant="secondary" size="sm" showChevron={false} onClick={() => setAsOf(earlier.useDay)}>Use {shortDay(earlier.useDay)}</Button>
          )}
        </p>
      )}
      <Field id="m14-note" label="Note (optional)" helper="Where the figure came from">
        <textarea id="m14-note" value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} className={textareaClass()} />
      </Field>
      <p aria-live="polite" className="rounded-xl border border-gray-200 bg-cream px-3.5 py-3 text-[13px] text-nav-dark">
        {preview}
      </p>
    </>
  );
}
