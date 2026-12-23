// B1 Lot Capture & Trace — typed data-access helpers.
//
// Thin wrapper over the application_record_lots table and its three RPCs
// (get_recent_lots_for_product / get_application_record_lot_state / set_application_record_lots / get_lot_application_trace),
// introduced by migration 20260622170000 (applied live 2026-06-23). Now that supabase.ts
// is regenerated from the live schema, these are first-class typed supabase.from()/.rpc()
// calls. Kept as named helpers so call sites stay terse and every RPC stays covered by the
// assertRpcResult contract (eslint require-assert-rpc-result + the assertRpcCoverage test).

import { supabase, assertRpcResult } from './db';
import { fetchAllRows, pageWithList } from './pagedRead';
import type { Json } from '../types/supabase';
import type {
  ApplicationRecordLotInput,
  ApplicationRecordLotState,
  LotApplicationTraceRow,
  RecentLotForProduct,
  SetApplicationRecordLotsResult,
} from '../types';

export interface SaveRecordLotsArgs {
  p_application_record_id: string;
  p_lots: ApplicationRecordLotInput[];
  p_performed_by: string;
  p_expected_lots: Record<string, string | null>;
  /** The record version the editor read; the database refuses the save if the spray record changed since. */
  p_expected_record_version: string;
  p_idempotency_key: string;
}

/**
 * What the lot editor opens on, read in one snapshot: the spray record as filed now (its products and its "being corrected"
 * mark), its lots, and the version to send back with the save.
 */
export async function fetchRecordLotState(recordId: string): Promise<ApplicationRecordLotState> {
  const { data, error } = await supabase.rpc('get_application_record_lot_state', { p_application_record_id: recordId });
  if (error) throw error;
  return assertRpcResult<ApplicationRecordLotState>(data, 'get_application_record_lot_state');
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
    p_expected_record_version: args.p_expected_record_version,
    p_idempotency_key: args.p_idempotency_key,
  });
  if (error) throw error;
  return assertRpcResult<SetApplicationRecordLotsResult>(data, 'set_application_record_lots');
}

/**
 * Recall / compliance trace: every application that used a lot (case-insensitive match). Read page by page: one request
 * is silently cut off at the server's row cap, and a recall must never miss an application. The rows have no id, so they
 * are sorted by everything that tells two of them apart, using only columns the search had before 2.5: the app must keep
 * working if that database change is undone.
 */
export async function traceLot(lotNumber: string): Promise<LotApplicationTraceRow[]> {
  const { data, error } = await fetchAllRows<LotApplicationTraceRow>((from, to) => pageWithList(supabase
    .rpc('get_lot_application_trace', { p_lot_number: lotNumber }, { count: 'exact' })
    .order('application_date', { ascending: false }).order('record_number').order('product_name')
    .order('application_record_id').order('product_id').order('customer_id').order('field_names')
    .order('lot_number').order('source_receiving_record_id').order('quantity_from_lot').order('unit')
    .range(from, to)));
  if (error) throw error;
  return assertRpcResult<LotApplicationTraceRow[]>(data, 'get_lot_application_trace');
}
