import type { ApplicatorSheetBillingSplit, ApplicatorSheetCustomer } from './applicatorSheetData';
import { fetchJobBilledCustomerRows } from './billedCustomersResolver';
import { todayInBusinessTz } from './dateUtils';
import { assertRpcResult, supabase } from './db';
import { SprayReportUnavailableError, type SprayedFigures } from './sprayRecordFigures';

type BatchPass = NonNullable<SprayedFigures['batch']>['fieldPayerAcres'][number];
type PayerShare = { id: string; fraction: number };
type DatedSplits = { field_id: string; has_split: boolean; version_id: string | null; history_known: boolean | null; payers: unknown };

interface BatchPayers {
  customers: ApplicatorSheetCustomer[];
  splits?: ApplicatorSheetBillingSplit[];
}

function payerUnavailable() {
  return new SprayReportUnavailableError('The filed batch payers could not be confirmed. Ask the office to print the complete report.');
}

function requireCustomerId(pass: BatchPass): string {
  if (!pass.customerId) throw payerUnavailable();
  return pass.customerId;
}

function readVersionShares(payers: unknown): PayerShare[] {
  if (!Array.isArray(payers) || payers.length === 0) throw payerUnavailable();
  return payers.flatMap((value) => {
    const { customer_id, product_share_micro_pct, application_share_micro_pct } = value ?? {};
    if (typeof customer_id !== 'string' || typeof product_share_micro_pct !== 'number'
      || typeof application_share_micro_pct !== 'number') throw payerUnavailable();
    return product_share_micro_pct > 0 || application_share_micro_pct > 0
      ? [{ id: customer_id, fraction: product_share_micro_pct / 100_000_000 }] : [];
  });
}

async function verifyImportedHistory(records: DatedSplits[], date: string) {
  const imported = records.filter((row) => row.has_split && row.history_known !== true);
  if (imported.length === 0) return;
  const ids = imported.flatMap((row) => row.version_id ?? []);
  const { data, error } = await supabase.from('field_billing_split_versions').select('id, created_at').in('id', ids);
  if (ids.length !== imported.length || error || data?.length !== ids.length) throw payerUnavailable();
  // Imported splits reflect the split on the day of import. Earlier or same-day spray dates cannot prove it.
  if (data.some((row) => date <= todayInBusinessTz(new Date(row.created_at)))) {
    throw new SprayReportUnavailableError('The spray date predates verified payer history. The office must confirm the filed payers before printing.');
  }
}

async function historyForPasses(passes: BatchPass[], overrides: Map<string, PayerShare[]>) {
  const byDate = new Map<string, Set<string>>();
  for (const pass of passes) {
    if (pass.filedExtra || overrides.has(pass.fieldId)) continue;
    const fields = byDate.get(pass.date) ?? new Set<string>();
    fields.add(pass.fieldId);
    byDate.set(pass.date, fields);
  }
  const dated = new Map<string, Map<string, PayerShare[] | null>>();
  for (const [date, fields] of byDate) {
    const { data, error } = await supabase.rpc('field_split_as_of', { p_field_ids: [...fields], p_on_date: date });
    if (error) throw payerUnavailable();
    const records = assertRpcResult<DatedSplits[]>(data, 'field_split_as_of');
    await verifyImportedHistory(records, date);
    const shares = new Map(records.map((row) => [row.field_id, row.has_split ? readVersionShares(row.payers) : null]));
    if ([...fields].some((fieldId) => !shares.has(fieldId))) throw payerUnavailable();
    dated.set(date, shares);
  }
  return dated;
}

