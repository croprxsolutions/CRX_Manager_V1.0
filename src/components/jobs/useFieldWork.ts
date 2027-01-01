// Data for the office's Field work review: reads the job's passes, tank details and usage, and sends every write. The rules
// live in the database functions; a write always reloads, so the panel shows the database's state.
// shortcut: these RPCs are not in the generated Database types yet; switch to typed rpc calls once
// src/types/supabase.ts is regenerated from staging.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '../ui/Toast';
import { readStored, removeStored, writeStored } from '../../hooks/useIdempotencyKey';
import { useLatestRef } from '../../hooks/useLatestRef';
import { markedRecordNumber } from '../../lib/beingCorrected';
import { assertRpcResult, supabaseUntyped } from '../../lib/db';
import { generateIdempotencyKey, getIdempotencyBindingRejection, isDefinitiveRpcRejection } from '../../lib/idempotency';
import { fetchAllRowsForIds, LIST_CHANGED_WHILE_LOADING } from '../../lib/pagedRead';
import { tankCode } from '../field-app/tankCode';
import { fieldWorkErrorMessage, finishBlockers, type FieldJobWork } from './fieldWorkReviewModel';
import { distinctLabels, READ_BATCH, readFieldWorkDetails, reportFailedRead, type FieldWorkDetails } from './fieldWorkDetails';
import { when, type FieldJobUsage } from './fieldJobUsageModel';
import type { Refusal } from './useFieldJobBilling';
import type { JobStatus } from '../../types';

export type Ok = { success?: boolean };
/** Sends one write: `call` runs the RPC with the retry key and returns its checked result. */
export type Send = (rpc: string, call: (key: string) => Promise<Ok>, scope: unknown[], done: string) => Promise<boolean>;
/** Each call site checks its own reply (assertRpcResult) so the repo's RPC scan can match call and check. */
export const replyOf = ({ error }: { error: { message: string } | null }) => { if (error) throw error; };

/** The status this person's own write gave the job, and whether it is now ended with nothing sprayed (left out: not changed by the write). */
export type JobWritten = (jobId: string, status: JobStatus, endedUnsprayed?: boolean) => void;
/** What a read found: the job's status, and whether it is ended with nothing sprayed (undefined: that could not be read). */
export type JobRead = (jobId: string, status: string, endedUnsprayed: boolean | undefined) => void;

/** A spray record whose typed lots a correction cleared, with its products that have no lot now. */
export interface LotsToEnter { id: string; record_number: string; missing: string[] }

export interface UsageReading {
  usage: FieldJobUsage;
  /** Products a tank held that are not on the job's own list, with their stock unit. */
  otherProducts: Map<string, { name: string; unit: string | null }>;
  /** null when the read failed: the panel says so instead of showing none. */
  lots: LotsToEnter[] | null;
}

interface FiledRecordRow {
  id: string; record_number: string; being_corrected: boolean; product_data: { product_id: string | null; product_name: string }[] | null;
}

/** Records a finished correction listed for lot review that still exist and still have a product without a lot. The list does
 *  not say which products had lots, so one that never had any is named too: better than dropping one that did. */
