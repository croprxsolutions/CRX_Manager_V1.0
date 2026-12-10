// What the mixer edits before confirming or correcting a load, and how it becomes the database request.
// The database derives each product's source (CRX stock or Customer) from the job line it names, so a planned
// product must keep its line id; a product picked in place of a planned one is a substitute for that line.
import type { FieldLoad, LoadInputRequest, MixInput, MixableJob, RecipeLine, Choice, LeftoverDisposition } from './mixerTabletApi';

export interface DraftInput {
  key: string;
  product_id: string;
  product_name: string;
  amount: string;
  unit: string;
  job_id: string | null;
  job_chemical_id: string | null;
  substitute_for: string | null;
  rate_per_acre: number | null;
  rate_unit: string | null;
  warehouse_id: string;
  source_label: string | null;
  /** The line's own product and source, so a substitute can be undone. */
  planned_product_id: string | null;
  planned_source_label: string | null;
  /** The plan, shown beside the amount box: "Plan: 0.25 gal/ac × 40 ac = 10 gal". The box itself starts blank. */
  plan_hint: string | null;
}

let nextKey = 0;
const newKey = () => `input-${nextKey++}`;

/** A per-acre unit ("fl oz/ac", "gal per acre", "GPA") as the tank-total unit the database wants ("fl oz", "gal"). */
export function tankUnit(rateUnit: string | null): string {
  const unit = (rateUnit ?? '').trim();
  if (/^gpa$/i.test(unit)) return 'gal';
  return unit.replace(/\s*(\/|\bper\b)\s*(ac|acre|acres|a)\.?$/i, '').trim();
}

/** Rounds a plan amount to 4 significant digits for reading: a small dose never shows as 0 (Luna r2 MED 3). */
export const readable = (value: number) => String(Number(value.toPrecision(4)));

/** The plan's tank total for some acres, as "1280 fl oz"; null when the rate, unit or acres are missing. */
export function planTotal(rate: number | null, rateUnit: string | null, acres: number): string | null {
  if (rate == null || !rateUnit || !(acres > 0)) return null;
  return `${readable(rate * acres)} ${tankUnit(rateUnit)}`;
}

/**
 * The plan for one product on this job, as a hint only. Amount boxes start blank and the mixer types what really went
 * in (Mason, 2026-12-06, mt-c): a suggested amount cannot know the carried-in solution's chemicals, a product the crew
 * removed, or a part tank, so it could take the wrong stock.
 */
function planHint(rate: number | null, rateUnit: string | null, acres: number): string | null {
  const total = planTotal(rate, rateUnit, acres);
  return total && `Plan: ${rate} ${rateUnit} × ${readable(acres)} ac = ${total}`;
}

function warehouseIdFor(name: string | null, warehouses: Choice[]): string {
  // A planned warehouse that is no longer active is left blank for the mixer to pick, never swapped for Main (Sol r1 MED).
  const wanted = (name ?? '').trim().toLowerCase() || 'main warehouse';
  return warehouses.find((w) => w.name.trim().toLowerCase() === wanted)?.id ?? '';
}

/** A job's planned lines as tank rows: amounts blank, the plan for its acres left shown as a hint. */
export function draftFromRecipe(lines: RecipeLine[], acres: number, warehouses: Choice[]): DraftInput[] {
  return lines.map((line) => ({
    key: newKey(),
    product_id: line.product_id,
    product_name: line.product_name,
    amount: '',
    unit: tankUnit(line.rate_unit),
    job_id: line.job_id,
    job_chemical_id: line.id,
    substitute_for: null,
    rate_per_acre: line.rate_per_acre,
    rate_unit: line.rate_unit,
    warehouse_id: warehouseIdFor(line.warehouse, warehouses),
    source_label: line.customer_supplied ? '(customer)' : line.source_label,
    planned_product_id: line.product_id,
    planned_source_label: line.customer_supplied ? '(customer)' : line.source_label,
    plan_hint: planHint(line.rate_per_acre, line.rate_unit, acres),
  }));
}

