import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, Plus, Trash2, Save, Send, SlidersHorizontal, Calculator, Info, Ban,
} from 'lucide-react';
import Card, { CardHeader } from '../components/ui/Card';
import Button from '../components/ui/Button';
import ConfirmModal from '../components/ui/ConfirmModal';
import { LoadFailedState } from '../components/ui/EmptyState';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { supabase, supabaseUntyped, assertRpcResult, sanitizeError, hasRpcCode, rpcCodeDetail, RpcErrorCodes } from '../lib/db';
import { belowCostRefusal } from '../lib/belowCostApproval';
import { changedPricesMessage, linePrices, type LinePrices } from '../lib/fieldInvoicePrices';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { checkSplitGroupBeforePost } from '../lib/splitGroupPostChecks';
import { Sentry } from '../lib/sentry';
import { INVOICES_POSTABLE } from '../lib/costFields';
import { formatCents } from '../lib/money';
import { pctsToMicro } from '../lib/splitVectorMath';
import { MONEY_PRECISION_MESSAGE, parseDollarsToCents } from '../lib/parseCents';
import { invoiceDateTooFarProblem, latestInvoiceDate, todayInBusinessTz } from '../lib/dateUtils';
import { SPLIT_BILLING_SETTING_KEY, parseSplitBillingEnabled } from '../lib/splitBillingSetting';
import ProductSearchPicker from '../components/products/ProductSearchPicker';
import { ProductOptionDetails } from '../components/products/ProductOptionPresentation';
import FieldSearchPicker, { type FieldSearchResult } from '../components/fields/FieldSearchPicker';
import SplitSourceJobPicker from '../components/field-invoices/SplitSourceJobPicker';
import type { JobSearchResult } from '../components/jobs/JobSearchPicker';
import { jobSearchLabel } from '../lib/recordLabels';
import UnitSelect from '../components/blendtickets/UnitSelect';
import { acresText, oursOnJob, readSprayedOnJob, recordedAtZero, sprayedAmount, sprayedDifferences, theirsOnJob, typedNumber, type SprayedOnJob } from '../components/field-invoices/sprayedForSplit';
import CancelSplitDraft from '../components/field-invoices/CancelSplitDraft';
import { SplitSaveStop, useSplitSave, type SaveProgress } from '../components/field-invoices/useSplitSave';
import { useHeadingFocusAfterReload } from '../components/field-invoices/useHeadingFocusAfterReload';
import { watchSignOut } from '../components/field-invoices/watchSignOut';
import { closedSplitMessage, memberNames } from '../components/field-invoices/splitMembersRead';
import { splitDraftState, type SplitMember } from '../components/field-invoices/splitDraftMembers';
import { blockedUnitSaveMessage, rateUnitOptionsForProduct, type UnitLoadState } from '../lib/units';
import type { ProductForm, ProductSearchResult, UnitConversion } from '../types';
import { requireGroupVersions } from '../lib/invoicePostVersion';
import { groupVersionsFromRows } from '../lib/invoiceBatchPosting';
import { toSentryError } from '../lib/sentryError';

/**
 * Per-line split-billing EDITOR (flag-gated, OFF by default).
 *
 * MONEY-SAFETY: the browser NEVER computes the authoritative per-customer cents.
 * The penny-exact split is produced by the SQL engine (save_field_app_split_invoice);
 * pre-save we only ever show the SOURCE line total (qty*price or flat) clearly labelled
 * as an estimate. After a save we RELOAD and display the server-written amounts.
 *
 * Behaviour-neutral when the flag is OFF: this page renders a "not enabled" notice and
 * the nav link is hidden (Sidebar reads the same flag), so a hand-typed URL is safe.
 */

// UI line kinds this editor can create (fuel_surcharge exists server-side but is not
// creatable here per the build spec).
type LineKindUI = 'chemical' | 'service' | 'flat_fee';

interface Member {
  customer_id: string;
  micro_pct: number; // default vector, integer micro-percent (100000000 = 100%)
}

interface ShareDraft {
  customer_id: string;
  pct: string; // editable percent string
  override: boolean;
  overridePriceDollars: string;
  overrideReason: string; // #L: optional "why" for a per-share price override
}

interface LineDraft {
  uid: string;
  line_kind: LineKindUI;
  product_id: string;
  /** The picked product (name, details, form); the picker searches, so no product list is kept. */
  product: ProductOption | null;
  application_service_id: string;
  description: string;
  quantity: string; // chemical: total applied quantity
  serviceAcres: string; // service: total applied acres (optional; server defaults to sum of fields)
  removedNote?: string; // a field was removed after this line's amount was typed: said until the amount is typed again
  unitPriceDollars: string; // chemical: dollars/unit (only sent when overridePrice)
  overridePrice: boolean; // chemical: when false, the server resolves the price (quote → tier)
  flatDollars: string; // flat_fee: dollars (stored as cents)
  rateUnit: string;
  customized: boolean; // when true, send an explicit COMPLETE shares vector
  splitReason: string; // #L: optional "why" for a customized split
  shares: ShareDraft[];
  splitChanged?: boolean; // the split changed under a customized line: said until a percent is typed or the line is reset
}

interface FieldPick {
  field_id: string;
  field_name: string;
  /** Tells two fields of the same name apart. */
  farm_name: string;
  applied_acres: string;
}

const fieldLabel = (f: FieldPick) => (f.farm_name ? `${f.field_name} (${f.farm_name})` : f.field_name);

// The product search's columns plus product_form for the rate-unit picker.

interface ProductOption extends ProductSearchResult {
  /** liquid | dry — decides which unit_conversions rows the rate-unit picker offers. */
  product_form: string | null;
}

interface ServiceOption {
  id: string;
  name: string;
}

// The saved source job's label columns (jobs is a cost table: a fixed, cost-free list).
const SOURCE_JOB_LABEL_SELECT = 'id, job_number, job_date, status, customer:customers(farm_name)';

interface ResultInvoice {
  id: string;
  invoice_number: string | null;
  customer_id: string;
  total_amount_cents: number;
  send_disposition: 'normal' | 'suppressed_zero_total';
  status: string;
}

interface ResultShare {
  invoice_id: string;
  customer_id: string;
  description: string;
  unit_price_cents: number;
  amount_cents: number;
  /** A price somebody typed: for every farm on the line, or for this one. Undefined when it is the farm's own. */
  typed?: 'every' | 'this';
}

/** What a saved split charges, by farm and product: every price, and those a later save reports when they changed. */
interface SavedPrices { invoices: string; farms: number; all: LinePrices; told: LinePrices }

let uidCounter = 0;
function nextUid(): string {
  // Client-only React list key for a line row (not a security token / idempotency key).
  // Use crypto.randomUUID() — the codebase convention — so CodeQL's js/insecure-randomness
  // rule doesn't flag Math.random() in this money-adjacent file.
  uidCounter += 1;
  return `line_${uidCounter}_${crypto.randomUUID()}`;
}

function defaultSharesFromMembers(members: Member[]): ShareDraft[] {
  return members.map((m) => ({
    customer_id: m.customer_id,
    pct: (m.micro_pct / 1_000_000).toString(),
    override: false,
    overridePriceDollars: '',
    overrideReason: '',
  }));
}

const sameSplit = (a: Member[], b: Member[]) =>
  a.length === b.length && a.every((m) => b.some((n) => n.customer_id === m.customer_id && n.micro_pct === m.micro_pct));

/** Puts a line on a split other than the one it was made for: every percent goes to the new default, typed ones too, and typed prices
 *  stay. A line customized in any way says so. */
function lineForSplit(l: LineDraft, members: Member[]): LineDraft {
  const shares = defaultSharesFromMembers(members).map((d) => {
    const before = l.shares.find((s) => s.customer_id === d.customer_id);
    return before ? { ...before, pct: d.pct } : d;
  });
  return { ...l, shares, customized: shares.some((s) => s.override), splitReason: '', splitChanged: l.splitChanged || l.customized };
}

function dollarsToCents(raw: string): number | null {
  // "Not entered" stays null (drives the "no unit price" validation); otherwise parse
  // via the canonical string-based parser — NOT parseFloat — so scientific notation
  // ("1e5" -> $100k), multi-dot, and negatives can't leak a wrong authoritative money
  // value into the save RPC. parseDollarsToCents is positive-only and returns cents.
  if (raw == null || raw.trim() === '') return null;
  const cents = parseDollarsToCents(raw);
  // More than two decimals, or text that is no amount, is refused by the parser (null). Surface it the same
  // way as "not entered": validateForSave() then names the line and blocks the
  // save, instead of a truncated price reaching the RPC.
  if (cents === null) return null;
  // parseDollarsToCents is positive-only (it strips the sign). Preserve a leading minus so
  // downstream validation (`<= 0` / `< 0`) REJECTS a credit/negative instead of silently
  // flipping e.g. "-50.00" into a +$50 CHARGE (Codex r2 #C). Flat-fee credits aren't a
  // supported split-editor flow yet.
  return /^\s*-/.test(raw) ? -cents : cents;
}

/** True when the operator TYPED an amount the parser refuses for more than two decimals.
 *  dollarsToCents() returns null for both "not entered" and "refused"; validateForSave()
 *  checks this first so the operator is told the real cause (CodeRabbit on PR #588). */
function hasExcessPrecision(raw: string): boolean {
  return raw != null && /\.\d{3,}\s*$/.test(raw) && parseDollarsToCents(raw) === null;
}

/** What a refused save says it leaves off the job (SPLIT_LEFT_OFF): in words, and the keys that say yes to it. Null for any other error. */
function leftOffOf(err: unknown): { said: string; keys: string[] } | null {
  const said = rpcCodeDetail(err, RpcErrorCodes.SPLIT_LEFT_OFF);
  if (!said) return null;
  try {
    const keys: unknown = JSON.parse(String((err as { details?: unknown }).details));
    return Array.isArray(keys) && keys.length > 0 && keys.every((k) => typeof k === 'string') ? { said: said.replace(/[\p{Cc}\p{Cf}]+/gu, ' '), keys } : null;
  } catch {
    return null;
  }
}