async function readLotsToEnter(jobId: string): Promise<LotsToEnter[]> {
  const corrections = await supabaseUntyped.from('field_job_corrections').select('lots_to_review', { count: 'exact' }).eq('job_id', jobId);
  if (corrections.error) throw corrections.error;
  const listed = (corrections.data ?? []) as { lots_to_review: { application_record_id: string }[] | null }[];
  // One job is corrected a few times, so one read holds them all; a reply that was cut short must not pass for the whole list.
  if (listed.length !== corrections.count) throw new Error(LIST_CHANGED_WHILE_LOADING);
  const ids = [...new Set(listed.flatMap((row) => (row.lots_to_review ?? []).map((record) => record.application_record_id)))];
  const records: FiledRecordRow[] = [];
  const entered = new Set<string>();
  for (let at = 0; at < ids.length; at += READ_BATCH) {
    const batch = ids.slice(at, at + READ_BATCH);
    const [filed, lots] = await Promise.all([
      fetchAllRowsForIds<FiledRecordRow, string>(batch, (chunk, from, to) => supabaseUntyped.from('application_records')
        .select('id, record_number, being_corrected, product_data', { count: 'exact' }).in('id', chunk).order('id').range(from, to)),
      fetchAllRowsForIds<{ id: string; application_record_id: string; product_id: string }, string>(batch, (chunk, from, to) => supabaseUntyped.from('application_record_lots')
        .select('id, application_record_id, product_id', { count: 'exact' }).in('application_record_id', chunk).order('id').range(from, to)),
    ]);
    if (filed.error) throw filed.error;
    if (lots.error) throw lots.error;
    records.push(...filed.data ?? []);
    for (const row of lots.data ?? []) entered.add(`${row.application_record_id}:${row.product_id}`);
  }
  // A line without a catalog product cannot carry a lot; the lot editor leaves it out as well.
  return records
    .map(({ id, product_data, ...record }) => ({
      // Lots wait while a later correction is open, so its records carry the mark here too.
      id, record_number: markedRecordNumber(record),
      missing: [...new Map((product_data ?? []).filter((p) => p.product_id && !entered.has(`${id}:${p.product_id}`)).map((p) => [p.product_id, p.product_name])).values()],
    }))
    .filter((record) => record.missing.length > 0)
    .sort((a, b) => a.record_number.localeCompare(b.record_number));
}

async function readOtherProducts(ids: string[]): Promise<UsageReading['otherProducts']> {
  if (ids.length === 0) return new Map();
  const read = await supabaseUntyped.from('products').select('id, product_name, inventory_unit').in('id', [...new Set(ids)]);
  if (read.error) throw read.error;
  return new Map(((read.data ?? []) as { id: string; product_name: string; inventory_unit: string | null }[])
    .map((p) => [p.id, { name: p.product_name, unit: p.inventory_unit }]));
}

async function readUsage(jobId: string): Promise<UsageReading> {
  const { data, error } = await supabaseUntyped.rpc('get_field_job_usage', { p_job_id: jobId });
  if (error) throw error;
  const usage = assertRpcResult<FieldJobUsage>(data, 'get_field_job_usage');
  const listed = new Set(usage.products.map((p) => p.product_id));
  const others = usage.tanks.flatMap((tank) => tank.contents.map((c) => c.product_id)).filter((id) => !listed.has(id));
  const [otherProducts, lots] = await Promise.all([
    readOtherProducts(others).catch((error: unknown) => { reportFailedRead('readOtherProducts', error); return new Map() as UsageReading['otherProducts']; }),
    usage.corrections.length > 0 ? readLotsToEnter(jobId).catch((error: unknown) => { reportFailedRead('readLotsToEnter', error); return null; }) : [],
  ]);
  return { usage, otherProducts, lots };
}

/** The close check's refusal the reader does not list yet: a counted pass sprayed from a tank that holds only water. */
function waterOnlyBlockers(work: FieldJobWork, details: FieldWorkDetails | null): string[] {
  // Finish correction checks only the passes it files again, so there the database's own refusal decides.
  if (work.status !== 'scheduled' && work.status !== 'in_progress') return [];
  const sprayed = new Set(work.passes.filter((p) => p.review_decision !== 'removed' && Number(p.applied_acres) > 0)
    .flatMap((p) => p.segments.filter((s) => Number(s.applied_acres) > 0).map((s) => s.load_id)));
  return [...sprayed].flatMap((id) => {
    const tank = details?.tanks.get(id);
    return tank?.noProduct
      ? [`${tankCode(id)}, mixed ${when(tank.confirmedAt)}, holds only water. An admin can correct the amounts in the tank, or its passes can be removed.`]
      : [];
  });
}