/**
 * Rows from saved load inputs, keeping each row's job line. For a correction (no `next`) the amounts are the saved
 * ones. For the next tank (`next`) the amounts start blank with the plan as a hint; inputs of other jobs are left out,
 * a product added off the plan stays in, and one corrected to 0 (taken out of the mix) stays out (Sol r3 HIGH 2).
 */
export function draftFromInputs(inputs: MixInput[], warehouses: Choice[], next?: { jobId: string; acres: number; offPlan: boolean }): DraftInput[] {
  return inputs
    .filter((input) => !next || ((input.originating_job_id == null ? next.offPlan : input.originating_job_id === next.jobId) && input.amount > 0))
    .map((input) => {
      const planUnit = input.rate_per_acre != null && input.rate_unit != null;
      return {
      key: newKey(),
      product_id: input.product_id,
      product_name: input.product_name,
      amount: next ? '' : String(input.amount),
      unit: next && planUnit ? tankUnit(input.rate_unit) : input.unit,
      job_id: input.originating_job_id ?? null,
      job_chemical_id: input.substitute_for ? null : input.originating_job_chemical_id ?? null,
      substitute_for: input.substitute_for ?? null,
      rate_per_acre: input.rate_per_acre,
      rate_unit: input.rate_unit,
      warehouse_id: input.warehouse_id ?? warehouseIdFor(input.warehouse, warehouses),
      source_label: input.customer_supplied ? '(customer)' : input.source_label,
      // A substitute's planned product is not in the saved input; undoing it means removing the row.
      planned_product_id: input.substitute_for ? null : input.product_id,
      planned_source_label: input.substitute_for ? null : (input.customer_supplied ? '(customer)' : input.source_label),
      plan_hint: next ? planHint(input.rate_per_acre, input.rate_unit, next.acres) : null,
      };
    });
}

/** The current revision's inputs of a load (the contents the next correction starts from). */
export function currentInputs(load: FieldLoad): MixInput[] {
  return load.revisions.find((r) => r.revision_id === load.current_revision_id)?.inputs ?? [];
}

/**
 * The first proposal for a tank: each job's planned lines when the caller can read them; otherwise the job's last
 * load (a mixer not on the job cannot read its plan, and the last load carries the same line ids). Jobs with neither
 * are named in `noPlan`.
 */
export function proposeRows(jobs: MixableJob[], recipe: RecipeLine[] | null, warehouses: Choice[]): { rows: DraftInput[]; noPlan: string[]; changedPlan: string[] } {
  const rows: DraftInput[] = [];
  const noPlan: string[] = [];
  const changedPlan: string[] = [];
  const sharedLoads = new Set<string>();
  for (const job of jobs) {
    // The last confirmed mix wins over the original plan, so a substitute the crew switched to carries on (Sol r2
    // HIGH 6); the plan is only for a job's first load.
    // null: the plan could not be read, so the last tank is followed as it is (an empty plan is read, and reconciled).
    const lines = (recipe ?? []).filter((line) => line.job_id === job.job_id);
    const last = job.rig_last_load;
    const lastInputs = last ? currentInputs(last) : [];
    // Off-plan products of a load shared by several picked jobs are listed once, not once per job (Luna r6 MED 3).
    const offPlan = last != null && !sharedLoads.has(last.load_id);
    if (last) sharedLoads.add(last.load_id);
    const fromLast = draftFromInputs(lastInputs, warehouses, { jobId: job.job_id, acres: job.acres_left, offPlan })
      .map((row) => withCurrentLine(withPlannedProduct(row, lines), lines, job.acres_left, warehouses));
    // A job with a last load follows it, even when the crew took every product out or used only off-plan products; the
    // plan is for a first load only (Luna r6 MED 2, Codex App P2).
    if (last) {
      const repeat = recipe ? withReplacedLines(fromLast, lastInputs, lines, job.acres_left, warehouses) : { rows: fromLast, unmatched: false };
      rows.push(...repeat.rows);
      if (repeat.unmatched) changedPlan.push(job.job_number);
    }
    else if (lines.length > 0) rows.push(...draftFromRecipe(lines, job.acres_left, warehouses));
    else noPlan.push(job.job_number);
  }
  return { rows, noPlan, changedPlan };
}

