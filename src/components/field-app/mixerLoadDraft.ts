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
  /** The planned line's own warehouse, put back with its product when a substitute is undone (mr-e). */
  planned_warehouse_id: string | null;
  /** On a substitute: the planned product it stands for, by name, once the plan has been read. */
  planned_product_name?: string;
  /** The plan, shown beside the amount box: "Plan: 0.25 gal/ac × 40 ac = 10 gal". The box itself starts blank. */
  plan_hint: string | null;
  /** Put on in a correction: from its planned line's button, which fixes its product, or as one nobody planned. */
  added?: 'planned' | 'unplanned';
  /** In a correction, the saved row this one started as, so the database keeps its line, supplier and warehouse. */
  saved?: SavedRow;
  /** In a correction, the warehouse this row had while it held its saved product, for when that product comes back. */
  saved_product_warehouse_id?: string;
}

/** What says whose a row's product is: its job, line, supplier and rate. */
type Source = Pick<DraftInput, 'product_id' | 'product_name' | 'job_id' | 'job_chemical_id' | 'substitute_for' | 'rate_per_acre' | 'rate_unit' | 'source_label'>;
type SavedRow = Source & { input_id?: string; warehouse_id: string; warehouse: string | null };

let nextKey = 0;
const newKey = () => `input-${nextKey++}`;

/** A per-acre unit ("fl oz/ac", "gal per acre", "GPA") as the tank-total unit the database wants ("fl oz", "gal"). */
export function tankUnit(rateUnit: string | null): string {
  const unit = (rateUnit ?? '').trim();
  if (/^gpa$/i.test(unit)) return 'gal';
  return unit.replace(/\s*(\/|\bper\b)\s*(ac|acre|acres|a)\.?$/i, '').trim();
}

/** A per-acre rate in words. The office often saves a bare unit ("Gal"); the rate is still per acre, so say so (Sol r1 LOW). */
export const perAcre = (rate: number, unit: string) => `${rate} ${unit}${tankUnit(unit) === unit && !/^gpa$/i.test(unit) ? '/ac' : ''}`;

/** Rounds a plan amount to 4 significant digits for reading: a small dose never shows as 0 (Luna r2 MED 3). */
const readable = (value: number) => String(Number(value.toPrecision(4)));

/** Acres as the office typed them, to the hundredth: readable() would show 141.15 as 141.2. A sliver never reads as 0. */
export const acresText = (value: number) => (value > 0 && value < 0.01 ? readable(value) : String(Math.round(value * 100) / 100));

/** An estimated amount in carried-in mix. One that is not known says so, and a trace never reads as 0. */
export function estimateText(amount: number | null, unit: string | null): string {
  if (amount == null) return 'amount not known';
  return `${amount < 0.01 ? 'less than 0.01' : readable(amount)} ${unit ?? ''}`.trim();
}

/** What a tank carried in, each product with whose it is and its estimate; null when nothing of it is left. */
export function carriedInText(mix: FieldLoad['carried_in_mix']): string | null {
  const left = mix.filter((m) => m.amount !== 0);
  return left.length === 0 ? null
    : `Carried-in mix (estimate): ${left.map((m) => `${m.product_name}${m.customer_supplied ? " (customer's own)" : ''}: ${estimateText(m.amount, m.unit)}`).join(', ')}`;
}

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
  return total && `Plan: ${rate} ${rateUnit} × ${acresText(acres)} ac = ${total}`;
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
    unit: tankUnit(line.rate_unit) || tankUnit(line.unit),
    job_id: line.job_id,
    job_chemical_id: line.id,
    substitute_for: null,
    rate_per_acre: line.rate_per_acre,
    rate_unit: line.rate_unit,
    warehouse_id: warehouseIdFor(line.warehouse, warehouses),
    source_label: line.customer_supplied ? '(customer)' : line.source_label,
    planned_product_id: line.product_id,
    planned_source_label: line.customer_supplied ? '(customer)' : line.source_label,
    planned_warehouse_id: warehouseIdFor(line.warehouse, warehouses),
    plan_hint: planHint(line.rate_per_acre, line.rate_unit, acres),
  }));
}

/**
 * Rows from saved load inputs, keeping each row's job line. For a correction (no `next`) the amounts are the saved
 * ones. For the next tank (`next`) the amounts start blank with the plan as a hint; inputs of other jobs are left out,
 * a product added off the plan stays in, and one corrected to 0 (taken out of the mix) stays out (Sol r3 HIGH 2).
 * "Add more" can leave one product on two rows that read the same: the next tank lists it once, and without a unit when
 * the two were in different units, since neither is the one to repeat.
 */
