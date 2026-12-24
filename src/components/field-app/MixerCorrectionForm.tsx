import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import Button from '../ui/Button';
import MixerInputRows from './MixerInputRows';
import MixerLineButtons from './MixerLineButtons';
import {
  currentInputs, draftFromInputs, draftFromRecipe, draftProblems, needsPlan, toRequest, unplannedInput, withOwnProducts, withPlannedProduct, type DraftInput,
} from './mixerLoadDraft';
import { isJobNotMixable, loadClosedRecipe, loadRecipe, type Choice, type FieldLoad, type LoadInputRequest, type RecipeLine } from './mixerTabletApi';

interface MixerCorrectionFormProps {
  load: FieldLoad;
  products: Choice[];
  warehouses: Choice[];
  saving: boolean;
  onCancel: () => void;
  onCorrect: (reason: string, inputs: LoadInputRequest[]) => void;
}

/** One job's plan: the lines its saved rows use, and the lines a product can be added from (none when it cannot be read). */
async function readJobPlan(jobId: string) {
  try {
    const lines = await loadRecipe([jobId]);
    return { lines, failed: false, closed: false, toAdd: lines as RecipeLine[] | null };
  } catch (error) {
    const closed = isJobNotMixable(error);
    return { lines: [] as RecipeLine[], failed: !closed, closed, toAdd: closed ? await loadClosedRecipe(jobId).catch(() => null) : null };
  }
}

/**
 * Fix what a saved tank says went in, or put on a product that was left off. An added product never takes its job or
 * supplier from its name: it comes from its own planned line's button, or it is CRX stock nobody planned.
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
  // The lines a product can be added from; null when any job's plan could not be read.
  const [plan, setPlan] = useState<RecipeLine[] | null>(null);
  // Only the newest read may be used (mr-b); leaving the form drops the one in flight.
  const readSeq = useRef(0);
  const jobIds = load.jobs.map((job) => job.job_id).join(',');

  const readPlan = useCallback(async () => {
    const seq = ++readSeq.current;
    setPlanLoading(true);
    setPlanReadFailed(false);
    setPlanClosed(false);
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
    setPlan(perJob.some((job) => job.toAdd === null) ? null : perJob.flatMap((job) => job.toAdd ?? []));
    setPlanLoading(false);
  }, [jobIds, places]);
  useEffect(() => {
    void readPlan();
    return () => { readSeq.current += 1; };
  }, [readPlan]);

  // The acres this tank covered are not known here, so no planned total is shown.
  const planned = useMemo(() => draftFromRecipe(plan ?? [], 0, warehouses).map((row): DraftInput => ({ ...row, added: 'planned' })), [plan, warehouses]);
  // Not when that job already has the product on the saved tank: the database would file the new row under that one.
  const leftOff = planned.filter((line) => !rows.some((row) => row.job_chemical_id === line.job_chemical_id)
    && !saved.some((row) => row.product_id === line.product_id && row.job_id === line.job_id));
  const takenOff = saved.filter((row) => !rows.some((r) => r.key === row.key));
  const taken = new Set([...saved, ...rows, ...planned].map((row) => row.product_id));
  const allProducts = withOwnProducts(products, [...saved, ...planned]);

  const jobLabel = (jobId: string | null) => {
    const job = load.jobs.find((j) => j.job_id === jobId);
    return job ? `${job.job_number} · ${job.customer_name}` : 'Job';
  };
  const problems = [...(reason.trim() ? [] : ['Enter why the load is being corrected.']), ...draftProblems(rows, true)];
  const planFailed = planReadFailed && needsPlan(rows);
  const productLocked = planClosed && rows.some((row) => needsPlan([row]) && saved.find((s) => s.key === row.key)?.product_id !== row.product_id);
  const locked = saving || planLoading;
  const add = (row: DraftInput) => setRows((current) => [...current, row]);
  const buttons = { products: allProducts, warehouses, jobLabel, disabled: locked, onAdd: add };

  return (
    <section aria-labelledby="correct-heading" className="space-y-4">
      <h2 id="correct-heading" className="font-heading text-xl font-bold">Correct this load</h2>
      <p className="text-sm text-gray-600">Fix what really went in. Set a product to 0 if it was never added. Stock is put back or taken to match.</p>
      <MixerInputRows rows={rows} onChange={setRows} products={allProducts} warehouses={warehouses} jobLabel={jobLabel} disabled={locked} allowAdd={false}
        unplannedProducts={products.filter((p) => !taken.has(p.id))} />
      <MixerLineButtons id="taken-off-heading" heading="Removed just now: tap to put it back" rows={takenOff} {...buttons} />
      {plan && (
        <>
          <p className="text-base">Add a product only if it was already in this tank and was left off. Pouring it in now? Mix a new tank instead; the leftover carries in.</p>
          <MixerLineButtons id="left-off-heading" heading="Planned for this tank, but not listed" rows={leftOff} {...buttons} />
          <Button variant="secondary" size="lg" icon={<Plus className="h-5 w-5" />} disabled={locked} onClick={() => add({ ...unplannedInput(warehouses), added: 'unplanned' })}>
            Add a product that was not planned
          </Button>
        </>
      )}
      {!plan && !planLoading && !planFailed && (
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          A product cannot be added here, because the job&apos;s plan could not be read. Amounts can still be corrected.{' '}
          <button type="button" className="min-h-11 px-2 font-semibold underline" onClick={() => void readPlan()}>Try again</button>
        </p>
      )}
      {planFailed && (
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          The job plan could not be read, and a substitute below needs it. Try again before saving.{' '}
          <button type="button" className="min-h-11 px-2 font-semibold underline" onClick={() => void readPlan()}>Try again</button>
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
    </section>
  );
}
