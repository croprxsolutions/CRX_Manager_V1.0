import { useCallback, useRef } from 'react';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { INVOICES_POSTABLE } from '../../lib/costFields';
import { assertRpcResult, hasRpcCode, RpcErrorCodes, sanitizeError, supabaseUntyped } from '../../lib/db';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import { isOpenDraft, isRemovedMember, type SplitMember } from './splitDraftMembers';
import { memberNames } from './splitMembersRead';

/** One save_field_app_split_invoice request, without its retry key. */
export interface SplitSaveArgs {
  p_billing_set_id: string | null;
  p_source_job_id: string | null;
  p_invoice: Record<string, unknown>;
  p_fields: Array<{ field_id: string; applied_acres: number }>;
  p_lines: Record<string, unknown>[];
  p_performed_by: string;
  p_application_service_id: null;
}
interface SplitSaveReceipt { billing_set_id: string; invoice_group_id: string }
interface SentSave { args: SplitSaveArgs; jobLabel: string; wallMs: number; upMs: number }
/** A save whose reply was lost, once its receipt has named the split it made. */
interface FirstSave { setId: string; jobId: string | null; jobLabel: string; /** Its invoice numbers, once read. */ names?: string; gone?: boolean }

/** Why a save stopped, in full, for the page to keep on screen. */
export class SplitSaveStop extends Error {
  constructor(
    message: string,
    /** The split to open and look at. */
    readonly setId?: string,
    /** The first save's job. The job search no longer lists it, so the page offers a button to choose it again. */
    readonly backToJob?: { id: string; label: string },
  ) { super(message); }
}

const TIMEOUT_MS = 30_000;
/** The server keeps a receipt for 24 hours; after that the same key would save a second split. Stop well short. */
const RECEIPT_MS = 20 * 60 * 60 * 1000;
/** Either clock is enough: the device's can be set back, and the page's own can pause while the computer sleeps. */
const sentNow = () => ({ wallMs: Date.now(), upMs: performance.now() });
const isTooOld = (s: SentSave) => Date.now() - s.wallMs > RECEIPT_MS || performance.now() - s.upMs > RECEIPT_MS;

const NO_ANSWER = 'No answer came back, so this Save may have gone through. Press Save again before you leave or reload this page: only this page can check.';
const NOT_CHECKED = 'Nothing was saved this time. An earlier Save of this split went through, but it could not be checked. Press Save to try again.';
const NOT_READ = 'This split was saved, but it could not be checked. Press Save to check it again.';
const LOST_TRACK = 'Nothing was saved this time. An earlier Save of this split may have gone through, and this page can no longer check it. Look for it in Field Invoices before you reload this page and start again.';
const LEFT_DURING_SAVE = 'You left a split invoice before its Save was answered, so it may have been saved. Look in Field Invoices before you start it again.';
const START_OTHER = 'To bill something else, reload this page and start a new split.';

const notChecked = (error: unknown) =>
  (error instanceof SplitSaveStop ? error : new SplitSaveStop(isDefinitiveRpcRejection(error) ? `${NOT_CHECKED} (${sanitizeError(error)})` : NOT_CHECKED));

async function send(args: SplitSaveArgs, key: string): Promise<SplitSaveReceipt> {
  const { data, error } = await supabaseUntyped.rpc('save_field_app_split_invoice', { ...args, p_idempotency_key: key })
    .abortSignal(AbortSignal.timeout(TIMEOUT_MS));
  if (error) throw error;
  return assertRpcResult<SplitSaveReceipt>(data, 'save_field_app_split_invoice');
}

/** Asks which of the unanswered saves the server kept. Call only once it has said the key is used: then nothing is saved. */
async function findFirstSave(sent: SentSave[], key: string): Promise<FirstSave> {
  for (const one of [...sent].reverse()) {
    if (sent.some(isTooOld)) break;
    try {
      const receipt = await send(one.args, key);
      return { setId: receipt.billing_set_id, jobId: one.args.p_source_job_id, jobLabel: one.jobLabel };
    } catch (error) {
      if (!hasRpcCode(error, RpcErrorCodes.IDEMPOTENCY_PAYLOAD_CONFLICT)) throw error;
    }
  }
  throw new SplitSaveStop(LOST_TRACK);
}