export function draftFromInputs(inputs: MixInput[], warehouses: Choice[], next?: { jobId: string; acres: number; offPlan: boolean }): DraftInput[] {
  const listed = inputs.filter((input) => !next || ((input.originating_job_id == null ? next.offPlan : input.originating_job_id === next.jobId) && input.amount > 0));
  const oneUnit = (input: MixInput) => listed.every((other) => !sameSource(other, input) || other.unit.trim().toLowerCase() === input.unit.trim().toLowerCase());
  return listed
    .filter((input, at) => !next || listed.findIndex((other) => sameSource(other, input)) === at)
    .map((input) => {
      const planUnit = input.rate_per_acre != null && input.rate_unit != null;
      const source: Source = {
        product_id: input.product_id,
        product_name: input.product_name,
        job_id: input.originating_job_id ?? null,
        job_chemical_id: input.substitute_for ? null : input.originating_job_chemical_id ?? null,
        substitute_for: input.substitute_for ?? null,
        rate_per_acre: input.rate_per_acre,
        rate_unit: input.rate_unit,
        source_label: input.customer_supplied ? '(customer)' : input.source_label,
      };
      const warehouse_id = input.warehouse_id ?? warehouseIdFor(input.warehouse, warehouses);
      return {
      ...source,
      key: newKey(),
      amount: next ? '' : String(input.amount),
      unit: !next ? input.unit : !oneUnit(input) ? '' : planUnit ? tankUnit(input.rate_unit) : input.unit,
      warehouse_id,
      // A substitute's planned product is not in the saved input; undoing it means removing the row.
      planned_product_id: input.substitute_for ? null : input.product_id,
      planned_source_label: input.substitute_for ? null : source.source_label,
      planned_warehouse_id: input.substitute_for ? null : warehouse_id,
      plan_hint: next ? planHint(input.rate_per_acre, input.rate_unit, next.acres) : null,
      ...(next ? {} : { saved: { ...source, input_id: input.input_id, warehouse_id, warehouse: input.warehouse } }),
      };
    });
}

/** By ids, as the database compares two rows: a supplier or warehouse may have been renamed between them. */
const sameSource = (a: MixInput, b: MixInput) => a.product_id === b.product_id && a.customer_supplied === b.customer_supplied
  && (a.source_vendor_id ?? null) === (b.source_vendor_id ?? null) && (a.warehouse_id ?? a.warehouse) === (b.warehouse_id ?? b.warehouse) && a.originating_job_id === b.originating_job_id && a.originating_job_chemical_id === b.originating_job_chemical_id
  && a.substitute_for === b.substitute_for;

/** The current revision's inputs of a load (the contents the next correction starts from). */
export function currentInputs(load: FieldLoad): MixInput[] {
  return load.revisions.find((r) => r.revision_id === load.current_revision_id)?.inputs ?? [];
}

/**
 * The first proposal for a tank. A job's first tank starts from its plan. A later tank repeats the job's last tank
 * exactly (its warehouses, substitutes and off-plan products: Sol r2 HIGH 6), unless the office saved the job's products
 * since then: that tank starts fresh from the current plan and the job is named in `changedPlan` (Mason, 2026-12-10,
 * option A). A plan that could not be read (null) leaves the last tank as it is. Jobs with neither plan nor tank are named
 * in `noPlan`.
 */
export function proposeRows(jobs: MixableJob[], recipe: RecipeLine[] | null, warehouses: Choice[]): { rows: DraftInput[]; noPlan: string[]; changedPlan: string[] } {
  const rows: DraftInput[] = [];
  const noPlan: string[] = [];
  const changedPlan: string[] = [];
  const sharedLoads = new Set<string>();
  for (const job of jobs) {
    const lines = (recipe ?? []).filter((line) => line.job_id === job.job_id);
    const last = job.rig_last_load;
    if (!last) {
      if (lines.length > 0) rows.push(...draftFromRecipe(lines, job.acres_left, warehouses));
      else noPlan.push(job.job_number);
      continue;
    }
    const lastInputs = currentInputs(last);
    if (recipe && planChangedSince(lines, lastInputs, job.job_id, last.confirmed_at)) {
      rows.push(...draftFromRecipe(lines, job.acres_left, warehouses));
      changedPlan.push(job.job_number);
      continue;
    }
    // Off-plan products of a load shared by several picked jobs are listed once, not once per job (Luna r6 MED 3).
    const offPlan = !sharedLoads.has(last.load_id);
    sharedLoads.add(last.load_id);
    rows.push(...draftFromInputs(lastInputs, warehouses, { jobId: job.job_id, acres: job.acres_left, offPlan })
      .map((row) => withPlannedProduct(row, lines, warehouses))
      .sort((a, b) => recipePlace(a, lines) - recipePlace(b, lines)));
  }
  return { rows, noPlan, changedPlan };
}

