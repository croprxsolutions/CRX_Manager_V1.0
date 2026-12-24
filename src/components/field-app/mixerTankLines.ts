// Which job line each tank row belongs to, for the new-tank and correction forms. The database takes a row's source
// (CRX stock or the customer's own) from the job line it names, and a row that names none is CRX stock. A correction is
// also matched to the saved tank (_field_load_store_inputs, 20270413210000), and a matched row takes the saved row's
// source. One rule follows from that: every row is filed as what the screen shows, or the form stops it and says why.
import { changeProduct, twiceProblem, unplannedInput, type DraftInput } from './mixerLoadDraft';
import type { Choice } from './mixerTabletApi';

export const MISSED_HEADING = 'Planned for this tank, but not listed';

export interface TankLines {
  /** The rows the form opened with. */
  start: DraftInput[];
  /** The rows the database will match a correction to; empty for a new tank. */
  saved: DraftInput[];
  /** The jobs' planned lines, as rows. */
  plan: DraftInput[];
  warehouses: Choice[];
}

/**
 * The products to pick from. The catalog list holds active ones only, so this tank's and plan's own come first when they
 * are missing: a product box with no matching entry shows blank, and leaving it clears the row.
 */
export function tankProducts(products: Choice[], tank: TankLines): Choice[] {
  const listed = new Set(products.map((product) => product.id));
  const own = [...tank.start, ...tank.plan].filter((row) => row.product_id && !listed.has(row.product_id));
  return [...new Map(own.map((row) => [row.product_id, { id: row.product_id, name: row.product_name }])).values(), ...products];
}

const isCustomer = (row: DraftInput) => row.source_label === '(customer)';
const unplanned = (row: DraftInput) => !row.job_id && !row.job_chemical_id && !row.substitute_for;
const startRow = (row: DraftInput, tank: TankLines) => tank.start.find((o) => o.key === row.key);
/** A product put on, or changed, in this form that names no line of its own. */
const pickedOffPlan = (row: DraftInput, tank: TankLines) =>
  row.product_id !== '' && !row.job_chemical_id && startRow(row, tank)?.product_id !== row.product_id;

/** A row as the database files it. */
interface Filed {
  product_id: string; job_id: string | null; line: string | null; substitute_for: string | null;
  rate: string; warehouse_id: string; customer: boolean;
}

const asShown = (row: DraftInput): Filed => ({
  product_id: row.product_id, job_id: row.job_id, line: row.job_chemical_id ?? row.substitute_for, substitute_for: row.substitute_for,
  rate: `${row.rate_per_acre ?? ''} ${row.rate_unit ?? ''}`, warehouse_id: row.warehouse_id, customer: isCustomer(row),
});

const only = (found: Filed[]) => (found.length > 1 ? 'unclear' : found[0] ?? null);

/** The earlier row the database matches this one to: its own line first, then the product on that job, narrowed by rate and, with no line, by warehouse. */
function matchOf(row: Filed, earlier: Filed[]): Filed | 'unclear' | null {
  const same = earlier.filter((e) => e.product_id === row.product_id && e.substitute_for === row.substitute_for);
  const byLine = same.filter((e) => row.line && e.line === row.line);
  if (byLine.length > 0) return only(byLine);
  const onJob = same.filter((e) => e.job_id === row.job_id || (!row.line && !row.job_id));
  const byRate = onJob.filter((e) => e.rate === row.rate);
  const found = byRate.length > 0 ? byRate : onJob;
  const here = row.line || found.length < 2 ? [] : found.filter((e) => e.warehouse_id === row.warehouse_id);
  return only(here.length > 0 ? here : found);
}

/** A matched row takes the earlier row's job, rate and source; one that names no line still names none. */
function file(row: Filed, earlier: Filed[]): Filed | 'unclear' {
  const match = matchOf(row, earlier);
  if (match === null || match === 'unclear') return match ?? row;
  return { ...match, line: row.line && match.line, warehouse_id: row.warehouse_id };
}

/**
 * Lines these rows do not have: one removed in this form, or a planned line the tank was opened without. A planned line
 * is left out when the database would file it under another line of that product already on the saved tank.
 */