async function readDraft(setId: string) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const [lines, invoices] = await Promise.all([
    supabaseUntyped.from('field_app_billing_lines').select('created_at').eq('billing_set_id', setId).abortSignal(signal),
    supabaseUntyped.from(INVOICES_POSTABLE).select('id, customer_id, invoice_number, status, deleted_at, updated_at')
      .eq('field_app_billing_set_id', setId).not('invoice_group_id', 'is', null).order('invoice_number').abortSignal(signal),
  ]);
  if (lines.error) throw lines.error;
  if (invoices.error) throw invoices.error;
  if (!Array.isArray(lines.data) || !Array.isArray(invoices.data)) throw new Error('The saved split could not be read');
  const members = invoices.data as Array<SplitMember & { updated_at: string }>;
  const live = members.filter((m) => !isRemovedMember(m));
  // One save gives its lines and every invoice the same time, so any later change to an invoice shows.
  const savedAt = (lines.data[0] as { created_at?: string } | undefined)?.created_at;
  return {
    names: memberNames(live.length > 0 ? live : members),
    /** Every invoice was cancelled, deleted or voided. Never true when none could be read. */
    gone: members.length > 0 && live.length === 0,
    posted: live.some((m) => !isOpenDraft(m)),
    untouched: !!savedAt && members.length > 0 && members.every((m) => isOpenDraft(m) && m.updated_at === savedAt),
  };
}

const firstWent = (first: FirstSave) =>
  `An earlier Save of this split went through${first.jobId ? ` for ${first.jobLabel}` : ' without a source job'} (${first.names || 'invoices not shown'})`;

/** Where a save may go now that the first one is known: its split, a new split (null), or nowhere (throws what to do). */
async function whereToSave(first: FirstSave, jobId: string | null, jobLabel: string, isAdmin: boolean): Promise<string | null> {
  const draft = await readDraft(first.setId).catch((error) => { throw notChecked(error); });
  Object.assign(first, { names: draft.names, gone: draft.gone });
  const went = `Nothing was saved this time. ${firstWent(first)}`;
  const cancelIt = isAdmin ? 'Open that split and use Cancel draft' : 'Ask an admin to open that split and use Cancel draft';
  const stop = (text: string, back = false) => new SplitSaveStop(text, first.setId, back ? { id: first.jobId!, label: first.jobLabel } : undefined);

  if (!first.jobId) {
    // Mason, 2026-12-22: a draft without a job is never overwritten; an admin cancels it, then staff start again.
    if (draft.gone) return null;
    throw stop(draft.posted
      ? `${went} and has been posted since. Do not bill this work again. Your latest changes may not be on it. ${isAdmin ? 'Review that split first.' : 'Ask an admin to review that split first.'}`
      : `${went}. Do not post it.${draft.untouched ? '' : ' It has been changed since, so check it first.'} ${cancelIt}. Keep this page open: once it is cancelled, press Save here to start a new split with what is on this page.`);
  }
  if (draft.gone) throw stop(`${went}, and has been cancelled or voided since. ${first.jobLabel} can’t go on a split again. Bill it as a regular field invoice. ${START_OTHER}`);
  if (draft.posted) throw stop(`${went}, and has been posted since. Do not bill ${first.jobLabel} again. Open that split to check it: your latest changes may not be on it. If they are missing, ${isAdmin ? 'correct' : 'ask an admin to correct'} the posted invoices. ${START_OTHER}`);
  if (!draft.untouched) throw stop(`${went}, and has been changed since. This page did not save over it. Open that split to check it: your latest changes may not be on it. If they are missing, don’t post it. ${cancelIt}, then bill ${first.jobLabel} as a regular field invoice: after that it can’t go on a split again. ${START_OTHER}`);
  if (jobId !== first.jobId) {
    throw stop(`${went}, and a saved split can’t change its job. To correct that split, go back to ${first.jobLabel}, make this page right for it, then press Save. To bill ${jobId ? jobLabel : 'work without a job'}, reload this page and start a new split. Don’t cancel the first split to do this: ${first.jobLabel} could never go on a split again.`, true);
  }
  return first.setId;
}

/** Null when no save is running; otherwise waiting for its answer, or answered and still reading what to show. */
export type SaveProgress = null | 'waiting' | 'saved' | 'refused';

/**
 * Saves a split invoice, and finds out what an earlier save did when its reply was lost (#2912).
 *
 * The server refuses a used key carrying a changed request without saying what it stored, but still answers the
 * original request with the first save's receipt. Contract: docs/plans/2026-12-22-split-save-lost-reply-CONTRACT.md.
 */
