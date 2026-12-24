import { useCallback, useEffect, useRef, useState } from 'react';
import Button from '../ui/Button';
import MixerInputRows from './MixerInputRows';
import MixerMissedProducts from './MixerMissedProducts';
import { lineProblems, needsLines, pickAgain, pickProduct, tankProducts, type TankLines } from './mixerTankLines';
import { currentInputs, draftFromInputs, draftFromRecipe, draftProblems, needsPlan, planFingerprint, toRequest, unplannedInput, withPlannedProduct, type DraftInput } from './mixerLoadDraft';
import { isJobNotMixable, loadClosedRecipe, loadRecipe, type Choice, type FieldLoad, type LoadInputRequest, type RecipeLine } from './mixerTabletApi';

interface MixerCorrectionFormProps {
  load: FieldLoad;
  products: Choice[];
  warehouses: Choice[];
  saving: boolean;
  onCancel: () => void;
  onCorrect: (reason: string, inputs: LoadInputRequest[]) => void;
}

/** An open job's lines, or a closed one's for the office's correction. Throws the "closed" answer when this login cannot read those. */
function readJobPlan(jobId: string): Promise<RecipeLine[]> {
  return loadRecipe([jobId]).catch((error: unknown) => {
    if (!isJobNotMixable(error)) throw error;
    return loadClosedRecipe(jobId).catch(() => { throw error; });
  });
}

/** The plans of a load's jobs, read one job at a time: one that has closed since is refused without hiding the others' plans. */
function useJobPlans(load: FieldLoad) {
  const [plan, setPlan] = useState<RecipeLine[]>([]);
  // Rows wait for the plan, so a product picked meanwhile keeps its planned source (Sol r1 MED).
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [closed, setClosed] = useState(false);
  // Only the newest read may be used (mr-b); leaving the form drops the one in flight.
  const readSeq = useRef(0);
  const jobIds = load.jobs.map((job) => job.job_id).join(',');
  /** Reads the plans again. Answers with what was read, or nothing once the form is gone or a newer read has started. */
  const read = useCallback(async () => {
    const seq = ++readSeq.current;
    setLoading(true);
    setFailed(false);
    setClosed(false);
    const perJob = await Promise.all(jobIds.split(',').filter(Boolean).map((jobId) => readJobPlan(jobId).then(
      (lines) => ({ lines, failed: false, closed: false }),
      (error: unknown) => {
        const isClosed = isJobNotMixable(error);
        return { lines: [] as RecipeLine[], failed: !isClosed, closed: isClosed };
      },
    )));
    if (seq !== readSeq.current) return null;
    const now = { lines: perJob.flatMap((job) => job.lines), failed: perJob.some((job) => job.failed), closed: perJob.some((job) => job.closed) };
    setPlan(now.lines);
    setFailed(now.failed);
    setClosed(now.closed);
    setLoading(false);
    return now;
  }, [jobIds]);
  useEffect(() => {
    void read();
    return () => { readSeq.current += 1; };
  }, [read]);
  return { plan, loading, failed, closed, read };
}

