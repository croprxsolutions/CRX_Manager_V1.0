// Data for the job's Billing part: read again every time the job's field work is, and every write reloads both, so the panel
// shows the database's state. A write whose answer never came reloads nothing: its dialog stays, to press again safely.
import { useEffect, useRef, useState } from 'react';
import type { FieldJobInvoicesView } from '../../types';
import { chooseFieldJobBilling, neverBilled, readFieldJobBilling, readProblem, saveShownPrices, sendWithRetryKey, type Asked, type BillingProblem, type BillPreview, type PickDraft } from './fieldJobBillingModel';
import type { FieldJobWork } from './fieldWorkReviewModel';
import { useAskOtherRep } from './useAskedFieldWork';

interface Reading { work: FieldJobWork; view: FieldJobInvoicesView | null; preview: BillPreview | null; error: string | null }

/** What was typed for a request, and the version of the job or the set it was typed for. */
export interface Typed { typed: string | null; of: string; /** The price dialog it came from. */ pick?: { asked: Asked; draft: PickDraft } }
/** What the database refused, and what was typed for it. */
export interface Refusal extends Typed { action: string; text: string }

export interface BillingHost {
  work: FieldJobWork; actorId: string; busy: boolean; setBusy: (busy: boolean) => void;
  /** Reads the job's field work again, and with it this panel. */
  load: () => Promise<FieldJobWork | null>;
  /** Kept by the panel around this one: the reload after a refusal can take this one, or the part that was used, off the screen. */
  refusal: Refusal | null; setRefusal: (refusal: Refusal | null) => void;
  /** Told after every read: the rest of the panel asks nothing about a job that is not billed in CRX. */
  setNeverBilled: (never: boolean) => void;
}

export type SendBilling = <T extends { success: boolean }>(action: string, sent: unknown[], call: (key: string) => Promise<T>, typed: Typed) => Promise<BillingProblem | (T & {
  /** As read after the write; null when that read failed. */
  job_status_now: string | null;
})>;
export const isProblem = (answer: unknown): answer is BillingProblem => typeof answer === 'object' && answer !== null && 'unanswered' in answer;

export function useFieldJobBilling(jobId: string, { work, actorId, busy, setBusy, load, setRefusal, setNeverBilled }: BillingHost) {
  const [reading, setReading] = useState<Reading | null>(null);
  /** Set for the one extra read, so that it is not followed by another. */
  const extraRead = useRef(false);
  /** The product Save all prices is at, of how many. */
  const [saving, setSaving] = useState<[number, number] | null>(null);
  /** From the press on, before the buttons are held: a second press starts nothing. */
  const running = useRef(false);
  const { allowed } = useAskOtherRep(() => { running.current = false; });
  /** Another job, another person or a page that was left ends a run of saves. */
  const visit = useRef<object | null>(null);
  useEffect(() => {
    visit.current = {};
    return () => { visit.current = null; };
  }, [jobId, actorId]);
  useEffect(() => {
    let current = true;
    const extra = extraRead.current;
    extraRead.current = false;
    readFieldJobBilling(jobId).then(
      (read) => {
        if (!current) return;
        // Billed or sent back between two of the reads: they do not belong together, so all are read once more.
        const apart = [read.view, read.preview ?? read.view].some((part) => part.status !== work.status);
        if (apart && !extra) {
          extraRead.current = true;
          void load();
          return;
        }
        setNeverBilled(read.preview !== null && neverBilled(read.view, read.preview));
        setReading({ work, ...read, error: null });
      },
      (error: unknown) => {
        const problem = readProblem(error);
        if (current) setReading({ work, view: null, preview: null, error: problem });
      },
    );
    return () => { current = false; };
  }, [jobId, work, load, setNeverBilled]);

  const reload = async () => {
    setBusy(true);
    try { return await load(); } finally { setBusy(false); }
  };
  const recheck = async () => { await reload(); };

  // Every set so far keeps a request new when a job sent back is billed again just as it was.
  const sets = (reading?.view?.earlier_sets.length ?? 0) + (reading?.view?.set ? 1 : 0);
  const send: SendBilling = async (action, sent, call, typed) => {
    await allowed(JSON.stringify([action, ...sent]));
    setBusy(true);
    setRefusal(null);
    try {
      const outcome = await sendWithRetryKey(actorId, action, [jobId, sets, ...sent], call);
      if (!outcome.ok && outcome.problem.unanswered) return outcome.problem;
      const now = await reload();
      if (outcome.ok) return { ...outcome.result, job_status_now: now?.status ?? null };
      setRefusal({ action, text: outcome.problem.text, ...typed });
      return outcome.problem;
    } finally { setBusy(false); }
  };

  /** Every price the job screen gave this rep to save, as they are on screen now: one send, so one question, one wait and one reload. */
  const savePrices = async () => {
    const { view, preview } = reading ?? {};
    const mine = visit.current;
    if (!view || !preview || running.current) return;
    running.current = true;
    const answer = await send('save_shown_prices', [preview.state], () => saveShownPrices({ view, preview }, {
      // The key of a single Save price: after a lost answer either button repeats the same request.
      save: (state, pick) => sendWithRetryKey(actorId, 'choose_field_job_billing', [jobId, sets, state, pick], (key) => chooseFieldJobBilling(jobId, state, pick, key)),
      read: () => readFieldJobBilling(jobId), goOn: () => mine !== null && visit.current === mine, onStep: (number, of) => setSaving([number, of]),
    }), { typed: null, of: preview.state }).finally(() => { running.current = false; });
    setSaving(null);
    if (isProblem(answer) || answer.stopped === null) return;
    const unread = answer.job_status_now === null ? ' The job could not be read again, so refresh it before going on.' : '';
    setRefusal({ action: 'save_shown_prices', text: answer.stopped + unread, typed: null, of: preview.state });
  };

  return { reading, waiting: busy || reading?.work !== work, recheck, send, saving, savePrices };
}
