// Putting a missed product on a saved tank. The database (_field_load_store_inputs, 20270413210000) takes a row's source
// from the job line it names. A row that names none is CRX stock, unless the saved tank already lists that product: then
// it takes that row's source. So this names the job line whenever there is one, and stops what would be saved as
// something other than what the screen shows.
import { changeProduct, draftFromRecipe, newKey, twiceProblem, unplannedInput, type DraftInput } from './mixerLoadDraft';
import type { Choice, RecipeLine } from './mixerTabletApi';

export const MISSED_HEADING = 'Planned for this tank, but not listed';

const sameLine = (a: DraftInput, b: DraftInput) =>
  a.product_id === b.product_id && a.job_id === b.job_id && a.job_chemical_id === b.job_chemical_id;
const namesNoJob = (row: DraftInput) => !row.job_id && !row.job_chemical_id && !row.substitute_for;
/** A product put on in this correction with no job line behind it. */
const isNewUnplanned = (row: DraftInput, opened: DraftInput[]) =>
  namesNoJob(row) && row.product_id !== '' && opened.find((o) => o.key === row.key)?.product_id !== row.product_id;

/** Rows whose source is only known once the plan has been read: the product may be a job's own line. */
export const addsNeedPlan = (rows: DraftInput[], opened: DraftInput[]) => rows.some((row) => isNewUnplanned(row, opened));

/**
 * What the jobs' lines have that these rows do not: a row removed in this correction, or a planned line the tank was
 * saved without. A planned product the saved tank already lists for that job is left out, because the database would
 * file a second line of it under the first.
 */
export function missedLines(rows: DraftInput[], opened: DraftInput[], plan: RecipeLine[], warehouses: Choice[]): DraftInput[] {
  const saved = opened.filter((row) => row.job_id && !row.substitute_for);
  // The acres this tank covered are not known here, so no planned total is worked out.
  const planned = draftFromRecipe(plan, 0, warehouses)
    .filter((line) => !saved.some((row) => row.product_id === line.product_id && row.job_id === line.job_id));
  return [...saved, ...planned].filter((line) => !rows.some((row) => sameLine(row, line)));
}

/** A new row for a missed line. The amount starts blank: the mixer types what really went in. */
export const addMissedLine = (line: DraftInput): DraftInput => ({ ...line, key: newKey(), amount: '', plan_hint: null, added: true });

export const addUnplanned = (warehouses: Choice[]): DraftInput => ({ ...unplannedInput(warehouses), added: true });

/**
 * Picking a product in a correction. A saved row keeps the new-tank rule (another product is a substitute for its line).
 * A row put on by hand starts over with each pick: it becomes the one missed line for that product, or an unplanned
 * product. `missed` must not count the row itself.
 */
export function pickInCorrection(row: DraftInput, product: Choice, missed: DraftInput[], warehouses: Choice[]): DraftInput {
  if (!row.added && !namesNoJob(row)) return changeProduct(row, product);
  const own = { key: row.key, added: row.added, amount: row.amount };
  const lines = missed.filter((line) => line.product_id === product.id);
  if (lines.length !== 1) {
    return { ...unplannedInput(warehouses), ...own, product_id: product.id, product_name: product.name, unit: row.unit, warehouse_id: row.warehouse_id };
  }
  // A unit already typed beside an amount stays: changing it would change what the amount means.
  return { ...lines[0], ...own, plan_hint: null, unit: row.amount.trim() && row.unit.trim() ? row.unit : lines[0].unit };
}

/** What a correction cannot save for a product put on by hand, said with its remedy. */
export function addedProblems(rows: DraftInput[], opened: DraftInput[], missed: DraftInput[], plan: RecipeLine[]): string[] {
  return rows.filter((row) => isNewUnplanned(row, opened)).flatMap((row) => {
    const name = row.product_name;
    const same = (other: { product_id: string }) => other.product_id === row.product_id;
    if (missed.some(same)) return [`${name}: it is planned for a job on this tank. Remove this row and tap it under “${MISSED_HEADING}”.`];
    const listed = opened.filter((o) => same(o) && !o.substitute_for);
    if (listed.some((o) => o.source_label === '(customer)') || (listed.length > 0 && plan.some((line) => same(line) && line.customer_supplied))) {
      return [`${name}: this tank already lists it, and some is the customer's own. A correction cannot add more from another source. Remove this row and tell the office.`];
    }
    const twice = rows.some((o) => o.key !== row.key && same(o) && !o.substitute_for && o.warehouse_id === row.warehouse_id && o.source_label !== '(customer)');
    return twice ? [twiceProblem(name)] : [];
  });
}