/** Where a row's planned line stands in the recipe shown above the boxes (a substitute at the line it replaces); off-plan products come last. */
function recipePlace(row: DraftInput, lines: RecipeLine[]): number {
  const at = lines.findIndex((line) => line.id === (row.job_chemical_id ?? row.substitute_for));
  return at < 0 ? lines.length : at;
}

/**
 * A fingerprint of the plan a tank form was opened on: its lines and their save times. The tablet compares it again at
 * Confirm, so a tank mixed from a plan the office changed while the form was open is started again from the new plan,
 * not saved and repeated (Luna HIGH on option A).
 */
export function planFingerprint(lines: RecipeLine[]): string {
  return lines.map((line) => `${line.id}@${line.saved_at ?? ''}`).sort().join(',');
}

/**
 * Whether the office saved the job's products after its last tank: a line saved later (save_job re-inserts every line,
 * 20270422230000), a line the last tank named that is gone, a line with no saved time (that database change not
 * applied yet), which errs toward the plan, or a planned line whose rate differs from what the last tank sent. An emptied
 * plan is a change only for a tank that named a planned line (that line is gone); a tank of off-plan products alone is
 * repeated, so once the crew confirms a tank on an empty plan the next one keeps it (Codex App P2, 4869802442). The one
 * case this misses, an all-off-plan tank on a full plan that the office then empties, still repeats what the crew mixed.
 */
function planChangedSince(lines: RecipeLine[], lastInputs: MixInput[], jobId: string, confirmedAt: string): boolean {
  const tankTime = Date.parse(confirmedAt);
  // Strictly before: a JS time keeps only milliseconds, so a save in the tank's own millisecond counts as a change (Luna MED).
  if (lines.some((line) => !line.saved_at || !(Date.parse(line.saved_at) < tankTime))) return true;
  const byId = new Map(lines.map((line) => [line.id, line]));
  return lastInputs.some((input) => {
    if (input.originating_job_id !== jobId) return false;
    if ([input.originating_job_chemical_id, input.substitute_for].some((lineId) => lineId != null && !byId.has(lineId))) return true;
    // A planned row sends its plan's rate, so a different rate means the plan changed while that tank's form was open;
    // a save time alone can come before that confirm (Luna HIGH on 20270422230000).
    const line = input.substitute_for == null && input.originating_job_chemical_id ? byId.get(input.originating_job_chemical_id) : undefined;
    return line != null && (Number(line.rate_per_acre) !== Number(input.rate_per_acre) || (line.rate_unit ?? '').trim() !== (input.rate_unit ?? '').trim());
  });
}

/**
 * A substitute carried over from the last tank remembers its planned line's own product and source, so picking the
 * planned product again (say the customer's product has arrived) restores the line, not a CRX substitute (Sol r3 HIGH 3).
 */
export function withPlannedProduct(row: DraftInput, lines: RecipeLine[], warehouses: Choice[]): DraftInput {
  const line = row.substitute_for ? lines.find((l) => l.id === row.substitute_for) : undefined;
  return line ? {
    ...row, planned_product_id: line.product_id, planned_product_name: line.product_name, planned_source_label: line.customer_supplied ? '(customer)' : line.source_label,
    planned_warehouse_id: warehouseIdFor(line.warehouse, warehouses),
  } : row;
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
    planned_product_id: null, planned_source_label: null, planned_warehouse_id: null, plan_hint: null,
  };
}

/**
 * Picking another product on a planned row makes it a substitute for that row's line (CRX stock, flagged for the
 * office); picking the planned product again puts the line back, with its own source.
 */
export function changeProduct(row: DraftInput, product: Choice): DraftInput {
  const line = row.job_chemical_id ?? row.substitute_for;
  if (!line) return { ...row, product_id: product.id, product_name: product.name, source_label: product.id === row.planned_product_id ? row.planned_source_label : null };
  if (product.id === row.planned_product_id) {
    // The planned line's own warehouse comes back with it; the substitute's warehouse is not the line's (mr-e).
    return {
      ...row, product_id: product.id, product_name: product.name, job_chemical_id: line, substitute_for: null,
      source_label: row.planned_source_label, warehouse_id: row.planned_warehouse_id ?? row.warehouse_id,
    };
  }
  return { ...row, product_id: product.id, product_name: product.name, job_chemical_id: null, substitute_for: line, source_label: null };
}