/** What may still be left off: the answer holds for its own job, and until it is back on a line. A key is a product and its amount, or 'service' and its id. */
function stillLeftOff(ok: { jobId: string; keys: string[] }, jobId: string, lines: LineDraft[]): string[] {
  if (ok.jobId !== jobId) return [];
  return ok.keys.filter((key) => !lines.some((l) => (l.line_kind === 'service' ? key === `service:${l.application_service_id}`
    : l.line_kind === 'chemical' && key.startsWith(`${l.product_id}:`))));
}

/** A missing-function / schema-cache error means the split-billing migrations are not
 *  applied yet — surface a plain, non-alarming message instead of a raw Postgres error. */
// eslint-disable-next-line react-refresh/only-export-components -- exported for its unit test
export function splitBackendError(err: unknown): string {
  let msg = '';
  if (err instanceof Error) msg = err.message;
  else if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') {
    msg = (err as { message: string }).message;
  } else msg = String(err ?? '');
  if (msg.startsWith('SPLIT_LINE_MEMBER_MISMATCH:')) {
    return 'The growers on a line no longer match the fields on this split. Press Resolve default split, check the lines, then save again. Nothing was saved.';
  }
  // A named refusal can quote user text (a blend ticket number, a field name), so it never reads as a missing backend.
  if (!/BLEND_TICKET_ALREADY_BILLED|SPLIT_INVOICE_NEEDS_READ_COMMITTED|SPLIT_FIELD_NOT_SPRAYED|SPLIT_JOB_FIELDS_INCOMPLETE|SPLIT_LEFT_OFF|SPLIT_CUSTOMER_SUPPLIED|QUOTE_RESEND_REQUIRED|FIELD_APP_QUOTE_PRICE|SPLIT_CHEMICAL_PRICE_UNRESOLVED|SPLIT_CHEMICAL_BELOW_COST|BELOW_COST_CONTEXT_REQUIRED/.test(msg)
    && /does not exist|schema cache|could not find|PGRST202|42883|find the function/i.test(msg)) {
    return 'Split billing backend not enabled yet.';
  }
  return belowCostRefusal(err) ?? sanitizeError(err);
}

/** Each split, a new one, and each signed-in person gets their own page, so nothing typed, read or answered late for one shows on another (#2912, #4430). */
export default function SplitInvoiceEditorPage() {
  const { id } = useParams<{ id: string }>();
  const { profile } = useAuth();
  return <FieldAppSplitInvoiceEditor key={`${profile?.id}/${id ?? 'new'}`} />;
}