function finishReasons(work: FieldJobWork, details: FieldWorkDetails | null): string[] {
  const labels = distinctLabels(work.fields.map((f) => ({ id: f.field_id, name: f.field_name })), details?.fieldTags ?? new Map());
  return finishBlockers(work, (field) => labels.get(field.field_id) ?? field.field_name);
}

/** The retry key of a pass being added already saved an earlier version of it, whose reply never arrived. */
const savedEarlier = (rpc: string, error: unknown) => rpc === 'save_field_work_pass'
  && (getIdempotencyBindingRejection(error) === 'intent' || /^FIELD_WORK_IDEMPOTENCY_REUSED(?::|$)/.test(String((error as { message?: unknown } | null)?.message)));

function failureText(rpc: string, error: unknown): string {
  // The pass save before 20270504200000 does not know "keep", and refuses it.
  if (/^FIELD_PASS_RUP_INVALID: Restricted-use answers must be an array/.test(String((error as { message?: unknown } | null)?.message))) {
    return 'Changing a pass is not available: the database needs its update first. This try changed nothing.';
  }
  if (savedEarlier(rpc, error)) return 'This pass was saved the first time you pressed Save. Check it in the list. If this is another pass, press Save again.';
  // No answer is not a refusal. The key is kept, so the same pass sent again returns the first result.
  if (rpc === 'save_field_work_pass' && !isDefinitiveRpcRejection(error)) {
    return 'No answer came back, so the pass may already be saved. Check the list. Pressing Save again cannot save it twice.';
  }
  return fieldWorkErrorMessage(error);
}

/** Records that stand alone: only their own success settles them, so their retry keys outlive other saves, leaving the job and,
 *  in this browser tab, a page reload (for the 10 minutes useIdempotencyKey keeps one). */
const STANDS_ALONE = new Set(['save_field_job_label_note', 'confirm_field_job_zero_price']);
/** Scope of a pass being added. It stands alone too: nothing else says whether an add without an answer was saved. */
export const addPassScope = (jobId: string) => ['save_field_work_pass', jobId, 'new'];
const standsAlone = (rpc: string, scope: unknown[]) => STANDS_ALONE.has(rpc) || (rpc === 'save_field_work_pass' && scope[2] === 'new');
const standaloneKeys = new Map<string, string>();

/** Reads the job's work (and creator) and sends writes; every write reloads, so the panel shows the database's state.
 *  `onRead`: told the job's status, and whether it ended with nothing sprayed, after every read. */
