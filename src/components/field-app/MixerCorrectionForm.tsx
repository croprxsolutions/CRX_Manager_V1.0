import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import Button from '../ui/Button';
import MixerAlreadyOnTank from './MixerAlreadyOnTank';
import MixerInputRows from './MixerInputRows';
import MixerLineButtons from './MixerLineButtons';
import {
  amountBoxId, currentInputs, draftFromInputs, draftFromRecipe, draftProblems, needsPlan, openLines, sameProductRows, toRequest, unlistedProducts, unplannedInput, withPlannedProduct,
  type DraftInput,
} from './mixerLoadDraft';
import { isJobNotMixable, loadClosedRecipe, loadRecipe, type Choice, type FieldLoad, type LoadInputRequest, type RecipeLine } from './mixerTabletApi';

const RETRY = 'min-h-11 px-2 font-semibold underline disabled:cursor-not-allowed disabled:opacity-50';

interface MixerCorrectionFormProps {
  load: FieldLoad;
  products: Choice[];
  warehouses: Choice[];
  saving: boolean;
  onCancel: () => void;
  onCorrect: (reason: string, inputs: LoadInputRequest[]) => void;
}

/** One job's plan as a mixer may read it: its lines, or that the job has closed, or that the read failed. */
async function readJobPlan(jobId: string) {
  try {
    return { jobId, lines: await loadRecipe([jobId]), failed: false, closed: false };
  } catch (error) {
    const closed = isJobNotMixable(error);
    return { jobId, lines: [] as RecipeLine[], failed: !closed, closed };
  }
}

/**
 * Fix what a saved tank says went in, or put on a product that was left off. A saved row keeps its line, supplier and
 * warehouse, and an added one never takes them from a product's name: it comes from its own planned line's button, or it is
 * CRX stock nobody planned. A product the tank has already is asked about first, whichever way it is added.
 */
