// Shapes and pure wording helpers for the office's planned-vs-actual, correction and ready-to-bill panels. The numbers and
// every rule come from get_field_job_usage (field_25_lite_usage_and_corrections); nothing here works out an amount to bill.
import { BUSINESS_TIMEZONE } from '../../lib/dateUtils';
import type { FieldJobBillableLine } from '../../types';
import type { LeftoverDisposition } from '../field-app/mixerTabletApi';

export type DecisionChoice = 'planned' | 'actual' | 'typed';
type FlagReason = 'planned_unknown' | 'actual_unknown' | 'not_planned' | 'off_plan';

export interface UsageProduct {
  product_id: string; product_name: string; customer_supplied: boolean; unit: string | null;
  /** The job's rate × the acres sprayed; null when the recipe line cannot be converted. */
  planned: number | null;
  /** This job's share of what its tanks used, by acres; reference only. */
  actual: number | null;
  difference_percent: number | null;
  flagged: boolean; flag_reason: FlagReason | null;
  decision: {
    choice: DecisionChoice; quantity: number; reason: string | null; decided_by_name: string | null; decided_at: string;
    /** false once the amounts moved after the decision: the product needs a new one. */
    current: boolean;
  } | null;
  /** What the job bills; null while a flagged product waits for a decision. */
  billable: number | null;
  has_price: boolean; zero_price_confirmed: boolean;
  /** What the office was looking at; a write that names an older state is refused. */
  state: string;
}

export interface UsageTank {
  load_id: string; confirmed_at: string; vehicle_id: string | null; mixed_by_name: string | null;
  finished_gallons: number; carried_in_gallons: number | null; leftover_gallons: number | null; leftover_disposition: LeftoverDisposition | null;
  contents: { product_id: string; customer_supplied: boolean; used: number | null }[];
  acres_by_job: { job_id: string; job_number: string; acres: number }[];
}

export interface UsageFlag { code: string; load_id: string | null; product_id: string | null; percent: number | null }

export interface UsageCorrection {
  id: string; reason: string; had_invoice: boolean; opened_by_name: string | null; opened_at: string; closed_at: string | null;
  billable_before: FieldJobBillableLine[]; billable_after: FieldJobBillableLine[] | null; usage_changed: boolean;
}

export interface LabelOver {
  record_id: string; product_id: string; product_name: string; rate: number; max_rate: number; max_rate_unit: string | null; state: string; covered: boolean;
}

/**
 * One pass and product sprayed from a tank flagged TANK_UNACCOUNTED (20270504220000): what the spray record counts, and what it would be
 * if the whole tank, less its leftover, went on the acres sprayed. For the office to look into; nothing is filed or billed from it.
 */
export interface TankRate {
  load_id: string; record_id: string; product_id: string; product_name: string;
  /** The record's rate for the pass over every tank it used, and the part it counts from this tank. */
  record_rate: number; tank_rate: number; whole_tank_rate: number; rate_unit: string | null;
  /** The last two in the label maximum's unit; null without a maximum or when the units cannot be compared. */
  label_rate: number | null; label_whole_tank_rate: number | null; max_rate: number | null; max_rate_unit: string | null;
  /** The pass is not over the label maximum as recorded, but would be at the higher rate. */
  over_only_if_whole: boolean;
}

export interface ReadyReason {
  code: string; product_id?: string | null; product_name?: string | null; why?: string[];
  service_name?: string | null; field_id?: string | null; field_name?: string | null;
}

export interface FieldJobUsage {
  job_id: string; status: string; invoiced: boolean;
  products: UsageProduct[];
  fields: { field_id: string; field_name: string | null; product_id: string; customer_supplied: boolean; planned: number | null; actual: number | null }[];
  tanks: UsageTank[];
  flags: UsageFlag[];
  label_notes: { id: string; product_id: string; note: string; created_by_name: string | null; created_at: string }[];
  label_over: LabelOver[];
  /** Missing when the database is older than this screen: then only the tank's own message shows. */
  tank_rates?: TankRate[];
  label_unchecked: { record_id: string; product_id: string; product_name: string; max_rate: number; max_rate_unit: string | null }[];
  corrections: UsageCorrection[];
  open_correction_id: string | null;
  ready_reasons: ReadyReason[];
}