export function missedLines(rows: DraftInput[], tank: TankLines): DraftInput[] {
  const lines = [...tank.start.filter((row) => row.job_id && !row.substitute_for), ...tank.plan];
  const saved = tank.saved.map(asShown);
  const isLine = (a: DraftInput) => (b: DraftInput) => a.product_id === b.product_id && a.job_id === b.job_id && a.job_chemical_id === b.job_chemical_id;
  return lines.filter((line, index) => {
    if (lines.findIndex(isLine(line)) !== index || rows.some(isLine(line))) return false;
    const match = matchOf(asShown(line), saved);
    return match === null || (match !== 'unclear' && match.line === line.job_chemical_id);
  });
}

/** Rows whose source is only known once the plan has been read: the product may be a job's own line. */
export const needsLines = (rows: DraftInput[], tank: TankLines) => rows.some((row) => pickedOffPlan(row, tank));

/**
 * Picking a product. The row becomes that product's missed line when there is just one. Otherwise a row that opened on
 * a job's line is a substitute for it, and any other row is unplanned. It always works from the row as it opened, so a
 * slip leaves nothing behind. An amount, unit or warehouse a person entered stays.
 */
export function pickProduct(row: DraftInput, product: Choice, rows: DraftInput[], tank: TankLines): DraftInput {
  const from = startRow(row, tank);
  const saved = tank.saved.some((s) => s.key === row.key);
  const keepsPlace = saved || row.chosen?.warehouse === true;
  const keepsUnit = row.unit.trim() !== '' && (row.amount.trim() !== '' || row.chosen?.unit === true);
  const typed = { key: row.key, added: row.added, amount: row.amount, chosen: row.chosen };
  const asTyped = { ...typed, unit: row.unit, warehouse_id: row.warehouse_id };
  if (from && (product.id === from.product_id || product.id === from.planned_product_id)) return changeProduct({ ...from, ...asTyped }, product);
  const lines = missedLines(rows.filter((r) => r.key !== row.key), tank).filter((line) => line.product_id === product.id);
  if (lines.length === 1) {
    const [line] = lines;
    return { ...line, ...typed, unit: keepsUnit ? row.unit : line.unit, warehouse_id: keepsPlace ? row.warehouse_id : line.warehouse_id };
  }
  if (from && !unplanned(from)) return changeProduct({ ...from, ...asTyped }, product);
  const blank = unplannedInput(tank.warehouses);
  return { ...blank, ...asTyped, product_id: product.id, product_name: product.name, warehouse_id: keepsPlace ? row.warehouse_id : blank.warehouse_id };
}

const sourceProblem = (name: string) =>
  `${name}: this tank already lists it, and some is the customer's own. A correction cannot add more from another source. Remove this row and tell the office.`;

/** What cannot be saved as shown, said with its remedy. */
export function lineProblems(rows: DraftInput[], tank: TankLines): string[] {
  const missed = missedLines(rows, tank);
  const planned = rows.filter((row) => pickedOffPlan(row, tank) && missed.some((line) => line.product_id === row.product_id));
  return [
    ...planned.map((row) => `${row.product_name}: it is planned for a job on this tank. Remove this row and tap it under “${MISSED_HEADING}”.`),
    ...(tank.saved.length > 0 ? filingProblems(rows.filter((row) => row.product_id && row.warehouse_id && !planned.includes(row)), tank) : []),
  ];
}

/** Rows a correction would file as something else, or that the next correction could not tell apart. */
function filingProblems(rows: DraftInput[], tank: TankLines): string[] {
  const saved = tank.saved.map(asShown);
  const filed = rows.map((row) => file(asShown(row), saved));
  const clear = filed.filter((f): f is Filed => f !== 'unclear');
  return rows.flatMap((row, index) => {
    const now = filed[index];
    const name = row.product_name;
    if (now === 'unclear') return [`${name}: this tank already lists it from more than one warehouse, so a correction cannot tell which row this one belongs to. Change the amount on one of those rows, or tell the office.`];
    // A planned customer line that cannot be listed: this row would pass its jug off as CRX stock.
    const hidden = pickedOffPlan(row, tank) && !isCustomer(row) && matchOf(asShown(row), saved) !== null
      && tank.plan.some((line) => line.product_id === row.product_id && isCustomer(line) && !rows.some((r) => r.job_chemical_id === line.job_chemical_id));
    if (hidden || now.customer !== isCustomer(row)) return [sourceProblem(name)];
    if (matchOf(now, clear) === now) return [];
    const twins = clear.filter((f) => f.product_id === now.product_id && f.substitute_for === now.substitute_for);
    return [twins.some((f) => f.customer !== now.customer) ? sourceProblem(name) : twiceProblem(name)];
  });
}