export function useSplitSave(userId: string, isAdmin: boolean) {
  const { getKey, resetKey } = useIdempotencyKey('save_field_app_split_invoice', userId);
  /** Every save sent under the current key and not answered: any of them may be the one the server kept. */
  const unanswered = useRef<SentSave[]>([]);
  const first = useRef<FirstSave | null>(null);
  /** The split this page last saved, with the job it was saved with: the page's job box may say another one by now. */
  const saved = useRef<FirstSave | null>(null);

  /** What an earlier save left open, for the page to keep up after a refusal; null when nothing is. */
  const openNote = useCallback((): SplitSaveStop | null => {
    const known = first.current?.gone ? null : first.current;
    if (unanswered.current.length > 0) return new SplitSaveStop(known ? `${NO_ANSWER} ${firstWent(known)}.` : NO_ANSWER, known?.setId);
    return known && new SplitSaveStop(`${firstWent(known)}. What you changed since is not on it. Fix the problem, then press Save again.`, known.setId);
  }, []);
  /** What to say once the page is left, or null when nothing is open. `saving` is how far a save still running has got. */
  const leaveNote = useCallback((saving: SaveProgress): string | null => {
    if (saving !== 'waiting' && !openNote()) {
      if (saving === 'saved') return 'The split invoice you just left was saved as a draft.';
      return saving && 'The last Save of the split invoice you just left was refused, so your latest changes to it were not saved.';
    }
    const names = first.current?.gone ? '' : first.current?.names;
    return names ? `You left a split invoice before your latest changes to it were saved for certain. An earlier Save of it went through (${names}). Look at those invoices before you start it again.` : LEFT_DURING_SAVE;
  }, [openNote]);

  const settle = (known: FirstSave | null) => { unanswered.current = []; first.current = known; resetKey(); };

  /**
   * `hasLeft` says the page is gone: checks may still be running then, and nothing more may be written.
   * `closedBefore` says this press was already refused once because its split was closed, so it is not tried a third time.
   */
  const save = async (args: SplitSaveArgs, jobLabel: string, hasLeft: () => boolean, closedBefore = false): Promise<SplitSaveReceipt> => {
    const earlier = unanswered.current;
    if (earlier.some(isTooOld)) throw new SplitSaveStop(LOST_TRACK);
    const setId = first.current ? await whereToSave(first.current, args.p_source_job_id, jobLabel, isAdmin) : args.p_billing_set_id;
    if (hasLeft()) throw new SplitSaveStop(NOT_CHECKED);
    const request = { ...args, p_billing_set_id: setId };
    unanswered.current = [...earlier, { args: request, jobLabel, ...sentNow() }];
    let receipt: SplitSaveReceipt;
    try {
      receipt = await send(request, getKey());
    } catch (error) {
      if (!isDefinitiveRpcRejection(error)) throw openNote();
      // A refusal stored nothing for this request; the earlier ones are still unanswered.
      unanswered.current = earlier;
      // The server looks for the key before the split's state, so "closed" means it never kept any of the earlier ones either:
      // what is left is the split they were for. Look at it, then start a new one or say what to do (#4430).
      const split = first.current ?? (earlier.length > 0 ? saved.current : null);
      if (split && !closedBefore && hasRpcCode(error, RpcErrorCodes.SPLIT_DRAFT_CLOSED)) {
        settle(split);
        return save(args, jobLabel, hasLeft, true);
      }
      if (earlier.length === 0 || !hasRpcCode(error, RpcErrorCodes.IDEMPOTENCY_PAYLOAD_CONFLICT)) throw error;
      settle(await findFirstSave(earlier, getKey()).catch((e) => { throw notChecked(e); }));
      return save(args, jobLabel, hasLeft, closedBefore);
    }
    // This may be the first save's own answer, so its draft may have been changed, posted or cancelled since.
    const draft = earlier.length > 0 ? await readDraft(receipt.billing_set_id).catch(() => { throw new SplitSaveStop(NOT_READ, receipt.billing_set_id); }) : null;
    settle(null);
    if (draft && !draft.untouched) {
      const known = { setId: receipt.billing_set_id, jobId: args.p_source_job_id, jobLabel };
      settle(known);
      // Cancelled since, and without a job: this press starts the new split. Anything else stops here with what to do.
      await whereToSave(known, known.jobId, jobLabel, isAdmin);
      return save(args, jobLabel, hasLeft, closedBefore);
    }
    saved.current = { setId: receipt.billing_set_id, jobId: args.p_source_job_id, jobLabel };
    return receipt;
  };

  return { save, openNote, leaveNote };
}
