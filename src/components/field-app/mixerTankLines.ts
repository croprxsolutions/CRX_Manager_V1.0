// Which job line each tank row belongs to, for the new-tank and correction forms. The database takes a row's supplier,
// job and rate from the line it names. A row that names none is CRX stock, but a correction gives it whatever an earlier
// row of that product had (_field_load_store_inputs, 20270413210000). So a correction never sends an unnamed row of a
// product the tank already has.
import { unplannedInput, type DraftInput } from './mixerLoadDraft';
import type { Choice } from './mixerTabletApi';

export const MISSED_HEADING = 'Left off this tank';

export interface TankLines {
  /** The rows the form opened with: the saved tank in a correction. */
  start: DraftInput[];
  /** The jobs' planned lines, as rows. */
  plan: DraftInput[];
  warehouses: Choice[];
  correction: boolean;
}

/** The products to pick from: this tank's own first when the catalog no longer sells them, so their box is never blank. */
export function tankProducts(products: Choice[], tank: TankLines): Choice[] {
  const listed = new Set(products.map((product) => product.id));
  const own = [...tank.start, ...tank.plan].filter((row) => row.product_id && !listed.has(row.product_id));
  return [...new Map(own.map((row) => [row.product_id, { id: row.product_id, name: row.product_name }])).values(), ...products];
}

const sameLine = (a: DraftInput) => (b: DraftInput) => a.product_id === b.product_id && a.job_id === b.job_id
  && a.job_chemical_id === b.job_chemical_id && a.substitute_for === b.substitute_for;

/** A product put on, or changed, in this form that is not a planned line. */
const offPlan = (row: DraftInput, tank: TankLines) =>
  row.product_id !== '' && !row.job_chemical_id && tank.start.find((o) => o.key === row.key)?.product_id !== row.product_id;

const opened = (row: DraftInput, tank: TankLines) => tank.start.some(sameLine(row));

/** Whether a row was put on or changed in this form. Its line comes from the plan, so the plan must be read and current. */
export const needsLines = (rows: DraftInput[], tank: TankLines) => rows.some((row) => row.product_id !== '' && !opened(row, tank));

/**
 * Lines these rows do not have: one taken off in this form, or a planned line the tank was opened without. A correction
 * leaves out a planned line when that job already has the product on the saved tank: the database would file it under that row.
 */
export function missedLines(rows: DraftInput[], tank: TankLines): DraftInput[] {
  const onTank = (line: DraftInput) => tank.start.some((s) => s.product_id === line.product_id && s.job_id === line.job_id && !s.substitute_for);
  const lines = [...tank.start, ...tank.plan.filter((line) => !tank.correction || !onTank(line))];
  return lines.filter((line, index) => lines.findIndex(sameLine(line)) === index && !rows.some(sameLine(line)));
}

/**
 * Picking a product. The row goes back to its own line when that is the product, and becomes a missed line when just one
 * fits and no other row has the product. Otherwise a row that opened on a line is a substitute for it, and any other row
 * is unplanned. Only a unit or warehouse the person did not set follows the pick.
 */
export function pickProduct(row: DraftInput, product: Choice, rows: DraftInput[], tank: TankLines): DraftInput {
  const others = rows.filter((r) => r.key !== row.key);
  const from = tank.start.find((o) => o.key === row.key);
  const ownLine = from?.job_chemical_id ?? from?.substitute_for;
  const fits = missedLines(others, tank).filter((line) => line.product_id === product.id);
  const planned = fits.filter((line) => line.job_chemical_id);
  const [one, ...more] = planned.length > 0 ? planned : fits;
  const onlyOne = more.length === 0 && !others.some((r) => r.product_id === product.id) ? one : undefined;
  let line = planned.find((l) => l.job_chemical_id === ownLine) ?? onlyOne;
  if (!line && from?.product_id === product.id) line = from;
  if (!line && from && ownLine) line = { ...from, job_chemical_id: null, substitute_for: ownLine, source_label: null };
  line ??= { ...unplannedInput(tank.warehouses), ...(from && { warehouse_id: from.warehouse_id }) };
  return {
    ...line, key: row.key, added: row.added, amount: row.amount, chosen: row.chosen, product_id: product.id, product_name: product.name,
    unit: row.chosen?.unit ? row.unit : line.unit, warehouse_id: row.chosen?.warehouse ? row.warehouse_id : line.warehouse_id,
  };
}

/** The rows on a plan that has just changed: each one put on or changed here is picked again, the rest stay. */
export const pickAgain = (rows: DraftInput[], tank: TankLines) => rows.map((row) => (row.product_id === '' || opened(row, tank)
  ? row : pickProduct(row, { id: row.product_id, name: row.product_name }, rows, tank)));

/** Products that cannot be saved as picked, each with its remedy. */
export function lineProblems(rows: DraftInput[], tank: TankLines): string[] {
  const missed = missedLines(rows, tank);
  return rows.filter((row) => offPlan(row, tank)).flatMap((row) => {
    if (missed.some((line) => line.product_id === row.product_id)) {
      return [`${row.product_name}: it is a line of its own on this tank. Remove this row and tap it under “${MISSED_HEADING}”.`];
    }
    // A substitute names the line it stands for, so the database never matches it to another row. A line's own product is no substitute.
    const substitute = row.substitute_for && !tank.plan.some((l) => l.job_chemical_id === row.substitute_for && l.product_id === row.product_id);
    const twice = tank.correction && !substitute && rows.some((r) => r.key !== row.key && r.product_id === row.product_id);
    return twice ? [`${row.product_name}: this product is already on the tank. Change its amount instead.`] : [];
  });
}