/** Amounts are saved to at most 4 decimals; a smaller amount says so instead of reading as none. */
export function quantity(value: number | null | undefined, unit: string | null | undefined, decimals = 4): string {
  if (value === null || value === undefined) return 'Unknown';
  const number = Number(value);
  const text = decimals === 4 && number !== 0 && Math.abs(number) < 0.0001
    ? 'under 0.0001'
    : number.toLocaleString('en-US', { maximumFractionDigits: decimals });
  return unit ? `${text} ${unit}` : text;
}

/** A rate is always per acre; some products save the unit as "pt/ac", others as plain "gal". */
export const perAcre = (value: number | null, unit: string | null, decimals?: number) =>
  `${quantity(value, unit, decimals)}${/\/|per\b/i.test(unit ?? '') ? '' : ' per acre'}`;

export const when = (timestamp: string) => new Date(timestamp).toLocaleString('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: BUSINESS_TIMEZONE,
});

export const productKey = (p: { product_id: string; customer_supplied: boolean }) => `${p.product_id}:${p.customer_supplied}`;

const signed = (percent: number) => `${percent > 0 ? '+' : ''}${percent.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;

/** The difference in words, so a flag never depends on its colour. */
export function differenceText(p: UsageProduct): string {
  if (p.planned === null) return 'Plan amount unknown';
  if (p.actual === null) return 'Tank amount unknown';
  if (p.difference_percent !== null) return signed(p.difference_percent);
  return Number(p.actual) > 0 ? 'Not on the plan' : 'None';
}

const CHOICE_TEXT: Record<DecisionChoice, string> = { planned: 'Planned amount', actual: 'Amount from the tanks', typed: 'Typed amount' };
export const decisionText = (d: NonNullable<UsageProduct['decision']>) =>
  `${CHOICE_TEXT[d.choice]}, ${d.decided_by_name ?? 'office'}, ${when(d.decided_at)}${d.reason ? `: ${d.reason}` : ''}`;

const PRICE_WHY: Record<string, string> = {
  job_unit: "the job's price cannot be turned into whole cents in the unit it is stocked in",
  two_job_prices: 'the job lists it at two prices',
  customer_changed: "the job's customer was changed after it was priced",
  quote: 'the customer was quoted a different price',
  free_lapsed: 'its $0 was given for a different amount, and it has a price',
};

export function readyReasonText({ code, product_name, why, service_name, field_name }: ReadyReason): string {
  const product = product_name ?? 'A product';
  switch (code) {
    case 'ALREADY_INVOICED': return 'This job is already on an invoice.';
    case 'NOT_CLOSED': return 'The job is not closed yet.';
    case 'ENDED_UNSPRAYED': return 'Nothing was sprayed, so there is nothing to bill.';
    case 'CORRECTION_OPEN': return 'A correction is open. Finish it first.';
    case 'DECISION_NEEDED': return `${product}: choose the amount to bill.`;
    case 'ZERO_PRICE': return `${product}: no price. Confirm that it is free of charge.`;
    case 'PRICE_PICK_NEEDED': return `${product}: its price has to be chosen, because ${(why ?? []).map((w) => PRICE_WHY[w]).filter(Boolean).join('; ') || 'it is not settled'}.`;
    case 'UNIT_CHANGED': return `${product}: its stock unit is not the one its price and tank amounts were recorded in. Put the unit back on the product, or correct the tank that differs.`;
    case 'COST_MISSING': return `${product}: its cost in the catalog is missing or is not whole cents. It has to be fixed on the product first.`;
    case 'SERVICE_RATE_NEEDED': return `${service_name ?? 'The application'}: its rate per acre has to be set.`;
    case 'FIELD_PAYER_MISSING': return `${field_name || 'A sprayed field'}: nobody is set to pay for it. Set who pays on the field.`;
    case 'AMOUNT_NOT_SETTLED': return `${product}: its amount is unknown, or too large for an invoice line. Check the amount chosen for it, its rate and its tanks.`;
    case 'NOTHING_TO_BILL': return 'Nothing to bill: everything on this job is $0.';
    default: return `Not ready (${code.toLowerCase().replaceAll('_', ' ')}).`;
  }
}

/** One tank flag as a sentence. None of these stops the job from closing or billing. */
export function tankFlagText({ code, percent }: UsageFlag): string {
  switch (code) {
    case 'TANK_UNACCOUNTED': return `${percent === null ? 'Some' : `${Number(percent).toLocaleString('en-US')}%`} of this tank was neither sprayed nor recorded as left over.`;
    case 'TANK_NO_ACRES': return 'Product was used from this tank, but no pass sprayed it.';
    case 'CARRY_NOT_TAKEN': return 'The leftover was marked carried to the next tank, but no tank took it.';
    case 'SHARED_TANK_OPEN': return 'Another job on this tank is still open, so the amounts here can still change.';
    default: return `Check this tank (${code.toLowerCase().replaceAll('_', ' ')}).`;
  }
}

const wholeTank = (usage: FieldJobUsage, loadId: string) =>
  (Number(usage.tanks.find((tank) => tank.load_id === loadId)?.leftover_gallons ?? 0) > 0 ? 'everything but the leftover' : 'the whole tank');

const passName = (number: number) => (number > 0 ? `pass ${number}` : 'a pass not on this screen yet (press Refresh)');

/** "Weedout, pass 1: the spray record says 0.13 gal per acre. If the whole tank went on its acres it was 0.2." */
export function tankRateText(usage: FieldJobUsage, r: TankRate, passNumber: number): string {
  const unit = r.rate_unit;
  // Two very small rates that would read the same show more decimals.
  const digits = quantity(r.tank_rate, unit) === quantity(r.whole_tank_rate, unit) ? 10 : undefined;
  const same = quantity(r.record_rate, unit, digits) === quantity(r.tank_rate, unit, digits);
  // Before the job is closed nothing is filed, and while a correction is open the filed record still holds the old numbers.
  const filed = usage.open_correction_id === null && (usage.status === 'completed' || usage.status === 'invoiced');
  const source = filed ? 'the spray record says' : 'as entered now, the pass comes to';
  // A pass that used another tank too: the record has one rate for the pass, so say which part of it is this tank's.
  const says = `${r.product_name}, ${passName(passNumber)}: ${source} ${perAcre(r.record_rate, unit, digits)}${same ? '' : ` over all its tanks, with ${perAcre(r.tank_rate, unit, digits)} from this one`}.`;
  const higher = `If ${wholeTank(usage, r.load_id)} went on its acres it was ${quantity(r.whole_tank_rate, null, digits)}.`;
  if (!r.over_only_if_whole) return `${says} ${higher}`;
  // The rate is repeated when the label uses another unit, or when both numbers would read the same.
  const equal = quantity(r.label_whole_tank_rate, null) === quantity(r.max_rate, null);
  const plain = unit === r.max_rate_unit && !equal;
  const decimals = equal ? 10 : undefined;
  return `${says} ${higher} That would be ${plain ? '' : `${perAcre(r.label_whole_tank_rate, r.max_rate_unit, decimals)}, `}over the label maximum of ${perAcre(r.max_rate, r.max_rate_unit, decimals)}.`;
}

/** One product's passes that only the higher rate puts over the label maximum: each pass once, at its highest. */
export function labelIfWholeText(usage: FieldJobUsage, rows: TankRate[], passNumber: (recordId: string) => number): string {
  const { max_rate: max, max_rate_unit: unit } = rows[0];
  const decimals = rows.some((r) => [max, r.label_rate].some((x) => quantity(x, unit) === quantity(r.label_whole_tank_rate, unit))) ? 10 : undefined;
  const passes = rows.map((r) => `${passName(passNumber(r.record_id))} at ${perAcre(r.label_rate, unit, decimals)}, or ${quantity(r.label_whole_tank_rate, null, decimals)} if ${wholeTank(usage, r.load_id)} went on its acres`);
  // Also a lower tank of the same pass that the list leaves out: its number can still pass this one.
  const told = new Set(rows.map((r) => `${r.record_id}:${r.product_id}`));
  const tanks = [...rows, ...(usage.tank_rates ?? []).filter((r) => r.over_only_if_whole && told.has(`${r.record_id}:${r.product_id}`))];
  const shared = tanks.some((r) => usage.flags.some((flag) => flag.code === 'SHARED_TANK_OPEN' && flag.load_id === r.load_id));
  return `Label maximum ${perAcre(max, unit, decimals)}. From the tank not accounted for: ${passes.join('; ')}. ${shared ? 'Another job on this tank is still open, so this can still change. ' : ''}Check the gallons per acre.`;
}

/** The passes only the higher rate puts over the label, by product; of two such tanks in one pass, the higher one. */
export function overOnlyIfWhole(usage: FieldJobUsage): TankRate[] {
  const highest = new Map<string, TankRate>();
  for (const r of usage.tank_rates ?? []) {
    const key = `${r.record_id}:${r.product_id}`;
    const known = highest.get(key);
    if (r.over_only_if_whole && (!known || Number(r.label_whole_tank_rate) > Number(known.label_whole_tank_rate))) highest.set(key, r);
  }
  return [...highest.values()];
}

/** The typed amount's problem, or null. The database takes zero or more with at most 4 decimals. */
export function typedQuantityProblem(text: string): string | null {
  if (text.trim() === '') return 'Enter the amount to bill.';
  return /^\d{1,12}(\.\d{1,4})?$|^\.\d{1,4}$/.test(text.trim()) ? null : 'Enter a number, zero or more, with at most 4 decimals.';
}

/** Products whose billed amount a finished correction changed, as "Weedout 10 gal → 12 gal". */
export function billableChanges(c: UsageCorrection): string[] {
  const after = new Map((c.billable_after ?? []).map((line) => [line.product_id, line]));
  const before = new Map(c.billable_before.map((line) => [line.product_id, line]));
  const amount = (line: FieldJobBillableLine | undefined) => (line ? (line.billable === null ? 'not decided' : quantity(line.billable, line.unit)) : 'none');
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => {
    const [was, now] = [before.get(id), after.get(id)];
    const name = (now ?? was)?.product_name;
    // Its $0 price can be confirmed, or lapse or be replaced, with or without a new amount. While the amount is not decided the
    // $0 only waits, and at an amount of 0 nothing bills, so it is not named. Corrections from before this was kept do not say.
    const free = !now || !Number(now.billable) ? ''
      : now.zero_price_confirmed && !(was ? was.zero_price_confirmed ?? true : false) ? ', now no charge'
      : was?.zero_price_confirmed && now.zero_price_confirmed === false ? ', its $0 price no longer applies' : '';
    if (amount(was) !== amount(now)) return [`${name} ${amount(was)} → ${amount(now)}${free}`];
    if (free) return [`${name} ${amount(now)}${free}`];
    // Two amounts that read the same at 4 decimals can still differ.
    return Math.abs(Number(was?.billable ?? 0) - Number(now?.billable ?? 0)) > 1e-9 ? [`${name} ${amount(now)}, changed by under 0.0001`] : [];
  });
}

/** A job ended unsprayed from the field has no spray record to correct; one a correction emptied may be corrected again. */
const hasRecordToCorrect = (usage: FieldJobUsage) =>
  usage.corrections.length > 0 || !usage.ready_reasons.some((r) => r.code === 'ENDED_UNSPRAYED');

const NO_USAGE_RIGHTS = { closed: false, correcting: false, decide: false, note: false, startCorrection: false, finishCorrection: false, passCorrectionId: null };

/** What the person on screen may do; the database checks the same rules again on every write. */
export function usageRights(usage: FieldJobUsage | null, status: string, isAdmin: boolean) {
  const open = status === 'scheduled' || status === 'in_progress';
  // Work and usage are two reads: while they disagree about the job's status, only the plain review is offered.
  if (usage?.status !== status) return { ...NO_USAGE_RIGHTS, open, editPasses: open };
  const closed = status === 'completed' || status === 'invoiced';
  const allowed = isAdmin || !usage.invoiced;
  const correcting = closed && usage.open_correction_id !== null;
  return {
    open, closed, correcting,
    editPasses: open || (correcting && allowed),
    decide: closed && allowed && (!usage.invoiced || correcting),
    note: allowed && (open || correcting),
    startCorrection: closed && allowed && !correcting && hasRecordToCorrect(usage),
    finishCorrection: correcting && allowed,
    /** The open correction in which this person may change and add passes. */
    passCorrectionId: correcting && allowed ? usage.open_correction_id : null,
  };
}
