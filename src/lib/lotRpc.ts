// B1 Lot Capture & Trace — typed data-access helpers.
//
// Thin wrapper over the application_record_lots table and its three RPCs
// (get_recent_lots_for_product / set_application_record_lots / get_lot_application_trace),
// introduced by migration 20260622170000 (applied live 2026-06-23). Now that supabase.ts
// is regenerated from the live schema, these are first-class typed supabase.from()/.rpc()
// calls. Kept as named helpers so call sites stay terse and every RPC stays covered by the
// assertRpcResult contract (eslint require-assert-rpc-result + the assertRpcCoverage test).

import { supabase, assertRpcResult } from './db';
import { fetchAllRows, pageWithList } from './pagedRead';
import type { Json } from '../types/supabase';
import type {
  ApplicationRecordLot,
  ApplicationRecordLotInput,
  LotApplicationTraceRow,
  RecentLotForProduct,
  SetApplicationRecordLotsResult,
} from '../types';

export type ExistingLotRow = Pick<
  ApplicationRecordLot,
  'id' | 'product_id' | 'lot_number' | 'source_receiving_record_id' | 'quantity_from_lot' | 'unit'
>;

export interface SaveRecordLotsArgs {
  p_application_record_id: string;
  p_lots: ApplicationRecordLotInput[];
  p_performed_by: string;
  p_expected_lots: Record<string, string | null>;
  p_idempotency_key: string;
}

/** Existing lots for one application record (empty array when none / RLS-filtered). */
export async function fetchRecordLots(recordId: string): Promise<ExistingLotRow[]> {
  const { data, error } = await supabase
    .from('application_record_lots')
    .select('id, product_id, lot_number, source_receiving_record_id, quantity_from_lot, unit')
    .eq('application_record_id', recordId);
  if (error) throw error;
  return (data ?? []) as ExistingLotRow[];
}

/** Recent received lots for a product — the application-time suggestion dropdown. */
export async function fetchRecentLots(productId: string): Promise<RecentLotForProduct[]> {
  const { data, error } = await supabase.rpc('get_recent_lots_for_product', { p_product_id: productId });
  if (error) throw error;
  return assertRpcResult<RecentLotForProduct[]>(data, 'get_recent_lots_for_product');
}

/** Replace-all save of an application record's lots via the validated SECURITY DEFINER RPC. */
export async function saveRecordLots(args: SaveRecordLotsArgs): Promise<SetApplicationRecordLotsResult> {
  const { data, error } = await supabase.rpc('set_application_record_lots', {
    p_application_record_id: args.p_application_record_id,
    p_lots: args.p_lots as unknown as Json,
    p_performed_by: args.p_performed_by,
    p_expected_lots: args.p_expected_lots,
    p_idempotency_key: args.p_idempotency_key,
  });
  if (error) throw error;
  return assertRpcResult<SetApplicationRecordLotsResult>(data, 'set_application_record_lots');
}

/**
 * Recall / compliance trace: every application that used a lot (case-insensitive match). Read page by page: one request
 * is silently cut off at the server's row cap, and a recall must never miss an application. The rows have no id, so they
 * are sorted by everything that tells two of them apart.
 */
export async function traceLot(lotNumber: string): Promise<LotApplicationTraceRow[]> {
  const { data, error } = await fetchAllRows<LotApplicationTraceRow>((from, to) => pageWithList(supabase
    .rpc('get_lot_application_trace', { p_lot_number: lotNumber }, { count: 'exact' })
    .order('application_date', { ascending: false }).order('record_number').order('product_name')
    .order('application_record_id').order('product_id').order('lot_cleared').order('customer_id').order('field_names')
    .order('lot_number').order('source_receiving_record_id').order('quantity_from_lot').order('unit')
    .range(from, to)));
  if (error) throw error;
  return assertRpcResult<LotApplicationTraceRow[]>(data, 'get_lot_application_trace');
}

/**
 * How many applications a trace found. One record is one application, however many of its products carry the lot, except
 * that a pass a correction moved shares one record across its old and new fields, and a recall counts each. The database
 * returns a cleared row only for a field and customer the record no longer has the lot on, so each cleared row of a
 * product is another field even when two fields have the same name.
 */
export function countTracedApplications(rows: LotApplicationTraceRow[]): number {
  const records = new Map<string, { places: Set<string>; live: Set<string>; cleared: Map<string, number> }>();
  for (const row of rows) {
    const record = records.get(row.application_record_id) ?? { places: new Set(), live: new Set(), cleared: new Map() };
    records.set(row.application_record_id, record);
    record.places.add(JSON.stringify([row.field_names, row.customer_id]));
    if (row.lot_cleared) record.cleared.set(row.product_id, (record.cleared.get(row.product_id) ?? 0) + 1);
    else record.live.add(row.product_id);
  }
  let total = 0;
  for (const { places, live, cleared } of records.values()) {
    const perProduct = [...cleared].map(([product, count]) => count + (live.has(product) ? 1 : 0));
    total += Math.max(places.size, ...perProduct);
  }
  return total;
}