/** Fix what a saved tank says went in: amounts, a wrong product, or one that was left off. What is typed stays until it saves. */
export default function MixerCorrectionForm({ load, products, warehouses, saving, onCancel, onCorrect }: MixerCorrectionFormProps) {
  const [opened] = useState<DraftInput[]>(() => draftFromInputs(currentInputs(load), warehouses));
  const [rows, setRows] = useState<DraftInput[]>(opened);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [planChanged, setPlanChanged] = useState(false);
  const plans = useJobPlans(load);
  // The acres this tank covered are not known here, so no planned total is worked out.
  const tankOn = (plan: RecipeLine[]): TankLines => ({ start: opened, plan: draftFromRecipe(plan, 0, warehouses), warehouses, correction: true });
  const tank = tankOn(plans.plan);
  // A warehouse that has closed since: a saved row may stay in it, and the box still shows its name.
  const closedWarehouses = currentInputs(load).flatMap((input) => (input.warehouse_id && !warehouses.some((w) => w.id === input.warehouse_id)
    ? [{ id: input.warehouse_id, name: `${input.warehouse ?? 'Warehouse'} (closed)` }] : []))
    .filter((w, index, all) => all.findIndex((other) => other.id === w.id) === index);
  const inClosed = (row: DraftInput) => closedWarehouses.some((w) => w.id === row.warehouse_id)
    && opened.some((o) => o.key === row.key && o.product_id === row.product_id && o.warehouse_id === row.warehouse_id);
  const jobLabel = (jobId: string | null) => {
    const job = load.jobs.find((j) => j.job_id === jobId);
    return job ? `${job.job_number} · ${job.customer_name}` : 'Job';
  };
  const problems = [...new Set([
    ...(reason.trim() ? [] : ['Enter why the load is being corrected.']),
    ...draftProblems(rows, true),
    ...lineProblems(rows, tank),
  ])];
  // A plan read that failed while a row still needs it: saving waits for a read that works (mr-c).
  const lost = (row: DraftInput) => needsPlan([withPlannedProduct(row, plans.plan)]);
  const planNeeded = (plans.failed && rows.some(lost)) || ((plans.failed || plans.closed) && needsLines(rows, tank));
  // A closed job's plan this login cannot read: a substitute may change its amount, but not its product.
  const productLocked = plans.closed && rows.some((row) => lost(row) && opened.find((o) => o.key === row.key)?.product_id !== row.product_id);
  const locked = saving || plans.loading;

  async function save() {
    setTried(true);
    setPlanChanged(false);
    if (problems.length > 0) return;
    // A row put on or changed here takes its source from the plan, so the plan is read again first (Sol 7).
    if (needsLines(rows, tank)) {
      const before = planFingerprint(plans.plan);
      const now = await plans.read();
      if (!now || now.failed || now.closed) return;
      if (planFingerprint(now.lines) !== before) {
        setRows(pickAgain(rows, tankOn(now.lines)));
        setPlanChanged(true);
        return;
      }
    }
    onCorrect(reason.trim(), toRequest(rows, rows.filter(inClosed)));
  }

  return (
    <section aria-labelledby="correct-heading" className="space-y-4">
      <h2 id="correct-heading" className="font-heading text-xl font-bold">Correct this load</h2>
      <p className="text-sm text-gray-600">Fix what really went in. Set a product to 0 if it was never added. Stock is put back or taken to match.</p>
      <MixerInputRows rows={rows} onChange={setRows} products={tankProducts(products, tank)} warehouses={[...warehouses, ...closedWarehouses]} jobLabel={jobLabel} disabled={locked}
        onPick={(row, product) => pickProduct(row, product, rows, tank)}
        newRow={() => ({ ...unplannedInput(warehouses), added: true })}
        beforeAdd={(
          <>
            <p className="pt-2 text-base">Add a product only if it was already in this tank and was left off. Pouring it in now? Mix a new tank instead; the leftover carries in.</p>
            <MixerMissedProducts rows={rows} tank={tank} jobLabel={jobLabel} disabled={locked} onAdd={(row) => setRows([...rows, row])} />
          </>
        )} />
      {planNeeded && (
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          The job plan could not be read, and a product below needs it. Try again before saving.{' '}
          <button type="button" className="min-h-11 px-2 font-semibold underline" onClick={() => void plans.read()}>Try again</button>
        </p>
      )}
      {planChanged && (
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          The office changed the job plan while this was open, so nothing was saved yet. Check the products above, then save again.
        </p>
      )}
      {productLocked && (
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          This job is closed, so a substitute can only change its amount. Pick the product that was there before to save.
        </p>
      )}
      <label className="block text-sm font-medium text-secondary">
        Reason for the correction
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} disabled={locked} rows={2}
          className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-base focus:border-crx-green focus:outline-none focus:ring-2 focus:ring-crx-green/20" />
      </label>
      {tried && problems.length > 0 && (
        <ul role="alert" className="list-disc space-y-1 rounded-lg border border-red-200 bg-red-50 p-3 pl-8 text-sm text-red-700">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" size="lg" onClick={onCancel} disabled={saving}>Cancel correction</Button>
        <Button size="lg" loading={saving} disabled={plans.loading || planNeeded || productLocked} onClick={() => void save()}>
          Save correction
        </Button>
      </div>
    </section>
  );
}