export default function MixerCorrectionForm({ load, products, warehouses, saving, onCancel, onCorrect }: MixerCorrectionFormProps) {
  const [saved, setSaved] = useState<DraftInput[]>(() => draftFromInputs(currentInputs(load), warehouses));
  const [rows, setRows] = useState<DraftInput[]>(saved);
  // The list as it was at opening, so a refresh behind the form never reads the plan again under what was typed.
  const [places] = useState(warehouses);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  // Rows wait for the plan, so a product picked meanwhile keeps its planned source (Sol r1 MED).
  const [planLoading, setPlanLoading] = useState(true);
  // A plan read that failed while a substitute row still needs it: saving waits for a read that works (mr-c).
  const [planReadFailed, setPlanReadFailed] = useState(false);
  // A closed job's plan can never be read: a substitute may change its amount, but not its product.
  const [planClosed, setPlanClosed] = useState(false);
  // The lines a product can be added from: undefined while they are read, null when any job's plan could not be read.
  const [plan, setPlan] = useState<RecipeLine[] | null>();
  // A row whose product the tank has already, until the mixer says to add more or go to the other row.
  const [asking, setAsking] = useState<DraftInput | null>(null);
  const [goTo, setGoTo] = useState<string | null>(null);
  // Only the newest read may be used (mr-b); leaving the form drops the one in flight.
  const readSeq = useRef(0);
  const jobIds = load.jobs.map((job) => job.job_id).join(',');

  const readPlan = useCallback(async () => {
    const seq = ++readSeq.current;
    setPlanLoading(true);
    setPlanReadFailed(false);
    setPlanClosed(false);
    setPlan(undefined);
    // A substitute's own line is not in the saved input; the plan names it, so picking the planned product again
    // restores the line and its source (Codex App P2). One job at a time: a load's job that has closed since is refused
    // (JOB_NOT_MIXABLE) without hiding the others' plans.
    const perJob = await Promise.all(jobIds.split(',').filter(Boolean).map(readJobPlan));
    if (seq !== readSeq.current) return;
    const lines = perJob.flatMap((job) => job.lines);
    const named = (current: DraftInput[]) => current.map((row) => withPlannedProduct(row, lines, places));
    setSaved(named);
    setRows(named);
    setPlanReadFailed(perJob.some((job) => job.failed));
    setPlanClosed(perJob.some((job) => job.closed));
    setPlanLoading(false);
    if (perJob.some((job) => job.failed)) return setPlan(null);
    if (!perJob.some((job) => job.closed)) return setPlan(lines);
    // A closed job's own lines are only for adding, so amounts can be fixed while they are read.
    const toAdd = await Promise.all(perJob.map((job) => (job.closed ? loadClosedRecipe(job.jobId) : job.lines))).catch(() => null);
    if (seq === readSeq.current) setPlan(toAdd && toAdd.flat());
  }, [jobIds, places]);
  useEffect(() => {
    void readPlan();
    return () => { readSeq.current += 1; };
  }, [readPlan]);

  // The acres this tank covered are not known here, so no planned total is shown.
  const planned = useMemo(() => draftFromRecipe(plan ?? [], 0, warehouses).map((row): DraftInput => ({ ...row, added: 'planned' })), [plan, warehouses]);
  const takenOff = saved.filter((row) => !rows.some((r) => r.key === row.key));
  const onTank = (row: DraftInput) => sameProductRows(row, rows).length > 0;
  // A plan the office saved again has new lines, so a product the tank has may be offered too: it says so, and comes last.
  const leftOff = openLines(planned, [...rows, ...takenOff]).sort((a, b) => Number(onTank(a)) - Number(onTank(b)));
  // A planned product is added by its own button, which knows whose it is.
  const byButton = new Set(planned.filter((line) => !rows.some((row) => row.job_chemical_id === line.job_chemical_id)).map((line) => line.product_id));

  const jobLabel = (jobId: string | null) => {
    const job = load.jobs.find((j) => j.job_id === jobId);
    return job ? `${job.job_number} · ${job.customer_name}` : 'Job';
  };
  const problems = [...(reason.trim() ? [] : ['Enter why the load is being corrected.']), ...draftProblems(rows, true)];
  const planFailed = planReadFailed && needsPlan(rows);
  const productLocked = planClosed && rows.some((row) => needsPlan([row]) && saved.find((s) => s.key === row.key)?.product_id !== row.product_id);
  const locked = saving || planLoading;
  const put = (row: DraftInput) => setRows((current) => (current.some((r) => r.key === row.key) ? current.map((r) => (r.key === row.key ? row : r)) : [...current, row]));
  /** The one way a product gets on the tank: a planned line, a pick on any row, or a row put back. */
  const add = (row: DraftInput) => {
    if (onTank(row)) setAsking(row); else put(row);
    return !onTank(row);
  };
  const addMore = () => {
    if (!asking) return;
    put(asking);
    setGoTo(asking.key);
    setAsking(null);
  };
  const goToRow = (key: string) => {
    // The empty row the pick was made on has nothing left to say.
    setRows((current) => current.filter((r) => r.key !== asking?.key || r.product_id !== ''));
    setGoTo(key);
    setAsking(null);
  };
  useEffect(() => {
    if (!goTo) return;
    const box = document.getElementById(amountBoxId(goTo));
    box?.focus();
    box?.closest('li')?.scrollIntoView?.({ block: 'center' });
    setGoTo(null);
  }, [goTo]);
  const lists = { products, unlisted: unlistedProducts(products, [...saved, ...planned]), warehouses, jobLabel, disabled: locked };

  return (
    <section aria-labelledby="correct-heading" className="space-y-4">
      <h2 id="correct-heading" className="font-heading text-xl font-bold">Correct this load</h2>
      <p className="text-sm text-gray-600">Fix what really went in. Set a product to 0 if it was never added. Stock is put back or taken to match.</p>
      <MixerInputRows rows={rows} onChange={setRows} {...lists} allowAdd={false} unplannedProducts={products.filter((p) => !byButton.has(p.id))} onPick={add} />
      <MixerLineButtons id="taken-off-heading" heading="Removed just now: tap to put it back" rows={takenOff} {...lists} onAdd={add} onTank={onTank} />
      {plan && (
        <>
          <p className="text-base">Add a product only if it was already in this tank and was left off. Pouring it in now? Mix a new tank instead; the leftover carries in.</p>
          <MixerLineButtons id="left-off-heading" heading="On the plan: tap one that was left off" rows={leftOff} {...lists} onAdd={add} onTank={onTank} />
          <Button variant="secondary" size="lg" icon={<Plus className="h-5 w-5" />} disabled={locked} onClick={() => put({ ...unplannedInput(warehouses), added: 'unplanned' })}>
            Add a product that was not planned
          </Button>
        </>
      )}
      {plan === undefined && !planLoading && <p role="status" className="text-base text-gray-600">Reading the plan, to add a product. Amounts can be corrected now.</p>}
      {plan === null && !planLoading && !planFailed && (
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          A product cannot be added here, because the job&apos;s plan could not be read. Amounts can still be corrected.{' '}
          <button type="button" className={RETRY} disabled={saving} onClick={() => void readPlan()}>Try again</button>
        </p>
      )}
      {planFailed && (
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          The job plan could not be read, and a substitute below needs it. Try again before saving.{' '}
          <button type="button" className={RETRY} disabled={saving} onClick={() => void readPlan()}>Try again</button>
        </p>
      )}
      {productLocked && (
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          This job is closed, so a substitute can only change its amount. Pick the product that was there before to save.
        </p>
      )}
      <label className="block text-sm font-medium text-secondary">
        Reason for the correction
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} disabled={saving} rows={2}
          className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-base focus:border-crx-green focus:outline-none focus:ring-2 focus:ring-crx-green/20" />
      </label>
      {tried && problems.length > 0 && (
        <ul role="alert" className="list-disc space-y-1 rounded-lg border border-red-200 bg-red-50 p-3 pl-8 text-sm text-red-700">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" size="lg" onClick={onCancel} disabled={saving}>Cancel correction</Button>
        <Button size="lg" loading={saving} disabled={planLoading || planFailed || productLocked} onClick={() => {
          setTried(true);
          if (problems.length === 0) onCorrect(reason.trim(), toRequest(rows));
        }}>
          Save correction
        </Button>
      </div>
      <MixerAlreadyOnTank row={asking} already={asking ? sameProductRows(asking, rows) : []} warehouses={warehouses} jobLabel={jobLabel}
        onAddMore={addMore} onGoTo={goToRow} onClose={() => setAsking(null)} />
    </section>
  );
}