/** Whether a row still is the saved row it started as: same product, same line. Once it holds another it is a new row in every way. */
export const continuesSaved = ({ saved, ...row }: DraftInput): boolean => saved != null
  && saved.product_id === row.product_id && saved.job_chemical_id === row.job_chemical_id && saved.substitute_for === row.substitute_for;

/** The planned line a row stands for, as itself or through a substitute; none when the office has replaced that line since. */
const plannedLineOf = (row: DraftInput, planned: DraftInput[]) => planned.find((line) => line.job_chemical_id === (row.job_chemical_id ?? row.substitute_for));

/**
 * Another product on a row of a correction. The product it was saved with makes it that saved row again. On a row with a planned
 * line, the line's own product brings the line back with its source and warehouse, and any other is a substitute for it. On a
 * row without one it is CRX stock nobody planned. The list leaves out a planned product whose own line no row uses.
 */
export function correctProduct(row: DraftInput, product: Choice, planned: DraftInput[]): DraftInput {
  const { saved } = row;
  const kept = row.saved_product_warehouse_id ?? row.warehouse_id;
  if (saved && product.id === saved.product_id) {
    const { input_id: _id, warehouse: _name, warehouse_id: _place, ...source } = saved;
    return { ...row, ...source, warehouse_id: kept, saved_product_warehouse_id: undefined };
  }
  const line = plannedLineOf(row, planned);
  const changed = { ...row, product_id: product.id, product_name: product.name, saved_product_warehouse_id: saved && kept };
  const none = { job_chemical_id: null, substitute_for: null, source_label: null };
  if (!line) return { ...changed, ...none, job_id: null, rate_per_acre: null, rate_unit: null };
  const { job_id, job_chemical_id, rate_per_acre, rate_unit, source_label, warehouse_id } = line;
  if (product.id === line.product_id) return { ...changed, job_id, job_chemical_id, substitute_for: null, rate_per_acre, rate_unit, source_label, warehouse_id };
  return { ...changed, ...none, job_id, substitute_for: job_chemical_id, rate_per_acre, rate_unit };
}

/** What a row's product box offers: the list, and always the product the row holds, was saved with or was planned for. */
export function productChoices(row: DraftInput, list: Choice[], everything: Choice[]): Choice[] {
  const own = [row.product_id, row.planned_product_id, row.saved?.product_id].filter((id): id is string => !!id && !list.some((product) => product.id === id));
  return [...[...new Set(own)].flatMap((id) => everything.find((product) => product.id === id)
    ?? (id === row.product_id ? { id, name: row.product_name } : [])), ...list];
}

/** These rows' products that the list no longer has (discontinued), so each row can still name its own. */
export function unlistedProducts(products: Choice[], rows: DraftInput[]): Choice[] {
  const listed = new Set(products.map((product) => product.id));
  const own = rows.filter((row) => row.product_id && !listed.has(row.product_id));
  return [...new Map(own.map((row) => [row.product_id, { id: row.product_id, name: row.product_name }])).values()];
}

/** A product by name. One the list no longer has says so: an active product may have the same name. */
export const productLabel = (id: string, name: string, products: Choice[]) => {
  if (!id) return 'No product picked';
  return products.some((product) => product.id === id) ? name : `${name} (not in the product list)`;
};

/** What a substitute stands for; null for any other row. */
export const substituteLabel = (row: DraftInput) => (row.substitute_for ? `Substitute for ${row.planned_product_name ?? 'a planned product'}` : null);

/** What a row's warehouse box offers: the open ones, and for a row that still is its saved row the one it was saved in, closed since. */
export function warehouseChoices(row: DraftInput, warehouses: Choice[]): Choice[] {
  const { saved } = row;
  return saved?.warehouse && continuesSaved(row) && !warehouses.some((w) => w.id === saved.warehouse_id)
    ? [{ id: saved.warehouse_id, name: `${saved.warehouse} (closed)` }, ...warehouses] : warehouses;
}

/** The warehouse a row draws from, as its box shows it; null when the box shows none. */
export const placeLabel = (row: DraftInput, warehouses: Choice[]): string | null =>
  warehouseChoices(row, warehouses).find((w) => w.id === row.warehouse_id)?.name ?? null;

/** A row's amount for reading. */
export const amountOf = (row: DraftInput) => (row.amount.trim() ? `${row.amount.trim()} ${row.unit}`.trim() : 'no amount entered yet');