/**
 * An office supplier or product change gives a line a new id (save_job), so the last tank's row for the old id would be
 * refused on Confirm, every time. When the plan is readable, a row naming a line the plan no longer has is replaced by
 * a plan line for the same product the last tank never named (a supplier change). Only that line comes in: a product
 * the crew took out or removed stays out (Codex App P2 on #3331 and #3353). A gone line with no same-product
 * replacement (the office changed the product) is dropped and reported as `unmatched`, so the mixer checks the recipe; an
 * emptied plan drops every planned row the same way (Codex App P2).
 */
function withReplacedLines(rows: DraftInput[], lastInputs: MixInput[], lines: RecipeLine[], acres: number, warehouses: Choice[]): { rows: DraftInput[]; unmatched: boolean } {
  const current = new Set(lines.map((line) => line.id));
  const named = new Set(lastInputs.flatMap((input) => [input.originating_job_chemical_id, input.substitute_for]));
  const unnamed = lines.filter((line) => !named.has(line.id));
  let unmatched = false;
  const result = rows.flatMap((row) => {
    const lineId = row.job_chemical_id ?? row.substitute_for;
    if (!lineId || current.has(lineId)) return [row];
    const index = row.planned_product_id ? unnamed.findIndex((line) => line.product_id === row.planned_product_id) : -1;
    if (index < 0) { unmatched = true; return []; }
    return draftFromRecipe(unnamed.splice(index, 1), acres, warehouses);
  });
  return { rows: result, unmatched };
}

/**
 * A substitute carried over from the last tank remembers its planned line's own product and source, so picking the
 * planned product again (say the customer's product has arrived) restores the line, not a CRX substitute (Sol r3 HIGH 3).
 */
export function withPlannedProduct(row: DraftInput, lines: RecipeLine[]): DraftInput {
  const line = row.substitute_for ? lines.find((l) => l.id === row.substitute_for) : undefined;
  return line ? { ...row, planned_product_id: line.product_id, planned_source_label: line.customer_supplied ? '(customer)' : line.source_label } : row;
}

/**
 * A row from the last tank that still names a planned line takes that line's current rate and warehouse: an office
 * save keeps the line id through a rate or warehouse edit (lane A), so the last tank's values would show the old plan
 * and take stock from the old warehouse (Sol on #3353).
 */
function withCurrentLine(row: DraftInput, lines: RecipeLine[], acres: number, warehouses: Choice[]): DraftInput {
  const line = row.job_chemical_id ? lines.find((l) => l.id === row.job_chemical_id) : undefined;
  if (!line) return row;
  const planUnit = line.rate_per_acre != null && line.rate_unit != null;
  return {
    ...row,
    rate_per_acre: line.rate_per_acre,
    rate_unit: line.rate_unit,
    unit: planUnit ? tankUnit(line.rate_unit) : row.unit,
    warehouse_id: warehouseIdFor(line.warehouse, warehouses),
    plan_hint: planHint(line.rate_per_acre, line.rate_unit, acres),
  };
}

/**
 * Rows that are unsafe without the job's plan: a substitute from the last tank does not know its planned product, so
 * picking the customer's own product again would be sent as a CRX substitute (Codex App P2 on #3202).
 */
export function needsPlan(rows: DraftInput[]): boolean {
  return rows.some((row) => row.substitute_for != null && row.planned_product_id == null);
}

