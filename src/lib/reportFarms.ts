/**
 * One farm's Chemical Application Report of a job that covers fields of several farms (Mason, 2027-01-01): it names only that farm and
 * holds its fields, its acres and its part of each product. A farm is a field's owner now, as in the Application Logbooks.
 */
import { supabase } from './db';
import { fetchAllRowsForIds, pageWithList } from './pagedRead';
import { buildApplicatorSheetData, type ApplicatorSheetData, type RawSheetProduct } from './applicatorSheetData';
import { filedPassProducts } from './sprayRecordFigures';

export interface ReportFarm {
  id: string;
  name: string;
  account_number: string | null;
  fieldIds: Set<string>;
}

/** Which farm's report this is, for the activity list. Nothing for a whole job's. */
export function farmOfReport(sheet: ApplicatorSheetData): string {
  return sheet.oneFarmOfSeveral ? ` for ${sheet.customers[0].customer_name}` : '';
}

/**
 * Whose fields these are. `shared`: more than one farm's, also when this person may not read one of them. `farms`: those whose name
 * they may read, in the order of the fields. `unnamed`: there are others. Throws when no owner could be read, so no report goes out naming a neighbor unasked.
 */
export async function readReportFarms(sheet: Pick<ApplicatorSheetData, 'fields'>): Promise<{ shared: boolean; farms: ReportFarm[]; unnamed: boolean }> {
  const ids = [...new Set(sheet.fields.flatMap((field) => field.field_id ?? []))];
  if (ids.length < 2) return { shared: false, farms: [], unnamed: false };
  const { data, error } = await fetchAllRowsForIds(ids, (chunk, from, to) => pageWithList(supabase.from('fields')
    .select('id, customer_id, customer:customers_crew(farm_name, account_number)', { count: 'exact' }).in('id', chunk).order('id').range(from, to)));
  if (error) throw error;
  const rows = (data ?? []) as unknown as Array<{
    id: string; customer_id: string; customer: { farm_name: string | null; account_number: string | null } | null;
  }>;
  // Rows this person may not read are left out without an error.
  if (rows.length === 0) throw new Error('Could not read which farms this job\'s fields belong to. Nothing was printed.');
  const ownerOf = new Map(rows.map((row) => [row.id, row]));
  const farms = new Map<string, ReportFarm>();
  for (const id of ids) {
    const row = ownerOf.get(id);
    const key = row?.customer_id ?? '';
    const farm = farms.get(key) ?? { id: key, name: row?.customer?.farm_name?.trim() ?? '',
      account_number: row?.customer?.account_number ?? null, fieldIds: new Set<string>() };
    farm.fieldIds.add(id);
    farms.set(key, farm);
  }
  const named = [...farms.values()].filter((farm) => farm.name);
  return { shared: farms.size > 1, farms: named, unnamed: named.length < farms.size };
}

/**
 * The sheet with only this farm in it. Filed passes name their field, so their products add up exactly. Any other job holds one amount
 * for all its fields, sprayed at one rate: the farm's part is by acres. It is left out when nobody entered acres for one of the job's
 * fields, or when the filed acres are not those of the fields on the job now, because then no farm's part is known; the whole job's amount is never shown in its place.
 */
export function farmPartOfSheet(sheet: ApplicatorSheetData, farm: ReportFarm): ApplicatorSheetData {
  const own = (fieldId: string | undefined) => fieldId != null && farm.fieldIds.has(fieldId);
  const fields = sheet.fields.filter((field) => own(field.field_id));
  const sumAcres = (some: ApplicatorSheetData['fields']) => some.reduce((sum, field) => sum + field.acres, 0);
  const jobAcres = sumAcres(sheet.fields);
  const passes = sheet.filedPasses?.filter((pass) => own(pass.fieldId));
  const known = passes != null || (sheet.fields.every((field) => field.acres > 0 || field.notSprayed)
    && Math.abs((sheet.filedAcres ?? jobAcres) - jobAcres) < 0.001);
  const part = (amount: number | null) => (amount == null || !known ? null : jobAcres > 0 ? amount * sumAcres(fields) / jobAcres : 0);
  const products: RawSheetProduct[] = passes
    ? filedPassProducts(passes).map((product) => ({ ...product, product_form: null, rei_hours: null, phi_days: null }))
    : sheet.products.map((product) => ({ ...product, unit: product.total_unit,
      total_quantity: part(product.total_unrounded ?? product.total_applied) }));
  const built = buildApplicatorSheetData({
    job_number: sheet.job_number,
    customers: [{ customer_name: farm.name, account_number: farm.account_number }],
    scheduled_date: sheet.scheduled_date,
    scheduled_time: sheet.scheduled_time,
    applicator_name: sheet.applicator_name,
    vehicle_name: sheet.vehicle_name,
    fields: fields.map((field, at) => ({ ...field, field_id: field.field_id as string, sort_order: at })),
    products,
    loader_comment: null,
    filedPasses: passes,
    filedApplication: sheet.filedApplication,
  });
  return {
    ...built,
    oneFarmOfSeveral: true,
    // Without a total the builder works one out from the rate. Here a missing total means the part is not known.
    ...(known ? {} : { products: built.products.map((product) => ({ ...product, total_applied: null, total_unrounded: null, total_gl_lb: null })) }),
  };
}