async function officeBatchPayers(jobId: string, passes: BatchPass[], totalAcres: number): Promise<BatchPayers> {
  const { data: saved, count, error } = await supabase.from('job_field_shares')
    .select('field_id, customer_id, split_pct', { count: 'exact' }).eq('job_id', jobId);
  if (error || !saved || saved.length !== count) throw payerUnavailable();
  const overrides = new Map<string, PayerShare[]>();
  for (const row of saved) {
    const shares = overrides.get(row.field_id) ?? [];
    shares.push({ id: row.customer_id, fraction: row.split_pct / 100 });
    overrides.set(row.field_id, shares);
  }
  const dated = await historyForPasses(passes, overrides);
  const acresByPayer = new Map<string, number>();
  for (const pass of passes) {
    // The filed extra payer wins even when that field has since joined the plan.
    const shares = pass.filedExtra ? null : overrides.get(pass.fieldId) ?? dated.get(pass.date)?.get(pass.fieldId);
    for (const payer of shares ?? [{ id: requireCustomerId(pass), fraction: 1 }]) {
      acresByPayer.set(payer.id, (acresByPayer.get(payer.id) ?? 0) + pass.acres * payer.fraction);
    }
  }
  if (acresByPayer.size === 0) throw payerUnavailable();
  const { data: people, error: peopleError } = await supabase.from('customers')
    .select('id, farm_name, account_number, phone').in('id', [...acresByPayer.keys()]);
  if (peopleError || !people || people.length !== acresByPayer.size || people.some((row) => !row.farm_name?.trim())) throw payerUnavailable();
  return {
    customers: people.map((row) => ({ customer_name: row.farm_name!.trim(), account_number: row.account_number })),
    splits: people.map((row) => {
      const acres = acresByPayer.get(row.id) ?? 0;
      return { customerName: row.farm_name!.trim(), acres: Math.round(acres * 10000) / 10000,
        percentOfJob: Math.round((acres / totalAcres) * 10000) / 100, phone: row.phone };
    }),
  };
}

async function crewBatchPayers(jobId: string, passes: BatchPass[]): Promise<BatchPayers> {
  const { data: saved, count, error } = await supabase.from('job_field_shares_crew')
    .select('field_id, customer_id', { count: 'exact' }).eq('job_id', jobId);
  if (error || !saved || saved.length !== count) throw payerUnavailable();
  const savedFields = new Set(saved.map((share) => share.field_id));
  // Historical field splits are office-only. The crew can prove a planned pass only from explicit job shares.
  const plannedIds = new Set(passes.filter((pass) => !pass.filedExtra).map((pass) => pass.fieldId));
  if ([...plannedIds].some((fieldId) => !savedFields.has(fieldId))) throw payerUnavailable();
  const needed = new Set(saved.filter((row) => plannedIds.has(row.field_id)).map((row) => row.customer_id));
  const people = new Map<string, ApplicatorSheetCustomer>();
  for (const row of await fetchJobBilledCustomerRows(jobId)) {
    const name = row.farm_name?.trim();
    if (name && needed.has(row.customer_id)) people.set(row.customer_id, { customer_name: name, account_number: row.account_number });
  }
  if (people.size !== needed.size) throw payerUnavailable();
  const extras = new Set(passes.filter((pass) => pass.filedExtra).map(requireCustomerId));
  const missing = [...extras].filter((id) => !people.has(id));
  if (missing.length > 0) {
    const { data, error: extraError } = await supabase.from('customers_crew')
      .select('id, farm_name, account_number').in('id', missing);
    if (extraError || !data || data.length !== missing.length) throw payerUnavailable();
    for (const row of data) {
      const name = row.farm_name?.trim();
      if (!name) throw payerUnavailable();
      people.set(row.id, { customer_name: name, account_number: row.account_number });
    }
  }
  return { customers: [...people.values()] };
}

export async function readBatchReportPayers(jobId: string, figures: SprayedFigures | null, office: boolean): Promise<BatchPayers | null> {
  if (!figures?.batch?.fieldPayerAcres.length) return null;
  const passes = figures.batch.fieldPayerAcres;
  return office ? officeBatchPayers(jobId, passes, figures.sprayedAcres) : crewBatchPayers(jobId, passes);
}