/** An empty row for a product nobody planned; it is CRX stock. */
export function unplannedInput(warehouses: Choice[]): DraftInput {
  return {
    key: newKey(), product_id: '', product_name: '', amount: '', unit: '', job_id: null, job_chemical_id: null,
    substitute_for: null, rate_per_acre: null, rate_unit: null, warehouse_id: warehouseIdFor(null, warehouses), source_label: null,
    planned_product_id: null, planned_source_label: null, plan_hint: null,
  };
}

/**
 * Picking another product on a planned row makes it a substitute for that row's line (CRX stock, flagged for the
 * office); picking the planned product again puts the line back, with its own source.
 */
export function changeProduct(row: DraftInput, product: Choice): DraftInput {
  const line = row.job_chemical_id ?? row.substitute_for;
  if (!line) return { ...row, product_id: product.id, product_name: product.name };
  if (product.id === row.planned_product_id) {
    return { ...row, product_id: product.id, product_name: product.name, job_chemical_id: line, substitute_for: null, source_label: row.planned_source_label };
  }
  return { ...row, product_id: product.id, product_name: product.name, job_chemical_id: null, substitute_for: line, source_label: null };
}

/** Problems a person can fix before sending; the database checks everything again. Empty when ready. */
export function draftProblems(rows: DraftInput[], allowZero: boolean): string[] {
  const problems: string[] = [];
  if (rows.length === 0) problems.push('Add at least one product.');
  rows.forEach((row, index) => {
    const label = row.product_name || `Row ${index + 1}`;
    const amount = Number(row.amount);
    if (!row.product_id) problems.push(`${label}: pick a product.`);
    if (row.amount.trim() === '' || !Number.isFinite(amount) || amount < 0 || (!allowZero && amount === 0)) {
      problems.push(`${label}: enter the amount put in the tank${allowZero ? '' : ' (more than 0)'}.`);
    }
    if (!row.unit.trim()) problems.push(`${label}: enter the unit (for example gal or fl oz).`);
    else if (/\/|\bper\b|gpa$/i.test(row.unit.trim())) problems.push(`${label}: enter the tank total unit, not a per-acre rate.`);
    if (!row.warehouse_id) problems.push(`${label}: pick the warehouse it came from.`);
  });
  return problems;
}

export function toRequest(rows: DraftInput[]): LoadInputRequest[] {
  return rows.map((row) => {
    const input: LoadInputRequest = { product_id: row.product_id, amount: Number(row.amount), unit: row.unit.trim(), warehouse_id: row.warehouse_id };
    if (row.job_id) input.job_id = row.job_id;
    if (row.job_chemical_id) input.job_chemical_id = row.job_chemical_id;
    if (row.substitute_for) input.substitute_for = row.substitute_for;
    if (row.rate_per_acre != null) input.rate_per_acre = row.rate_per_acre;
    if (row.rate_unit) input.rate_unit = row.rate_unit;
    return input;
  });
}

export interface LeftoverChoice { disposition: LeftoverDisposition; gallons: number }

/** Leftover as the database wants it: ran dry and none are 0 gallons; carried and to tote need gallons above 0. */
export function leftoverProblem(disposition: LeftoverDisposition | '', gallonsText: string): string | null {
  if (!disposition) return 'Pick what happened to the leftover.';
  if (disposition === 'ran_dry' || disposition === 'none') return null;
  const gallons = Number(gallonsText);
  return gallonsText.trim() !== '' && Number.isFinite(gallons) && gallons > 0 ? null : 'Enter how many gallons were left.';
}

export function leftoverGallons(disposition: LeftoverDisposition, gallonsText: string): number {
  return disposition === 'ran_dry' || disposition === 'none' ? 0 : Number(gallonsText);
}

export const LEFTOVER_LABELS: Record<LeftoverDisposition, string> = {
  ran_dry: 'Ran dry',
  carried: 'Carried to next load',
  to_tote: 'To a tote',
  none: 'None (dry load)',
};