/** The rate a row was planned at, when another row is the same product for the same job. */
export const rateApart = (row: DraftInput, rows: DraftInput[]): string | null => (row.rate_per_acre != null && row.product_id !== ''
  && rows.some((other) => other.key !== row.key && other.product_id === row.product_id && other.job_id === row.job_id)
  ? `${row.rate_per_acre} ${row.rate_unit ?? ''}`.trim() : null);

/** One row of these for reading: how much, for which job, whose and from where. */
export const rowDetails = (row: DraftInput, rows: DraftInput[], warehouses: Choice[], jobLabel: (jobId: string | null) => string) => [
  amountOf(row), row.job_id ? jobLabel(row.job_id) : 'Not on the plan', substituteLabel(row),
  row.source_label ? `Source: ${row.source_label}` : 'CRX stock', placeLabel(row, warehouses), rateApart(row, rows),
].filter(Boolean).join(' · ');

/** The other rows that already have this row's product, by its id. One set to 0 was never in the tank. */
export const sameProductRows = (row: DraftInput, rows: DraftInput[]) => rows.filter((other) => other.key !== row.key && row.product_id !== ''
  && other.product_id === row.product_id && !(other.amount.trim() !== '' && Number(other.amount) === 0));

/** The id of a row's amount box, so the screen can take the mixer to it. */
export const amountBoxId = (key: string) => `mixer-amount-${key}`;

/**
 * Planned lines to offer: no row stands for one, as itself or through a substitute, and none that was itself taken off waits to
 * be put back. When only its substitute was taken off, the line is offered: the planned product may be what went in.
 */
export const openLines = (planned: DraftInput[], rows: DraftInput[], takenOff: DraftInput[]) =>
  planned.filter((line) => !rows.some((row) => (row.job_chemical_id ?? row.substitute_for) === line.job_chemical_id)
    && !takenOff.some((row) => row.job_chemical_id === line.job_chemical_id));

/**
 * Problems a person can fix before sending; the database checks everything again. Empty when ready. A product or warehouse
 * counts only when its box shows it, so nothing is sent that the mixer cannot see. Only a saved row may go to 0.
 */
export function draftProblems(rows: DraftInput[], warehouses: Choice[]): string[] {
  const problems: string[] = [];
  if (rows.length === 0) problems.push('Add at least one product.');
  if (rows.some((row) => row.saved && !row.saved.input_id)) problems.push('This tank was opened before the app was updated. Cancel, reload the app, then open the tank again.');
  rows.forEach((row, index) => {
    const label = row.product_name || `Row ${index + 1}`;
    const amount = Number(row.amount);
    const zeroOk = continuesSaved(row);
    if (!row.product_id || !row.product_name.trim()) problems.push(`${label}: pick a product.`);
    if (row.amount.trim() === '' || !Number.isFinite(amount) || amount < 0 || (!zeroOk && amount === 0)) {
      problems.push(`${label}: enter the amount put in the tank${zeroOk ? '' : ' (more than 0)'}.`);
    }
    if (!row.unit.trim()) problems.push(`${label}: enter the unit (for example gal or fl oz).`);
    else if (/\/|\bper\b|gpa$/i.test(row.unit.trim())) problems.push(`${label}: enter the tank total unit, not a per-acre rate.`);
    if (!placeLabel(row, warehouses)) problems.push(`${label}: pick the warehouse it came from.`);
  });
  return problems;
}

/**
 * The rows as the database wants them. In a correction each says which saved row it continues, or null for one put on now
 * or now holding another product. They go in a fixed order, so a row removed and put back repeats the same request.
 */
export function toRequest(rows: DraftInput[]): LoadInputRequest[] {
  const inputs = rows.map((row) => {
    const input: LoadInputRequest = { product_id: row.product_id, amount: Number(row.amount), unit: row.unit.trim(), warehouse_id: row.warehouse_id };
    if (row.job_id) input.job_id = row.job_id;
    if (row.job_chemical_id) input.job_chemical_id = row.job_chemical_id;
    if (row.substitute_for) input.substitute_for = row.substitute_for;
    if (row.rate_per_acre != null) input.rate_per_acre = row.rate_per_acre;
    if (row.rate_unit) input.rate_unit = row.rate_unit;
    if (row.saved || row.added) input.saved_input_id = continuesSaved(row) ? row.saved?.input_id : null;
    return input;
  });
  const text = new Map(inputs.map((input) => [input, JSON.stringify(input)]));
  return inputs.sort((a, b) => ((text.get(a) ?? '') < (text.get(b) ?? '') ? -1 : 1));
}

/** A correction as the mixer typed it, in words: shown beside a tank it may not be on. */
export interface TypedCorrection { reason: string; rows: string[] }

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