export function useFieldWork(jobId: string, actorId: string, onRead?: JobRead) {
  const { toast } = useToast();
  const [work, setWork] = useState<FieldJobWork | null>(null);
  const [createdBy, setCreatedBy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // null = the tank and field details could not load; the panel then refuses decisions that need them.
  const [details, setDetails] = useState<FieldWorkDetails | null>(null);
  // Planned vs actual, corrections and billing. A failed read shows its own message and leaves the pass review working.
  const [reading, setReading] = useState<UsageReading | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);
  /** The work the usage was read with. The work does not wait for it; what is decided from usage does. */
  const [usageOf, setUsageOf] = useState<FieldJobWork | null>(null);
  const usageRead = useRef<Promise<FieldJobUsage | null>>(Promise.resolve(null));
  const tellRead = useLatestRef(onRead);
  /** What Billing was refused last. Here, because the reload after it can take Billing off the screen. */
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  // One retry key per operation and payload, kept until a confirmed success: a double click or a lost reply replays the
  // same request, and a changed payload (or a pass's new entry_version after a reload) is a new request.
  const keys = useRef(new Map<string, string>());

  // Only the newest read may set the panel, so a slow earlier reply cannot undo a later one.
  const latestLoad = useRef(0);
  const load = useCallback(async (): Promise<FieldJobWork | null> => {
    const mine = ++latestLoad.current;
    try {
      const creatorRead = supabaseUntyped.from('jobs').select('created_by, field_ended_unsprayed_at').eq('id', jobId).maybeSingle();
      const { data, error } = await supabaseUntyped.rpc('get_field_job_work', { p_job_id: jobId });
      const creator = await creatorRead;
      if (mine !== latestLoad.current) return null;
      // Only batch jobs have field passes; the reader refuses every other job, which simply has no panel.
      if (error && /^FIELD_WORK_BATCH_ONLY(?::|$)/.test(String(error.message))) {
        setWork(null);
        setLoadError(null);
        return null;
      }
      if (error) throw error;
      const read = assertRpcResult<FieldJobWork>(data, 'get_field_job_work');
      let failed: string | null = null;
      const usageLands = readUsage(jobId).catch((thrown: unknown) => { reportFailedRead('readUsage', thrown); failed = fieldWorkErrorMessage(thrown); return null; });
      usageRead.current = usageLands.then((usage) => usage?.usage ?? null);
      const more = await readFieldWorkDetails(jobId, read).catch(() => null);
      if (mine !== latestLoad.current) return null;
      const fresh = { ...read, close_blockers: [...read.close_blockers, ...waterOnlyBlockers(read, more), ...finishReasons(read, more)] };
      setDetails(more);
      void usageLands.then((usage) => {
        if (mine !== latestLoad.current) return;
        setReading(usage);
        setUsageError(failed);
        setUsageOf(fresh);
      });
      // A failed creator read only hides Remove on other people's passes; the database decides on submit either way.
      const row = creator.error ? null : creator.data as { created_by: string | null; field_ended_unsprayed_at?: string | null } | null;
      setCreatedBy(row?.created_by ?? null);
      setWork(fresh);
      setLoadError(null);
      tellRead.current?.(jobId, fresh.status, row?.field_ended_unsprayed_at === undefined ? undefined : row.field_ended_unsprayed_at !== null);
      return fresh;
    } catch (thrown) {
      // A failed read replaces the whole panel with the error, so no stale button stays clickable.
      if (mine === latestLoad.current) setLoadError(fieldWorkErrorMessage(thrown));
      return null;
    }
  }, [jobId, tellRead]);

  useEffect(() => { void load(); }, [load]);

  const send: Send = async (rpc, call, scope, done) => {
    const alone = standsAlone(rpc, scope);
    const store = alone ? standaloneKeys : keys.current;
    const id = JSON.stringify(alone ? [actorId, ...scope] : scope);
    let key = store.get(id) ?? (alone ? readStored(id).key : null);
    if (!key) {
      key = generateIdempotencyKey(String(scope[0]), actorId);
      if (alone) writeStored(id, key, Date.now());
    }
    store.set(id, key);
    // Only this request's own key: a late reply must not take away the key of a newer one.
    const settled = () => {
      if (store.get(id) === key) store.delete(id);
      if (alone && readStored(id).key === key) removeStored(id);
    };
    setBusy(true);
    let succeeded = false;
    let landedEarlier = false;
    try {
      if ((await call(key)).success !== true) throw new Error(`The change was not recorded (${rpc}). Reload the job and try again.`);
      // A confirmed success moves the job on; a key kept from an earlier lost reply would now replay a stale request.
      settled();
      keys.current.clear();
      succeeded = true;
      setRefusal(null);
      toast('success', done);
    } catch (error) {
      landedEarlier = savedEarlier(rpc, error);
      toast('error', failureText(rpc, error));
    } finally {
      // The key of a pass that landed earlier goes only once the list was read and can show that pass.
      if (await load() && landedEarlier) settled();
      setBusy(false);
    }
    return succeeded;
  };

  // Refresh holds the buttons until the new read lands, so nothing is sent with a version the screen is replacing.
  const refresh = async () => {
    setBusy(true);
    try { await load(); } finally { setBusy(false); }
  };

  return { work, details, reading, usageError, usageBusy: busy || usageOf !== work, usageRead, refusal, setRefusal, createdBy, loadError, busy, setBusy, load, refresh, send };
}