function FieldAppSplitInvoiceEditor() {
  const navigate = useNavigate();
  // #H (Codex round-2): a set id in the URL reopens a previously-SAVED draft (save-now / post-later).
  // v1 reopen is READ-ONLY — it loads the saved server-computed split for review and Post; it does
  // NOT re-hydrate the editable money inputs (rate units / dollar round-trips), which a re-save
  // would re-price and could subtly change. Editing a reopened draft stays a future enhancement.
  const { id: routeSetId } = useParams<{ id: string }>();
  const isReopen = !!routeSetId;
  const { profile, isSignedInAs } = useAuth();
  const { toast } = useToast();
  const userId = profile?.id || '';

  const { save: saveSplit, openNote, leaveNote } = useSplitSave(userId, profile?.role === 'admin');
  const postIdem = useIdempotencyKey('post_invoice_group', profile?.id || '');
  // Each child invoice's group and invoice_post_version, as the last result readback read them.
  const postVersionsRef = useRef<Array<{ id: string; invoice_group_id: string | null; invoice_post_version: string | null }>>([]);
  const resetPostIdemKey = postIdem.resetKey; // stable useCallback identity — safe as an effect dep

  // Flag gate: null = still reading, false = OFF (render notice), true = ON (render editor).
  const [flagEnabled, setFlagEnabled] = useState<boolean | null>(null);
  // A failed setting read is not "turned off" (To-Do 10.5): it says so, with Try again.
  const [flagReadFailed, setFlagReadFailed] = useState(false);
  const [flagReadAttempt, setFlagReadAttempt] = useState(0);

  // Picker data
  // Rate unit is a PICKER, not free text, so an operator can no longer invent a unit the
  // pricing engine cannot resolve. unitLoad is tracked separately from the array because an
  // empty array means three different things (in flight / fetch failed / table really is
  // empty) and only this caller knows which — see blockedUnitSaveMessage.
  const [unitConversions, setUnitConversions] = useState<UnitConversion[]>([]);
  const [unitLoad, setUnitLoad] = useState<UnitLoadState>('pending');
  const [serviceOptions, setServiceOptions] = useState<ServiceOption[]>([]);

  // Header + selection
  // Chicago BUSINESS date (2026-09-04). Two earlier revisions of this line were both wrong:
  // toISOString() rolled to tomorrow after ~7 pm Central (Codex r2 #J), and localToday() — the fix
  // that replaced it — then followed the BROWSER's clock (it follows Chicago since KI-18), so a salesman west of Chicago crossing
  // October 1 still sends the wrong day. This date is not cosmetic here: it is always sent
  // (:712), and _save_field_app_split_invoice_impl derives v_season from it when there is no
  // source job, then uses that season for BOTH the customer_application_rates rate lookup and
  // the invoice's season stamp. A wrong day at the boundary is a wrong PRICE, not just a wrong
  // label. Same defect Codex raised as P2 on FieldApplicationInvoice/InvoiceDetail; this page was
  // missed in that sweep and is fixed here.
  const [invoiceDate, setInvoiceDate] = useState(() => todayInBusinessTz());
  const [headerNotes, setHeaderNotes] = useState('');
  const [sourceJobId, setSourceJobId] = useState('');
  // Label of the source job; the job picker searches the database, so no job list is loaded.
  const [sourceJobLabel, setSourceJobLabel] = useState('');
  const [fields, setFields] = useState<FieldPick[]>([]);
  // The field chosen in the "Add a field" search, added to the list by the Add button.
  const [addFieldPick, setAddFieldPick] = useState<FieldSearchResult | null>(null);

  // Resolved default split + customer names
  // The one rule for the default split: every change to the source job, the fields or their acres, and every press of Resolve, takes
  // the next number.
  // Only the answer to the current number counts, and only until the next one is taken, also when the old numbers are typed back.
  const splitNumberRef = useRef(0);
  // The lines are always made for the last answer, so it is kept while it is out of date. It is not shown or saved then.
  const [split, setSplit] = useState<{ answer: Member[]; state: 'none' | 'asking' | 'shown' | 'old' }>({ answer: [], state: 'none' });
  const members = useMemo(() => (split.state === 'shown' ? split.answer : []), [split]);
  const outdateSplit = () => {
    splitNumberRef.current += 1;
    setSplit((prev) => ({ ...prev, state: prev.state === 'none' ? 'none' : 'old' }));
  };
  const changeFields = (update: (prev: FieldPick[]) => FieldPick[]) => {
    outdateSplit();
    setFields(update);
  };
  const pickSourceJob = (id: string, label: string) => {
    outdateSplit();
    setSourceJobId(id);
    setSourceJobLabel(label);
  };
  const [customerNames, setCustomerNames] = useState<Record<string, string>>({});
  /** What the source job's spray record holds: shown beside the boxes, and a different number is said. It never holds up a save. */
  const [sprayed, setSprayed] = useState<SprayedOnJob | null>(null);
  useEffect(() => {
    setSprayed(null);
    if (!sourceJobId) return;
    let cancelled = false;
    readSprayedOnJob(sourceJobId).then((found) => { if (!cancelled) setSprayed(found); }, (err) => {
      if (!cancelled) Sentry.captureException(err, { extra: { context: 'split_billing_spray_record' } });
    });
    return () => { cancelled = true; };
  }, [sourceJobId]);
  // Read by loadResults without depending on it, so names arriving (or missing) never start the split's read again.
  const customerNamesRef = useRef(customerNames);
  useEffect(() => { customerNamesRef.current = customerNames; }, [customerNames]);

  // Lines
  const [lines, setLines] = useState<LineDraft[]>([]);

  // Save / post state + results
  const [billingSetId, setBillingSetId] = useState<string | null>(null);
  const [invoiceGroupId, setInvoiceGroupId] = useState<string | null>(null);
  // Fable-adversarial HIGH: "latest load wins". loadResults awaits several queries; without this a
  // slow load for set A could resolve AFTER a newer load for set B and overwrite B's result card with
  // A's amounts while the URL/billingSetId are B's — the operator would then review A but Post B. Each
  // loadResults stamps this ref; a stale in-flight load sees the ref changed and bails before setState.
  // It counts loads, so an older load of the SAME set can't overwrite a newer one either.
  const activeLoadRef = useRef(0);
  /** False once the user has left this split: a late Post answer then has to name it. */
  const shownRef = useRef(true);
  useEffect(() => { shownRef.current = true; return () => { shownRef.current = false; }; }, []);
  /** Every invoice still in this set's group, cancelled and deleted ones too (#4430). */
  const [groupMembers, setGroupMembers] = useState<SplitMember[]>([]);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef<SaveProgress>(null);
  /** Why the last Save did not finish and what to do; stays until the next Save. */
  const [saveStop, setSaveStop] = useState<SplitSaveStop | null>(null);
  useEffect(() => () => {
    const note = leaveNote(savingRef.current);
    if (note && isSignedInAs(userId)) toast('info', note, { sticky: true });
  }, [toast, leaveNote, isSignedInAs, userId]);
  /** What the last Save leaves off the job, while the person is asked about it. */
  const [leftOff, setLeftOff] = useState<{ said: string; keys: string[] } | null>(null);
  /** What they said may be left off, and for which job. */
  const leftOffOkRef = useRef<{ jobId: string; keys: string[] }>({ jobId: '', keys: [] });
  /** Each farm's product prices as the last readback had them, to say which ones a later save changed. */
  const pricesRef = useRef<SavedPrices | null>(null);
  const [posting, setPosting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [showPostConfirm, setShowPostConfirm] = useState(false);
  const [postChecking, setPostChecking] = useState(false);
  // Codex round-8 P2: the credit-limit + RUP-license advisories the normal invoice post shows.
  const [postWarning, setPostWarning] = useState<string | null>(null);
  const [resultInvoices, setResultInvoices] = useState<ResultInvoice[]>([]);
  const [resultShares, setResultShares] = useState<ResultShare[]>([]);
  const [posted, setPosted] = useState(false);
  // #H: while a reopened set loads, and to lock the read-only reopen view.
  const [reopenLoading, setReopenLoading] = useState(false);
  // The saved set whose reopen failed: "could not be loaded" with Try again in place of an empty
  // review card (To-Do 10.5).
  const [reopenFailedId, setReopenFailedId] = useState<string | null>(null);
  const [reopenAttempt, setReopenAttempt] = useState(0);
  // Dirty guard (Codex P1 #5): Post commits the last SAVED draft from the DB. After a Save,
  // editing any field/line/percentage/price/header must disable Post until a re-save — else the
  // operator posts stale amounts. Track the saved input signature vs the current one.
  const [savedSig, setSavedSig] = useState<string | null>(null);
  const currentSig = useMemo(
    () => JSON.stringify({ d: invoiceDate, n: headerNotes, j: sourceJobId, f: fields, l: lines }),
    [invoiceDate, headerNotes, sourceJobId, fields, lines],
  );
  // Unsaved edits exist once a draft is saved and the inputs no longer match what was saved.
  // Never "dirty" in reopen mode — the editable inputs aren't rendered, so there's nothing to edit.
  const dirtyAfterSave = !isReopen && billingSetId !== null && savedSig !== currentSig;

  // ── Flag read on mount (behaviour-neutral gate) ──────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data, error } = await supabase
          .from('app_settings')
          .select('setting_value')
          .eq('setting_key', SPLIT_BILLING_SETTING_KEY)
          .maybeSingle();
        if (error) throw error;
        if (!cancelled) {
          setFlagEnabled(parseSplitBillingEnabled((data as { setting_value?: string } | null)?.setting_value ?? null));
        }
      } catch (err) {
        if (cancelled) return;
        Sentry.captureException(err, { extra: { context: 'load_split_billing_setting' } });
        setFlagReadFailed(true);
      }
    })();
    return () => { cancelled = true; };
  }, [flagReadAttempt]);

  // ── Load pickers once the feature is enabled ─────────────────────────────
  useEffect(() => {
    if (flagEnabled !== true) return;
    let cancelled = false;
    (async () => {
      try {
        // Jobs, fields and products are not listed here: their pickers search the database as
        // you type, so none is ever cut off at a row limit (Goal 4, M38).
        const [svcs, units] = await Promise.all([
          supabase.from('application_services').select('id, name').eq('is_active', true).order('sort_order'),
          supabase.from('unit_conversions').select('*').order('unit'),
        ]);
        if (cancelled) return;
        const pickerErrors = [svcs.error, units.error].filter(Boolean);
        if (pickerErrors.length > 0) {
          pickerErrors.forEach((error) => {
            Sentry.captureException(error, { extra: { context: 'load_field_app_split_invoice_pickers' } });
          });
          toast('error', 'Some field application invoice pickers could not be loaded.');
        }
        if (!svcs.error) {
          setServiceOptions(((svcs.data as Array<{ id: string; name: string | null }> | null) ?? []).map((s) => ({ id: s.id, name: s.name || 'Unnamed service' })));
        }
        if (units.error) {
          setUnitLoad('failed');
        } else {
          setUnitConversions((units.data || []) as UnitConversion[]);
          setUnitLoad('loaded');
        }
      } catch (err) {
        if (!cancelled) {
          // A thrown request never reached the `units.error` branch above, so without this the
          // picker stays 'pending' forever and a save would keep telling the operator to "try
          // again in a moment" for a request that is never coming back.
          setUnitLoad('failed');
          Sentry.captureException(toSentryError(err), { extra: { context: 'load_field_app_split_invoice_pickers' } });
          toast('error', sanitizeError(err));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [flagEnabled, toast]);

  const customerName = useCallback(
    (id: string) => customerNames[id] || `Customer ${id.slice(0, 8)}`,
    [customerNames],
  );

  // ── Field selection ──────────────────────────────────────────────────────
  const addField = () => {
    const opt = addFieldPick;
    if (!opt) return;
    if (fields.some((f) => f.field_id === opt.id)) {
      toast('info', 'That field is already added.');
      return;
    }
    changeFields((prev) => [...prev, { field_id: opt.id, field_name: opt.field_name || 'Unnamed field', farm_name: opt.customer?.farm_name ?? '', applied_acres: '' }]);
    setAddFieldPick(null);
  };

  // An amount typed for the fields together stays where it is and says so; acres on a service line have to be typed again, because left
  // blank they would bill every field, and left as they were the one taken off.
  const removeField = (field: FieldPick) => {
    changeFields((prev) => prev.filter((f) => f.field_id !== field.field_id));
    setLines((prev) => prev.map((l) => {
      const typed = { service: l.serviceAcres, chemical: l.quantity, flat_fee: l.flatDollars }[l.line_kind].trim();
      if (typed === '') return l;
      return l.line_kind === 'service'
        ? { ...l, serviceAcres: '', removedNote: `${typed} acres were typed here before ${fieldLabel(field)} was removed. Enter the acres again.` }
        : { ...l, removedNote: `This was typed before ${fieldLabel(field)} was removed. The growers left now pay all of it.` };
    }));
  };
  const setFieldAcres = (fieldId: string, acres: string) =>
    changeFields((prev) => prev.map((f) => (f.field_id === fieldId ? { ...f, applied_acres: acres } : f)));

  const totalAppliedAcres = useMemo(
    () => fields.reduce((sum, f) => sum + (parseFloat(f.applied_acres) || 0), 0),
    [fields],
  );

  // ── Resolve the default split vector from the SQL engine ──────────────────
  const resolveVector = async () => {
    if (!profile?.id) {
      toast('error', 'Your sign-in could not be verified. Refresh and try again.');
      return;
    }
    const validFields = fields.filter((f) => typedNumber(f.applied_acres) > 0);
    if (validFields.length === 0) {
      toast('error', 'Add at least one field and enter its applied acres first.');
      return;
    }
    const number = ++splitNumberRef.current;
    const current = () => splitNumberRef.current === number;
    setSplit((prev) => ({ ...prev, state: 'asking' }));
    try {
      const acresMap: Record<string, number> = {};
      validFields.forEach((f) => { acresMap[f.field_id] = typedNumber(f.applied_acres); });
      const { data, error } = await supabaseUntyped.rpc('resolve_line_split_vector', {
        p_field_ids: validFields.map((f) => f.field_id),
        p_source_job_id: sourceJobId || null,
        p_applied_acres_map: acresMap,
      });
      if (error) throw error;
      const vector = assertRpcResult<Array<{ customer_id: string; micro_pct: number }>>(data, 'resolve_line_split_vector');
      const nextMembers = vector.map((v) => ({ customer_id: v.customer_id, micro_pct: Number(v.micro_pct) }));
      if (!current()) return;
      setSplit({ answer: nextMembers, state: 'shown' });
      if (!sameSplit(split.answer, nextMembers)) setLines((prev) => prev.map((l) => lineForSplit(l, nextMembers)));

      // Fetch farm names for the resolved members.
      const ids = nextMembers.map((m) => m.customer_id);
      if (ids.length > 0) {
        const { data: custs } = await supabase.from('customers').select('id, farm_name').in('id', ids);
        const map: Record<string, string> = {};
        ((custs as Array<{ id: string; farm_name: string | null }> | null) ?? []).forEach((c) => { map[c.id] = c.farm_name || ''; });
        if (current()) setCustomerNames((prev) => ({ ...prev, ...map }));
      }
      if (current()) toast('success', `Default split resolved for ${nextMembers.length} customer${nextMembers.length === 1 ? '' : 's'}.`);
    } catch (err) {
      if (!current()) return;
      setSplit((prev) => (prev.state === 'asking' ? { ...prev, state: 'none' } : prev));
      toast('error', splitBackendError(err));
    }
  };

  // ── Line editing ──────────────────────────────────────────────────────────
  const addLine = (kind: LineKindUI) => {
    setLines((prev) => [
      ...prev,
      {
        uid: nextUid(),
        line_kind: kind,
        product_id: '',
        product: null,
        application_service_id: '',
        description: '',
        quantity: '',
        serviceAcres: '',
        unitPriceDollars: '',
        overridePrice: false,
        flatDollars: '',
        rateUnit: '',
        customized: false,
        splitReason: '',
        shares: defaultSharesFromMembers(split.answer),
      },
    ]);
  };

  const removeLine = (uid: string) => setLines((prev) => prev.filter((l) => l.uid !== uid));

  const patchLine = (uid: string, patch: Partial<LineDraft>) =>
    setLines((prev) => prev.map((l) => (l.uid === uid ? { ...l, ...patch } : l)));

  const patchShare = (uid: string, customerId: string, patch: Partial<ShareDraft>) =>
    setLines((prev) =>
      prev.map((l) => {
        if (l.uid !== uid) return l;
        const shares = l.shares.length > 0 ? l.shares : defaultSharesFromMembers(members);
        return {
          ...l,
          customized: true,
          splitChanged: l.splitChanged && patch.pct === undefined,
          shares: shares.map((s) => (s.customer_id === customerId ? { ...s, ...patch } : s)),
        };
      }),
    );

  const resetLineToDefault = (uid: string) =>
    patchLine(uid, { customized: false, splitReason: '', splitChanged: false, shares: defaultSharesFromMembers(members) });

  // Pre-save SOURCE estimate for a line (flat only). NOT authoritative.
  // Chemical prices are resolved server-side (quote → tier) with a rate→sold-unit
  // conversion, so there is no reliable client estimate; service rate also defaults
  // server-side. Both show their real per-grower amounts after Save Draft.
  const lineEstimateCents = (l: LineDraft): number | null => {
    if (l.line_kind === 'flat_fee') return dollarsToCents(l.flatDollars);
    return null;
  };

  const shareSumPct = (l: LineDraft): number =>
    l.shares.reduce((sum, s) => sum + (parseFloat(s.pct) || 0), 0);

  // A record too long to read whole, or a field at 0 acres, is more than a number that differs.
  const toCheck = sprayed?.total === null || fields.some((f) => recordedAtZero(sprayed, f.field_id));
  const notAsSprayed = sprayedDifferences(sprayed, {
    fields: fields.map((f) => ({ field_id: f.field_id, name: fieldLabel(f), applied_acres: f.applied_acres })),
    services: lines.filter((l) => l.line_kind === 'service').map((l) => ({ name: serviceOptions.find((s) => s.id === l.application_service_id)?.name || 'Service line', acres: l.serviceAcres })),
    products: lines.filter((l) => l.line_kind === 'chemical').map((l) => ({ id: l.product_id, name: l.product?.product_name ?? 'Product', form: (l.product?.product_form ?? null) as ProductForm | null, quantity: l.quantity, unit: l.rateUnit })),
  });

  // ── Save ───────────────────────────────────────────────────────────────────
  function validateForSave(): string | null {
    if (!profile?.id) return 'Your sign-in could not be verified. Refresh and try again.';
    if (!invoiceDate) return 'Choose an invoice date.';
    const dateProblem = invoiceDateTooFarProblem(invoiceDate);
    if (dateProblem) return dateProblem;
    if (fields.length === 0) return 'Add at least one field with applied acres greater than zero.';
    // Codex round-6 P1: every SELECTED field must carry positive acres. The save path bills only
    // fields with acres > 0, so a selected field left blank/zero would be silently dropped from
    // allocation + application records (underbilling). Require acres on each, or Remove the field.
    for (const f of fields) {
      if (!(typedNumber(f.applied_acres) > 0)) {
        return recordedAtZero(sprayed, f.field_id) ? `The spray record has 0 acres for ${fieldLabel(f)}, so it is not billed. Remove the field.`
          : `Field "${fieldLabel(f)}" has no applied acres. Enter acres greater than zero, or remove the field.`;
      }
    }
    // Checked before the per-line "needs a rate unit" rule below: when the unit list never
    // arrived the operator had no way to pick anything, so telling them to enter a rate unit
    // blames them for the request's failure. Name the real cause instead.
    const unitBlock = blockedUnitSaveMessage(
      unitLoad,
      unitConversions,
      lines.some((l) => l.line_kind === 'chemical' && !l.rateUnit.trim()),
    );
    if (unitBlock) return unitBlock;
    if (members.length === 0) return 'Resolve the default split before saving.';
    if (lines.length === 0) return 'Add at least one billing line.';
    // Codex round-7 P1 (RUP under-reporting): the same chemical product on two lines yields two
    // invoice_items with the same product_id; regulated-use reporting de-dups by product and would
    // report only one, under-stating the regulated quantity. Require one line per chemical product.
    const chemProductIds = lines.filter((l) => l.line_kind === 'chemical' && l.product_id).map((l) => l.product_id);
    if (new Set(chemProductIds).size !== chemProductIds.length) {
      return 'The same chemical product is on more than one line. Combine them into a single line.';
    }
    for (const l of lines) {
      // The save lists the customer's own product at $0 whatever is typed, so a typed $0 is no mistake there (and it refuses one on ours).
      const customersOwn = l.line_kind === 'chemical' && theirsOnJob(sprayed, l.product_id) && !oursOnJob(sprayed, l.product_id);
      if (l.line_kind === 'chemical') {
        if (!l.product_id) return 'A chemical line has no product selected.';
        if (!(typedNumber(l.quantity) > 0)) return 'A chemical line has no quantity.';
        if (!l.rateUnit.trim()) return 'A chemical line needs a rate unit (e.g. oz, gal) so the price can be resolved.';
        if (l.overridePrice) {
          if (hasExcessPrecision(l.unitPriceDollars)) return `A chemical line's override unit price: ${MONEY_PRECISION_MESSAGE}`;
          const c = dollarsToCents(l.unitPriceDollars);
          // Reject <= 0 (not just < 0): a malformed entry like "1e5" parses to 0 and must NOT
          // be accepted as a $0 override (would give product away) — Codex r2 #D.
          if (c == null || (c <= 0 && !customersOwn)) return 'A chemical line has Override price on but no valid positive unit price.';
        }
      } else if (l.line_kind === 'service') {
        if (!l.application_service_id) return 'A service line has no application service selected.';
        if (l.removedNote && l.serviceAcres.trim() === '') return 'A field was removed after the acres on a service line were typed. Enter the acres again.';
        // Codex round-6 P1: service acres are the billable basis. If the user TYPED a value it must
        // be a positive number — otherwise buildLinesPayload silently omits source_acres and the RPC
        // bills the FULL field acreage (overbilling on a mistaken 0 / negative / "abc"). A blank is
        // still allowed and explicitly means "bill the full selected field acreage".
        if (l.serviceAcres.trim() !== '' && !(typedNumber(l.serviceAcres) > 0)) {
          return 'A service line has an invalid acres value. Enter a positive number, or clear it to bill the full field acreage.';
        }
      } else if (l.line_kind === 'flat_fee') {
        if (hasExcessPrecision(l.flatDollars)) return `A flat-fee line's amount: ${MONEY_PRECISION_MESSAGE}`;
        const c = dollarsToCents(l.flatDollars);
        if (c == null || c <= 0) return 'A flat-fee line needs a positive amount (credits aren’t supported here yet).';
        if (!l.description.trim()) return 'A flat-fee line needs a description.';
      }
      if (l.customized) {
        const sum = shareSumPct(l);
        if (Math.abs(sum - 100) > 0.01) return `A customized line's percentages sum to ${sum.toFixed(2)}% — they must total 100%.`;
        // Codex r4 P1: a per-PERSON price override must be a valid positive amount. dollarsToCents
        // returns 0 for sci-notation ("1e5") and null for blank — both would otherwise post a $0
        // override and give product away. The round-2 #D fix only covered the LINE-level override;
        // this covers the per-share path.
        // Codex round-6 P2: a per-share price override only affects per-unit lines (chemical/service);
        // the calculator ignores override_unit_price_cents for flat-fee lines (allocated from
        // source_flat_cents), so don't validate/require it there — the UI also hides the control.
        if (l.line_kind !== 'flat_fee') {
          for (const s of l.shares) {
            if (s.override) {
              if (hasExcessPrecision(s.overridePriceDollars)) return `A per-person price override: ${MONEY_PRECISION_MESSAGE}`;
              const oc = dollarsToCents(s.overridePriceDollars);
              if (oc == null || (oc <= 0 && !customersOwn)) return 'A per-person price override is on but has no valid positive amount.';
            }
          }
        }
      }
    }
    return null;
  }

  function buildLinesPayload(): Record<string, unknown>[] {
    return lines.map((l) => {
      const base: Record<string, unknown> = { line_kind: l.line_kind };
      if (l.description.trim()) base.description = l.description.trim();
      if (l.rateUnit.trim()) base.rate_unit = l.rateUnit.trim();

      if (l.line_kind === 'chemical') {
        base.product_id = l.product_id;
        base.source_quantity = typedNumber(l.quantity);
        // Price is resolved server-side (quote → tier). Only send a price as an
        // explicit manual override; base_price_source is server-determined.
        if (l.overridePrice) {
          base.manual_override = true;
          base.source_unit_price_cents = dollarsToCents(l.unitPriceDollars);
        }
      } else if (l.line_kind === 'service') {
        base.application_service_id = l.application_service_id;
        const acres = typedNumber(l.serviceAcres);
        if (Number.isFinite(acres) && acres > 0) base.source_acres = acres;
        // Price omitted → server resolves each co-owner's per-acre rate from
        // customer_application_rates (season) → the app-service default (Option B for service).
      } else {
        base.source_flat_cents = dollarsToCents(l.flatDollars);
      }

      if (l.customized) {
        const micro = pctsToMicro(l.shares.map((s) => parseFloat(s.pct) || 0));
        base.shares = l.shares.map((s, i) => {
          // Codex round-6 P2: a per-share price override is meaningless for flat-fee lines (the
          // calculator allocates them from source_flat_cents and ignores override_unit_price_cents),
          // so never send it there — treat the share as a plain default split.
          const allowOverride = l.line_kind !== 'flat_fee' && s.override;
          const share: Record<string, unknown> = {
            customer_id: s.customer_id,
            micro_pct: micro[i],
            split_mode: 'custom',
            price_mode: allowOverride ? 'override' : 'default',
          };
          if (allowOverride) {
            const oc = dollarsToCents(s.overridePriceDollars);
            if (oc != null) share.override_unit_price_cents = oc;
            // #L: capture the operator's reason for a price override, when given.
            if (s.overrideReason.trim()) share.price_override_reason = s.overrideReason.trim();
          }
          // #L: a customized split carries the line-level reason on every share of the line.
          if (l.splitReason.trim()) share.split_override_reason = l.splitReason.trim();
          return share;
        });
      }
      return base;
    });
  }

  // Returns true ONLY when the full readback completed for the requested set; false when the load
  // was abandoned as stale. Callers that enable Post must require `true` — a stale bail must never
  // look like a verified readback (Codex r5 P1 contract).
  const loadResults = useCallback(async (setId: string): Promise<boolean> => {
    // Fable-adversarial HIGH: mark this as the latest load; a slower earlier load bails at each
    // `stale()` checkpoint below instead of overwriting a newer set's result card.
    const load = ++activeLoadRef.current;
    const stale = () => activeLoadRef.current !== load;
    // Post stays unauthorized while this readback runs: the versions are kept local and published
    // only once the invoices, items and shares they cover have all been read and shown.
    postVersionsRef.current = [];
    // 1) Child invoices for this billing set (authoritative totals + send disposition).
    const { data: memberRows, error: invErr } = await supabaseUntyped
      .from(INVOICES_POSTABLE)
      // invoice_post_version: Post sends these, read with the rows the review card shows, and the
      // server refuses if any member or the group's membership changed since.
      .select('id, invoice_number, customer_id, total_amount_cents, send_disposition, status, deleted_at, invoice_group_id, invoice_post_version:invoice_postable_version')
      .eq('field_app_billing_set_id', setId)
      // Codex round-6/7 P1/P2: the review card + totals must match EXACTLY what post_invoice_group will
      // act on (it operates on the active invoice_group). Exclude soft-deleted children AND children
      // detached from the group on re-save (voided/cancelled terminal rows keep field_app_billing_set_id
      // as history but have invoice_group_id = NULL) — otherwise the historical child and its active
      // replacement both show, and the operator reviews stale/duplicate totals before posting different
      // invoices. `invoice_group_id IS NOT NULL` == "still an active member of this set's group".
      // Soft-deleted members are read too, to tell a cancelled split from a draft, and dropped from the card below.
      .not('invoice_group_id', 'is', null)
      .order('invoice_number');
    if (invErr) throw invErr;
    // A reply with no list is a failed read, not a set with no invoices (To-Do 10.5).
    if (!Array.isArray(memberRows)) throw new Error('The split invoice read returned no list');
    const invRows = (memberRows as SplitMember[]).filter((r) => !r.deleted_at);
    if (stale()) return false;
    const invoices = (invRows as unknown as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as string,
      invoice_number: (r.invoice_number as string | null) ?? null,
      customer_id: r.customer_id as string,
      total_amount_cents: Number(r.total_amount_cents ?? 0),
      send_disposition: ((r.send_disposition as string) === 'suppressed_zero_total' ? 'suppressed_zero_total' : 'normal') as ResultInvoice['send_disposition'],
      status: (r.status as string) || 'draft',
    }));
    const loadedVersions = (invRows as unknown as Array<{ id: string; invoice_group_id: string | null; invoice_post_version?: string | null }>)
      .map((r) => ({ id: r.id, invoice_group_id: r.invoice_group_id, invoice_post_version: r.invoice_post_version ?? null }));
    setResultInvoices(invoices);
    // Post and Cancel draft both act on these versions, so they change only once everything they cover is on screen.
    const acceptVersions = () => {
      postVersionsRef.current = loadedVersions;
      setGroupMembers(memberRows as SplitMember[]);
    };
    // "Posted" means every child is in a COMMITTED status — NOT merely "not draft" (Codex round-3
    // P2). An unposted group has children in status 'unposted'; treating that as posted would label
    // a reopened, re-postable group "Posted" and disable Post, breaking the unpost/repost lifecycle.
    setPosted(invoices.length > 0
      && invoices.every((i) => i.status !== 'draft' && i.status !== 'unposted'));

    // Names for any customers we do not yet have.
    const missing = invoices.map((i) => i.customer_id).filter((id) => !customerNamesRef.current[id]);
    if (missing.length > 0) {
      const { data: custs } = await supabase.from('customers').select('id, farm_name').in('id', missing);
      const map: Record<string, string> = {};
      ((custs as Array<{ id: string; farm_name: string | null }> | null) ?? []).forEach((c) => { map[c.id] = c.farm_name || ''; });
      setCustomerNames((prev) => ({ ...prev, ...map }));
    }

    const invoiceIds = invoices.map((i) => i.id);
    if (invoiceIds.length === 0) { if (stale()) return false; setResultShares([]); acceptVersions(); return true; }

    // 2) Invoice items (invoice_id + description) for those invoices.
    const { data: itemRows, error: itemErr } = await supabaseUntyped
      .from('invoice_items')
      .select('id, invoice_id, description, product_id, unit_size')
      .in('invoice_id', invoiceIds);
    if (itemErr) throw itemErr; // Codex r5 P1: a swallowed read error must not leave Post enabled on unseen data
    if (!Array.isArray(itemRows)) throw new Error('The split invoice line read returned no list');
    const itemMap = new Map<string, { invoice_id: string; description: string; product_id: unknown; unit_size: unknown }>();
    (itemRows as Array<Record<string, unknown>>).forEach((it) => {
      itemMap.set(it.id as string, { invoice_id: it.invoice_id as string, description: (it.description as string) || '', product_id: it.product_id, unit_size: it.unit_size });
    });

    if (stale()) return false;
    // 3) Per-line shares, joined to their item for invoice_id + description.
    const itemIds = Array.from(itemMap.keys());
    if (itemIds.length === 0) { setResultShares([]); acceptVersions(); return true; }
    const { data: shareRows, error: shareErr } = await supabaseUntyped
      .from('invoice_line_shares')
      .select('invoice_item_id, customer_id, unit_price_cents, amount_cents, price_mode, base_price_source')
      .in('invoice_item_id', itemIds);
    if (shareErr) throw shareErr; // Codex r5 P1: surface, don't silently render an incomplete split
    if (!Array.isArray(shareRows)) throw new Error('The split line share read returned no list');
    const shares: ResultShare[] = (shareRows as Array<Record<string, unknown>>).map((s) => {
      const item = itemMap.get(s.invoice_item_id as string);
      return {
        invoice_id: item?.invoice_id ?? '',
        customer_id: s.customer_id as string,
        description: item?.description ?? '',
        unit_price_cents: Number(s.unit_price_cents ?? 0),
        amount_cents: Number(s.amount_cents ?? 0),
        // The customer's own product is saved as 'manual' at $0, and nobody typed that.
        typed: s.price_mode === 'override' ? 'this' : s.base_price_source === 'manual' && Number(s.unit_price_cents) !== 0 ? 'every' : undefined,
      };
    });
    if (stale()) return false;
    setResultShares(shares);
    const farms = new Map(invoices.map((i) => [i.id, { id: i.customer_id, name: customerNamesRef.current[i.customer_id] || 'a farm' }]));
    const pricesOf = (rows: Array<Record<string, unknown>>) => linePrices(rows.map((s) => (
      { ...itemMap.get(s.invoice_item_id as string), unit_price_cents: Number(s.unit_price_cents ?? 0), price_source: s.base_price_source })), '', farms);
    const rows = shareRows as Array<Record<string, unknown>>;
    // A price typed for one farm is what the person just did, so it is not repeated to them.
    pricesRef.current = { invoices: memberNames(invoices), farms: farms.size, all: pricesOf(rows), told: pricesOf(rows.filter((s) => s.price_mode !== 'override')) };
    acceptVersions();
    return true;
  }, []);

  const sayChangedPrices = (before: SavedPrices | null) => {
    const now = pricesRef.current;
    const changed = before && now && changedPricesMessage(now.invoices, before.all, now.told, now.farms);
    if (changed && shownRef.current) toast('warning', changed, { sticky: true });
  };

  const sayRefused = async (err: unknown) => {
    const closed = billingSetId && hasRpcCode(err, RpcErrorCodes.SPLIT_DRAFT_CLOSED) ? await closedSplitMessage(billingSetId) : null;
    if (!shownRef.current) return;
    const asks = leftOffOf(err);
    if (asks) setLeftOff(asks);
    else if (closed) toast('error', closed, { sticky: true });
    else toast('error', splitBackendError(err));
  };

  const handleSave = async () => {
    const problem = validateForSave();
    if (problem) { toast('error', problem); return; }
    if (!profile?.id || savingRef.current) return;
    // An open search list stands outside the locked form; leaving its box closes it.
    document.querySelector<HTMLElement>('[role=combobox]:focus')?.blur();
    savingRef.current = 'waiting';
    setSaving(true);
    setSaveStop(null);
    // Codex round-8 P1: a re-save may RE-PRICE (server-resolved quote/tier/service prices can move).
    // Revoke any prior posting authorization NOW so Post is disabled during the RPC + readback and
    // STAYS disabled if the readback fails — it is restored only after loadResults succeeds below.
    setInvoiceGroupId(null);
    setSavedSig(null);
    const leftOffOk = stillLeftOff(leftOffOkRef.current, sourceJobId, lines);
    const pricesBefore = billingSetId ? pricesRef.current : null;
    try {
      const validFields = fields.filter((f) => typedNumber(f.applied_acres) > 0);
      const res = await saveSplit({
        p_billing_set_id: billingSetId,
        p_source_job_id: sourceJobId || null,
        p_invoice: {
          invoice_date: invoiceDate,
          ...(headerNotes.trim() ? { header_notes: headerNotes.trim() } : {}),
          ...(profile.id ? { salesman_id: profile.id } : {}),
          ...(leftOffOk.length > 0 ? { left_off_ok: leftOffOk } : {}),
        },
        p_fields: validFields.map((f) => ({ field_id: f.field_id, applied_acres: typedNumber(f.applied_acres) })),
        p_lines: buildLinesPayload(),
        p_performed_by: profile.id,
        p_application_service_id: null,
      }, sourceJobLabel, () => !shownRef.current);
      // billingSetId is safe to set now (enables re-save / retry). But do NOT enable Post yet —
      // Codex r5 P1: if the authoritative readback fails, invoiceGroupId/savedSig must stay unset so
      // Post can't act on stale/unseen amounts. loadResults throws on any read error (surfaced below).
      savingRef.current = 'saved';
      // Only a save that went in ends an answer: after a refusal the draft still leaves the same things off.
      leftOffOkRef.current = { jobId: sourceJobId, keys: leftOffOk };
      setBillingSetId(res.billing_set_id);
      let readbackComplete = false;
      try {
        readbackComplete = await loadResults(res.billing_set_id);
      } catch {
        // Save succeeded but the authoritative readback failed: keep Post DISABLED (invoiceGroupId
        // stays unset per r5) and tell the operator to reload before posting.
        if (shownRef.current) toast('info', 'Saved. Reload to refresh the summary before posting.');
      }
      if (readbackComplete) {
        setInvoiceGroupId(res.invoice_group_id);
        setSavedSig(currentSig); // snapshot what was just persisted → Post is enabled until the next edit (#5)
      }
      // Once the page is left, the note above has said what to check, and nothing more is said.
      if (shownRef.current) toast('success', 'Draft split invoice saved.');
      // A new split made in place of a cancelled one changed no price.
      if (readbackComplete && res.billing_set_id === billingSetId) sayChangedPrices(pricesBefore);
    } catch (err) {
      if (err instanceof SplitSaveStop) setSaveStop(err);
      else {
        savingRef.current = 'refused';
        // A refusal says nothing about an earlier save that is still open: keep that note up.
        setSaveStop(openNote());
        await sayRefused(err);
      }
    } finally {
      savingRef.current = null;
      setSaving(false);
    }
  };

  const saveWithoutLeftOff = () => {
    if (!leftOff) return;
    leftOffOkRef.current = { jobId: sourceJobId, keys: [...new Set([...stillLeftOff(leftOffOkRef.current, sourceJobId, lines), ...leftOff.keys])] };
    setLeftOff(null);
    void handleSave();
  };

  // The whole group's RUP-license and credit-limit checks, before the confirm. A check that
  // could not run stops here with an error toast instead of opening a clean-looking confirm.
  const openPostConfirm = async () => {
    // Post stays busy while the checks run (a few reads per member), so a second click waits.
    setPostChecking(true);
    const result = await checkSplitGroupBeforePost(invoiceGroupId).finally(() => setPostChecking(false));
    if (!shownRef.current) return; // nothing was posted, and the user is on another split now
    if (!result.ok) {
      toast('error', result.message);
      return;
    }
    setPostWarning(result.warning);
    setShowPostConfirm(true);
  };

  const handlePost = async () => {
    if (!invoiceGroupId || !profile?.id) return;
    setPosting(true);
    setShowPostConfirm(false);
    const watch = watchSignOut(profile.id);
    try {
      const { data, error } = await supabaseUntyped.rpc('post_invoice_group', {
        p_invoice_group_id: invoiceGroupId,
        p_performed_by: profile.id,
        // Only the members of the group being posted, exactly the set the server compares against.
        p_expected_versions: requireGroupVersions(groupVersionsFromRows(invoiceGroupId, postVersionsRef.current)),
        p_idempotency_key: postIdem.getKey(),
      });
      if (error) throw error;
      assertRpcResult(data, 'post_invoice_group');
      postIdem.resetKey();
      // Codex round-6 P2: the group IS posted now. Reflect it immediately and treat the readback as a
      // best-effort refresh — a failing readback must NOT leave the UI showing "unposted" (a retry
      // would then hit already-posted invoices with a fresh key and fail).
      setPosted(true);
      if (!watch.signedOut()) toast('success', `Invoice group posted (${memberNames(resultInvoices)}).`);
      if (billingSetId) {
        try {
          await loadResults(billingSetId);
        } catch {
          if (shownRef.current) toast('info', 'Posted. Reload to refresh the on-screen summary.');
        }
      }
    } catch (err) {
      if (!watch.signedOut()) toast('error', `${shownRef.current ? '' : `Split ${memberNames(resultInvoices)}: `}${splitBackendError(err)}`);
      // A refusal because the group changed: re-read the results and versions, so the next Post is
      // bound to what is then on screen. Best-effort; the toast above already reported the refusal.
      // If that re-read does not finish, the versions are cleared so Post refuses ("reload")
      // rather than posting fresh versions whose lines were never fully shown.
      if (billingSetId && hasRpcCode(err, RpcErrorCodes.INVOICE_CHANGED_SINCE_LOADED)) {
        const reloaded = await loadResults(billingSetId).catch(() => false);
        if (!reloaded) postVersionsRef.current = [];
      }
    } finally {
      watch.stop();
      setPosting(false);
    }
  };

  // Codex round-10 P1: one page can save a second split (after the first was cancelled), and a stale
  // post-idempotency key would make post_invoice_group return a PRIOR group's cached success (it keys on
  // operation+key, not p_invoice_group_id) while the current group stays unposted. Scope the key to the group — reset it whenever invoiceGroupId changes.
  useEffect(() => { resetPostIdemKey(); }, [invoiceGroupId, resetPostIdemKey]);

  // ── #H reopen: hydrate a previously-saved set (read-only) for review + Post ──
  useEffect(() => {
    if (flagEnabled !== true || !routeSetId) return;
    let cancelled = false;
    (async () => {
      setReopenLoading(true);
      setReopenFailedId(null);
      // A reload (after a cancel, or Try again) starts clean, so nothing from the last read can be posted meanwhile.
      setResultInvoices([]);
      setResultShares([]);
      setPosted(false);
      setInvoiceGroupId(null);
      postVersionsRef.current = [];
      try {
        const { data: setRow, error } = await supabaseUntyped
          .from('field_app_billing_sets')
          .select('id, invoice_group_id, source_job_id')
          .eq('id', routeSetId)
          .maybeSingle();
        if (error) throw error;
        if (cancelled) return;
        if (!setRow) {
          toast('error', 'That split billing draft was not found.');
          navigate('/field-invoices');
          return;
        }
        const row = setRow as { id: string; invoice_group_id: string | null; source_job_id: string | null };
        setBillingSetId(row.id);
        setSourceJobId(row.source_job_id ?? '');
        setSourceJobLabel('');
        if (row.source_job_id) {
          // Only the label: the saved job id is kept and sent as it is, whatever this read returns.
          const { data: job, error: jobError } = await supabase
            .from('jobs')
            .select(SOURCE_JOB_LABEL_SELECT)
            .eq('id', row.source_job_id)
            .maybeSingle();
          if (cancelled) return;
          if (jobError) Sentry.captureException(jobError, { extra: { context: 'load_split_invoice_source_job' } });
          setSourceJobLabel(job ? jobSearchLabel(job as unknown as JobSearchResult) : 'Saved source job (name could not be loaded)');
        }
        // Codex round-6 P1: expose the group id to the posting state ONLY after a COMPLETE readback.
        // If the set row loads but any invoice/item/share query fails, leaving invoiceGroupId set would
        // enable Post on empty/partial results (posted stays false, dirtyAfterSave false).
        const readbackComplete = await loadResults(row.id);
        if (readbackComplete) setInvoiceGroupId(row.invoice_group_id ?? null);
      } catch (err) {
        if (cancelled) return;
        Sentry.captureException(err, { extra: { context: 'reopen_split_invoice' } });
        setReopenFailedId(routeSetId);
      } finally {
        if (!cancelled) setReopenLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [flagEnabled, routeSetId, reopenAttempt, loadResults, navigate, toast]);

  const [headingRef, focusHeadingAfterReload] = useHeadingFocusAfterReload(reopenLoading);

  // ── Render ─────────────────────────────────────────────────────────────────
  if (flagReadFailed) {
    return (
      <LoadFailedState
        title="Split billing could not be loaded"
        onRetry={() => { setFlagReadFailed(false); setFlagReadAttempt((n) => n + 1); }}
      />
    );
  }

  if (flagEnabled === null) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="w-8 h-8 border-4 border-crx-green border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (flagEnabled === false) {
    return (
      <div className="max-w-2xl mx-auto p-6">
        <Card>
          <div className="flex items-start gap-3">
            <Info className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-lg font-semibold font-heading text-nav-dark">Per-line split billing is not enabled</h2>
              <p className="text-sm text-secondary mt-1">
                This feature is turned off, and there is no switch for it in the app. Nothing here affects your
                current invoicing.
              </p>
              <div className="mt-4">
                <Button variant="secondary" icon={<ArrowLeft className="w-4 h-4" />} showChevron={false} onClick={() => navigate('/field-invoices')}>
                  Back to Field Invoices
                </Button>
              </div>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  if (isReopen && reopenFailedId === routeSetId) {
    return (
      <LoadFailedState
        title="This split billing draft could not be loaded"
        onRetry={() => setReopenAttempt((n) => n + 1)}
      />
    );
  }

  // A reopened set is still loading, or its first read has not started: show neither its review card nor its Post.
  const reopenBusy = isReopen && (reopenLoading || billingSetId !== routeSetId);

  const draftState = splitDraftState(groupMembers);
  const splitCancelled = isReopen && !reopenBusy && draftState.allCancelled;
  const splitVoided = isReopen && !reopenBusy && draftState.voidedThenDeleted;

  const resultsByCustomer = resultInvoices.map((inv) => ({
    invoice: inv,
    lines: resultShares.filter((s) => s.invoice_id === inv.id),
  }));

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate('/field-invoices')} aria-label="Back" className="text-secondary hover:text-nav-dark">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 ref={headingRef} tabIndex={-1} className="text-xl font-semibold font-heading text-nav-dark focus:outline-hidden">
              {!isReopen ? 'Split Billing — New' : splitCancelled ? 'Split Billing — Cancelled' : splitVoided ? 'Split Billing — Voided' : posted ? 'Split Billing — Posted' : 'Split Billing — Saved Draft'}
            </h1>
            <p className="text-xs text-secondary">Per-line split of a field application across multiple customers.</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!isReopen && (
            <Button variant="secondary" icon={<Save className="w-4 h-4" />} showChevron={false} loading={saving} disabled={split.state === 'asking'} onClick={handleSave}>
              {billingSetId ? 'Re-save Draft' : 'Save Draft'}
            </Button>
          )}
          {isReopen && !reopenBusy && !posted && profile?.role === 'admin' && draftState.cancellable.length > 0 && (
            <CancelSplitDraft
              setId={billingSetId!}
              actorId={profile.id}
              drafts={draftState.cancellable}
              hasSourceJob={!!sourceJobId}
              disabled={!invoiceGroupId || posting || postChecking}
              onBusyChange={setCancelling}
              onReload={() => { focusHeadingAfterReload(); setReopenAttempt((n) => n + 1); }}
            />
          )}
          {!splitCancelled && !splitVoided && <Button
            variant="primary"
            icon={<Send className="w-4 h-4" />}
            showChevron={false}
            disabled={!invoiceGroupId || reopenBusy || draftState.partlyCancelled || posted || dirtyAfterSave || saving || posting || postChecking || cancelling}
            loading={posting || postChecking}
            onClick={openPostConfirm}
            title={dirtyAfterSave ? 'You have unsaved changes — re-save the draft before posting.' : undefined}
          >
            {posted ? 'Posted' : 'Post'}
          </Button>}
        </div>
      </div>

      {saveStop && (
        <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-800">
          <p>{saveStop.message}</p>
          {saveStop.setId && (
            <a href={`/split-billing/${saveStop.setId}`} target="_blank" rel="noopener noreferrer" className="mt-2 mr-4 inline-block font-medium underline">
              Open that split in a new tab
            </a>
          )}
          {saveStop.backToJob && (
            <button
              type="button"
              className="mt-2 font-medium underline"
              onClick={() => {
                pickSourceJob(saveStop.backToJob!.id, saveStop.backToJob!.label);
                setSaveStop(null);
                focusHeadingAfterReload(); // this button goes away
              }}
            >
              Go back to {saveStop.backToJob.label}
            </button>
          )}
        </div>
      )}

      {dirtyAfterSave && !saveStop && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
          You have unsaved changes. Re-save the draft before posting so the posted amounts match what&rsquo;s on screen.
        </div>
      )}

      {notAsSprayed.length > 0 && (
        <div role="status" className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
          <p className="font-medium">{toCheck ? 'Check this against what was sprayed.' : 'Not the same as what was sprayed. You can still save.'}</p>
          <ul className="mt-1 list-disc pl-5">
            {notAsSprayed.map((said, i) => <li key={i}>{said}</li>)}
          </ul>
        </div>
      )}

      {reopenBusy && (
        <div className="flex items-center justify-center py-10">
          <div className="w-6 h-6 border-4 border-crx-green border-t-transparent rounded-full animate-spin" />
        </div>
      )}

      {isReopen && !reopenBusy && (
        <div className="rounded-lg bg-blue-50 border border-blue-200 px-3 py-2 text-sm text-blue-800">
          {splitCancelled
            ? `This split was cancelled, so there is nothing to post. Cancelled: ${memberNames(groupMembers.filter((m) => m.status !== 'voided'))}. To bill this work, start a new invoice.`
            : splitVoided
            ? 'This split was posted and later voided, and its invoices were deleted, so there is nothing to post.'
            : draftState.partlyCancelled
            ? `Some invoices in this split were cancelled, deleted or voided, so it can’t be posted. ${draftState.cancellable.length > 0 ? 'An admin can cancel the rest with Cancel draft.' : 'Check them on Field Invoices.'}`
            : posted
            ? 'This split invoice group is posted and read-only.'
            : 'Reopened a saved draft. Review the server-computed split below, then Post when you’re ready. To change the split, start a new one.'}
        </div>
      )}

      {/* Invoice header + source job */}
      {!isReopen && (<fieldset disabled={saving} className="m-0 min-w-0 space-y-6 border-0 p-0">
      <Card>
        <CardHeader title="Application" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <label className="block">
            <span className="text-xs font-medium text-secondary">Invoice date</span>
            <input
              type="date"
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
              max={latestInvoiceDate()}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
          <div className="block sm:col-span-2">
            <span className="text-xs font-medium text-secondary">Source job (optional — for job-share precedence)</span>
            <SplitSourceJobPicker
              value={sourceJobId}
              selectedLabel={sourceJobLabel}
              onPick={pickSourceJob}
            />
          </div>
          <label className="block sm:col-span-3">
            <span className="text-xs font-medium text-secondary">Header notes (optional)</span>
            <input
              type="text"
              value={headerNotes}
              onChange={(e) => setHeaderNotes(e.target.value)}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              placeholder="Printed on the invoice"
            />
          </label>
        </div>
      </Card>

      {/* Fields + applied acres */}
      <Card>
        <CardHeader title="Fields & Applied Acres" />
        <div className="flex items-end gap-2 mb-4">
          <div className="flex-1">
            <span className="text-xs font-medium text-secondary">Add a field</span>
            <FieldSearchPicker
              value={addFieldPick?.id ?? ''}
              selectedLabel={addFieldPick?.field_name ?? ''}
              onSelect={setAddFieldPick}
              excludeIds={fields.map((f) => f.field_id)}
              placeholder="Select a field…"
              ariaLabel="Add a field"
              className="mt-1 w-full"
            />
          </div>
          <Button variant="secondary" icon={<Plus className="w-4 h-4" />} showChevron={false} onClick={addField}>Add</Button>
        </div>

        {fields.length === 0 ? (
          <p className="text-sm text-secondary">No fields added yet.</p>
        ) : (
          <div className="space-y-2">
            {fields.map((f) => (
              <div key={f.field_id} className="flex items-center gap-3">
                <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                  <span className="text-sm text-nav-dark">{f.field_name}{f.farm_name && <span className="block text-xs text-secondary">{f.farm_name}</span>}</span>
                  {sprayed?.fields.has(f.field_id) && <span className="text-xs text-secondary">Sprayed: {acresText(sprayed.fields.get(f.field_id)!)}</span>}
                </div>
                <label className="flex items-center gap-2">
                  <span className="text-xs text-secondary">Applied acres</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={f.applied_acres}
                    onChange={(e) => setFieldAcres(f.field_id, e.target.value)}
                    className="w-28 rounded-lg border border-gray-300 px-2 py-1.5 text-sm"
                  />
                </label>
                <button onClick={() => removeField(f)} aria-label="Remove field" className="text-red-600 hover:text-red-700">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
            <div className="pt-2 text-xs text-secondary">Total applied acres: {totalAppliedAcres.toFixed(2)}</div>
          </div>
        )}

        <div className="mt-4">
          <Button variant="secondary" icon={<Calculator className="w-4 h-4" />} showChevron={false} loading={split.state === 'asking'} onClick={() => void resolveVector()}>
            Resolve default split
          </Button>
        </div>
      </Card>

      {/* Resolved members */}
      {members.length > 0 && (
        <Card>
          <CardHeader title="Billing Members (default split)" />
          <div className="space-y-1">
            {members.map((m) => (
              <div key={m.customer_id} className="flex items-center justify-between text-sm">
                <span className="text-nav-dark">{customerName(m.customer_id)}</span>
                <span className="text-secondary tabular-nums">{(m.micro_pct / 1_000_000).toFixed(4)}%</span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Lines */}
      <Card>
        <CardHeader
          title="Billing Lines"
          action={
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" icon={<Plus className="w-4 h-4" />} showChevron={false} onClick={() => addLine('chemical')}>Chemical</Button>
              <Button variant="ghost" size="sm" icon={<Plus className="w-4 h-4" />} showChevron={false} onClick={() => addLine('service')}>Service</Button>
              <Button variant="ghost" size="sm" icon={<Plus className="w-4 h-4" />} showChevron={false} onClick={() => addLine('flat_fee')}>Flat fee</Button>
            </div>
          }
        />
        {members.length === 0 && (
          <p className="text-sm text-amber-700 mb-3">{split.state === 'old' ? 'The source job, fields or acres changed, so the default split is out of date. Press Resolve default split again.'
            : split.state === 'asking' ? 'Working out the default split.' : 'Resolve the default split first so each line has members to split across.'}</p>
        )}
        {lines.length === 0 ? (
          <p className="text-sm text-secondary">No lines yet. Add a chemical, service, or flat-fee line.</p>
        ) : (
          <div className="space-y-4">
            {lines.map((l) => {
              const estimate = lineEstimateCents(l);
              const sum = shareSumPct(l);
              const sumOk = Math.abs(sum - 100) <= 0.01;
              const sprayedHere = l.line_kind === 'chemical' ? sprayedAmount(sprayed, l.product_id, (l.product?.product_form ?? null) as ProductForm | null, l.rateUnit) : null;
              const growersOwn = l.line_kind === 'chemical' ? sprayedAmount(sprayed, l.product_id, (l.product?.product_form ?? null) as ProductForm | null, l.rateUnit, true) : null;
              const theirs = l.line_kind === 'chemical' && theirsOnJob(sprayed, l.product_id);
              return (
                <div key={l.uid} className="border border-gray-200 rounded-lg p-4">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-semibold uppercase tracking-wide text-secondary">
                      {l.line_kind === 'flat_fee' ? 'Flat fee' : l.line_kind}
                    </span>
                    <button onClick={() => removeLine(l.uid)} aria-label="Remove line" className="text-red-600 hover:text-red-700">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Line inputs */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {l.line_kind === 'chemical' && (
                      <>
                        <div className="block">
                          <span className="text-xs font-medium text-secondary">Product</span>
                          <ProductSearchPicker<ProductOption>
                            value={l.product_id}
                            selectedLabel={l.product?.product_name ?? ''}
                            onSelect={(product) => {
                              const nextForm = product?.product_form ?? null;
                              const nextId = product?.id ?? '';
                              // Switching to a product of the other form would leave the old rate
                              // unit selected as a grandfathered option (a liquid unit on a dry
                              // product, or a unit other than a seed/each product's stock unit).
                              // Clear it so the operator must pick one that fits.
                              // Only when the list really loaded: during an outage the option list
                              // is empty, and clearing would wipe a stored unit.
                              const dropUnit = unitLoad === 'loaded' && unitConversions.length > 0
                                && !!l.rateUnit
                                && !rateUnitOptionsForProduct(unitConversions, nextForm, product?.inventory_unit)
                                  .some((uc) => uc.unit === l.rateUnit);
                              patchLine(l.uid, dropUnit
                                ? { product_id: nextId, product, rateUnit: '' }
                                : { product_id: nextId, product });
                            }}
                            placeholder="Select a product…"
                            ariaLabel="Product"
                            className="mt-1 w-full"
                          />
                          {l.product && <ProductOptionDetails product={l.product} />}
                        </div>
                        <label className="block">
                          <span className="text-xs font-medium text-secondary">Total quantity</span>
                          <input type="number" min="0" step="0.0001" value={l.quantity} onChange={(e) => patchLine(l.uid, { quantity: e.target.value, removedNote: undefined })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                        </label>
                        <div className="block">
                          <span className="block text-xs font-medium text-secondary mb-1">Rate unit</span>
                          <UnitSelect
                            unitConversions={unitConversions}
                            form={l.product?.product_form ?? null}
                            inventoryUnit={l.product?.inventory_unit}
                            value={l.rateUnit}
                            onChange={(value) => patchLine(l.uid, { rateUnit: value })}
                            disabled={saving}
                            ariaLabel={`Rate unit for ${l.product?.product_name || 'chemical line'}`}
                          />
                        </div>
                        {sprayedHere && <p className="text-xs text-secondary sm:col-span-2">Sprayed: {sprayedHere.amount} {sprayedHere.unit}</p>}
                        {theirs && (
                          <p className="text-xs text-secondary sm:col-span-2">
                            The customer supplied {growersOwn ? `${growersOwn.amount} ${growersOwn.unit} of ` : ''}this product for this job. {oursOnJob(sprayed, l.product_id) ? 'Enter only what was ours; theirs is not billed.' : 'It is listed at $0, whatever price is typed.'}
                          </p>
                        )}
                        <div className="block sm:col-span-2">
                          <label className="inline-flex items-center gap-2 text-xs font-medium text-secondary">
                            <input
                              type="checkbox"
                              checked={l.overridePrice}
                              onChange={(e) => patchLine(l.uid, { overridePrice: e.target.checked })}
                              className="rounded border-gray-300"
                            />
                            Override price
                          </label>
                          {l.overridePrice ? (
                            <label className="block mt-2">
                              <span className="text-xs font-medium text-secondary">Unit price ($ / sold unit)</span>
                              <input type="number" min="0" step="0.01" value={l.unitPriceDollars} onChange={(e) => patchLine(l.uid, { unitPriceDollars: e.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                              <span className="mt-1 block text-xs text-secondary">For every farm on this split without its own price below, instead of its Firm quote or price level. To change one farm only, use its price override below.</span>
                            </label>
                          ) : (!theirs || oursOnJob(sprayed, l.product_id)) && (
                            <p className="mt-1 text-xs text-secondary">Set on save, for each farm: its own Firm quote, else its price level{sourceJobId ? ', at the prices of the day the job was sprayed' : ''}.</p>
                          )}
                        </div>
                      </>
                    )}
                    {l.line_kind === 'service' && (
                      <>
                        <label className="block">
                          <span className="text-xs font-medium text-secondary">Application service</span>
                          <select
                            value={l.application_service_id}
                            onChange={(e) => patchLine(l.uid, { application_service_id: e.target.value })}
                            className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white"
                          >
                            <option value="">Select a service…</option>
                            {serviceOptions.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
                          </select>
                        </label>
                        <label className="block">
                          <span className="text-xs font-medium text-secondary">Total acres (optional)</span>
                          <input type="number" min="0" step="0.01" value={l.serviceAcres} onChange={(e) => patchLine(l.uid, { serviceAcres: e.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" placeholder={`defaults to ${totalAppliedAcres.toFixed(2)}`} />
                        </label>
                        {sprayed?.total != null && <p className="text-xs text-secondary sm:col-span-2">Sprayed: {acresText(sprayed.total)}</p>}
                        <p className="text-xs text-secondary sm:col-span-2">The service rate defaults to the application service's configured rate on save.</p>
                      </>
                    )}
                    {l.line_kind === 'flat_fee' && (
                      <>
                        <label className="block">
                          <span className="text-xs font-medium text-secondary">Description</span>
                          <input type="text" value={l.description} onChange={(e) => patchLine(l.uid, { description: e.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                        </label>
                        <label className="block">
                          <span className="text-xs font-medium text-secondary">Amount ($)</span>
                          <input type="number" min="0" step="0.01" value={l.flatDollars} onChange={(e) => patchLine(l.uid, { flatDollars: e.target.value, removedNote: undefined })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                        </label>
                      </>
                    )}
                    {l.line_kind !== 'flat_fee' && (
                      <label className="block sm:col-span-2">
                        <span className="text-xs font-medium text-secondary">Description (optional)</span>
                        <input type="text" value={l.description} onChange={(e) => patchLine(l.uid, { description: e.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                      </label>
                    )}
                  </div>

                  {/* On a service line it comes back when the box is emptied again: the acres have to be there. */}
                  {l.removedNote && l.serviceAcres.trim() === '' && <p role="status" className="mt-3 text-xs text-amber-700">{l.removedNote}</p>}

                  {/* Estimate (clearly non-authoritative) */}
                  {estimate != null && (
                    <p className="mt-3 text-xs text-secondary">
                      Source line total: <span className="font-medium text-nav-dark">{formatCents(estimate)}</span>
                      {' '}— estimated; final split computed on save.
                    </p>
                  )}

                  {/* Per-line split editor */}
                  {members.length > 0 && (
                    <div className="mt-4 border-t border-gray-100 pt-3">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-secondary flex items-center gap-1">
                          <SlidersHorizontal className="w-3.5 h-3.5" /> Per-line split
                          {l.customized && <span className="ml-1 text-[10px] font-normal text-crx-green">(customized)</span>}
                        </span>
                        {l.customized && (
                          <button onClick={() => resetLineToDefault(l.uid)} className="text-xs text-secondary hover:text-nav-dark underline">
                            Reset to default
                          </button>
                        )}
                      </div>
                      {l.splitChanged && <p role="status" className="mb-2 text-xs text-amber-700">The split changed, so this line is on the default percents. If you agreed on other percents, type them again, and check the prices.</p>}
                      <div className="space-y-2">
                        {l.shares.map((s) => (
                          <div key={s.customer_id} className="flex flex-wrap items-center gap-2">
                            <span className="flex-1 min-w-[8rem] text-sm text-nav-dark">{customerName(s.customer_id)}</span>
                            <label className="flex items-center gap-1">
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="0.0001"
                                value={s.pct}
                                onChange={(e) => patchShare(l.uid, s.customer_id, { pct: e.target.value })}
                                className="w-24 rounded-lg border border-gray-300 px-2 py-1 text-sm"
                              />
                              <span className="text-xs text-secondary">%</span>
                            </label>
                            {/* Codex round-6 P2: a per-share price override is meaningless for flat-fee
                                lines (allocated from source_flat_cents; override ignored) — hide the
                                control there so the review UI can't collect an amount that has no effect. */}
                            {l.line_kind !== 'flat_fee' && (
                              <label className="flex items-center gap-1 text-xs text-secondary">
                                <input
                                  type="checkbox"
                                  checked={s.override}
                                  onChange={(e) => patchShare(l.uid, s.customer_id, { override: e.target.checked })}
                                />
                                price override
                              </label>
                            )}
                            {l.line_kind !== 'flat_fee' && s.override && (
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={s.overridePriceDollars}
                                onChange={(e) => patchShare(l.uid, s.customer_id, { overridePriceDollars: e.target.value })}
                                className="w-28 rounded-lg border border-gray-300 px-2 py-1 text-sm"
                                placeholder="$ / unit"
                              />
                            )}
                            {l.line_kind !== 'flat_fee' && s.override && (
                              <input
                                type="text"
                                value={s.overrideReason}
                                onChange={(e) => patchShare(l.uid, s.customer_id, { overrideReason: e.target.value })}
                                className="flex-1 min-w-[10rem] rounded-lg border border-gray-300 px-2 py-1 text-sm"
                                placeholder="Reason for override (optional)"
                              />
                            )}
                          </div>
                        ))}
                      </div>
                      {l.customized && (
                        <>
                          <p className={`mt-2 text-xs ${sumOk ? 'text-secondary' : 'text-red-600'}`}>
                            Percent total: {sum.toFixed(2)}% {sumOk ? '' : '— must equal 100%'}
                          </p>
                          <input
                            type="text"
                            value={l.splitReason}
                            onChange={(e) => patchLine(l.uid, { splitReason: e.target.value })}
                            className="mt-2 w-full rounded-lg border border-gray-300 px-2 py-1 text-sm"
                            placeholder="Reason for custom split (optional)"
                          />
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>
      </fieldset>)}

      {/* Authoritative results after save */}
      {!reopenBusy && resultInvoices.length > 0 && (
        <Card>
          <CardHeader title="Split Result (server-computed)" accent={posted ? 'Posted' : 'Draft'} />
          <div className="space-y-4">
            {resultsByCustomer.map(({ invoice, lines: shareLines }) => (
              <div key={invoice.id} className="border border-gray-200 rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <div className="text-sm font-semibold text-nav-dark">{customerName(invoice.customer_id)}</div>
                    <div className="text-xs text-secondary">{invoice.invoice_number || 'Draft (no number yet)'}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-semibold text-nav-dark tabular-nums">{formatCents(invoice.total_amount_cents)}</div>
                    {invoice.send_disposition === 'suppressed_zero_total' && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 mt-1">
                        <Ban className="w-3 h-3" /> $0 — recorded, not emailed
                      </span>
                    )}
                  </div>
                </div>
                {shareLines.length > 0 && (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-secondary text-left">
                        <th className="font-medium py-1">Line</th>
                        <th className="font-medium py-1 text-right">Unit price</th>
                        <th className="font-medium py-1 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shareLines.map((s, i) => (
                        <tr key={`${invoice.id}_${i}`} className="border-t border-gray-100">
                          <td className="py-1 text-nav-dark">{s.description || '—'}</td>
                          <td className="py-1 text-right tabular-nums text-secondary">{formatCents(s.unit_price_cents)}{s.typed && <span className="block text-[11px]">{s.typed === 'every' ? 'typed, for every farm' : 'typed, for this farm'}</span>}</td>
                          <td className="py-1 text-right tabular-nums text-nav-dark">{formatCents(s.amount_cents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      <ConfirmModal
        open={leftOff !== null}
        onClose={() => setLeftOff(null)}
        onConfirm={saveWithoutLeftOff}
        title="Save without billing all of this job?"
        message={`${leftOff?.said ?? ''} If it should be billed, go back and add it to this split. If you save anyway, your name and what was left off are kept with the save.`}
        confirmLabel="Save anyway"
        cancelLabel="Go back"
        variant="warning"
      />

      <ConfirmModal
        open={showPostConfirm}
        onClose={() => setShowPostConfirm(false)}
        onConfirm={handlePost}
        title="Post this split invoice group?"
        message={postWarning
          ? `${postWarning}\n\nPosting freezes the per-line split and each customer's invoice. This cannot be edited afterward without unposting. Post anyway?`
          : "Posting freezes the per-line split and each customer's invoice. This cannot be edited afterward without unposting."}
        confirmLabel="Post"
        variant={postWarning ? 'danger' : 'info'}
        icon={Send}
        loading={posting}
      />
    </div>
  );
}
