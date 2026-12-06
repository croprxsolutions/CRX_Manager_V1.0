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
}

let nextKey = 0;
const newKey = () => `input-${nextKey++}`;

/** A per-acre unit ("fl oz/ac", "gal per acre", "GPA") as the tank-total unit the database wants ("fl oz", "gal"). */
export function tankUnit(rateUnit: string | null): string {
  const unit = (rateUnit ?? '').trim();
  if (/^gpa$/i.test(unit)) return 'gal';
  return unit.replace(/\s*(\/|\bper\b)\s*(ac|acre|acres|a)\.?$/i, '').trim();
}

/** Rounds a proposed amount to 4 significant digits: readable, and a small dose never rounds to 0 (Luna r2 MED 3). */
const proposed = (value: number) => String(Number(value.toPrecision(4)));

function warehouseIdFor(name: string | null, warehouses: Choice[]): string {
  // A planned warehouse that is no longer active is left blank for the mixer to pick, never swapped for Main (Sol r1 MED).
  const wanted = (name ?? '').trim().toLowerCase() || 'main warehouse';
  return warehouses.find((w) => w.name.trim().toLowerCase() === wanted)?.id ?? '';
}

/** The proposal from each job's planned lines, sized to the acres this tank covers. */
export function draftFromRecipe(lines: RecipeLine[], acres: number, warehouses: Choice[]): DraftInput[] {
  return lines.map((line) => ({
    key: newKey(),
    product_id: line.product_id,
    product_name: line.product_name,
    amount: line.rate_per_acre != null && acres > 0 ? proposed(line.rate_per_acre * acres) : '',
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
  }));
}

/** Rows from saved load inputs (a job's last load, or the load being corrected), keeping each row's job line. */
export function draftFromInputs(inputs: MixInput[], warehouses: Choice[], jobIds?: string[], acres?: number): DraftInput[] {
  return inputs
    .filter((input) => !jobIds || (input.originating_job_id != null && jobIds.includes(input.originating_job_id)))
    .map((input) => {
      // Sized from the rate only when the rate has a unit; the amount then takes the rate's tank unit, not the old one.
      const sized = acres != null && acres > 0 && input.rate_per_acre != null && input.rate_unit != null;
      return {
      key: newKey(),
      product_id: input.product_id,
      product_name: input.product_name,
      amount: sized ? proposed(input.rate_per_acre! * acres!) : String(input.amount),
      unit: sized ? tankUnit(input.rate_unit) : input.unit,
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
      };
    });
}

/**
 * Re-sizes rows with a per-acre rate to the acres this tank covers. On a shared tank each job's rows get that job's
 * share of the tank acres (by acres left; equal shares when none are left), never the whole tank's acres.
 * Rows typed without a rate or a job stay as typed.
 */
export function resizeRows(rows: DraftInput[], tankAcres: number, jobs: { job_id: string; acres_left: number }[]): DraftInput[] {
  if (!(tankAcres > 0) || jobs.length === 0) return rows;
  const totalLeft = jobs.reduce((sum, job) => sum + Math.max(job.acres_left, 0), 0);
  const share = new Map(jobs.map((job) => [job.job_id,
    totalLeft > 0 ? tankAcres * Math.max(job.acres_left, 0) / totalLeft : tankAcres / jobs.length]));
  return rows.map((row) => {
    const acres = row.job_id ? share.get(row.job_id) : undefined;
    return row.rate_per_acre != null && row.rate_unit && acres != null
      ? { ...row, amount: proposed(row.rate_per_acre * acres), unit: tankUnit(row.rate_unit) }
      : row;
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
export function proposeRows(jobs: MixableJob[], recipe: RecipeLine[], warehouses: Choice[]): { rows: DraftInput[]; noPlan: string[] } {
  const rows: DraftInput[] = [];
  const noPlan: string[] = [];
  for (const job of jobs) {
    // The last confirmed mix wins over the original plan, so a substitute the crew switched to carries on (Sol r2
    // HIGH 6); the plan is only for a job's first load.
    const fromLast = job.rig_last_load
      ? draftFromInputs(currentInputs(job.rig_last_load), warehouses, [job.job_id], job.acres_left)
      : [];
    const lines = recipe.filter((line) => line.job_id === job.job_id);
    if (fromLast.length > 0) rows.push(...fromLast);
    else if (lines.length > 0) rows.push(...draftFromRecipe(lines, job.acres_left, warehouses));
    else noPlan.push(job.job_number);
  }
  return { rows, noPlan };
}

/** An empty row for a product nobody planned; it is CRX stock. */
export function unplannedInput(warehouses: Choice[]): DraftInput {
  return {
    key: newKey(), product_id: '', product_name: '', amount: '', unit: '', job_id: null, job_chemical_id: null,
    substitute_for: null, rate_per_acre: null, rate_unit: null, warehouse_id: warehouseIdFor(null, warehouses), source_label: null,
    planned_product_id: null, planned_source_label: null,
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
