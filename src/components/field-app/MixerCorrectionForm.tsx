import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import Button from '../ui/Button';
import MixerInputRows from './MixerInputRows';
import { MISSED_HEADING, lineProblems, missedLines, needsLines, pickProduct, type TankLines } from './mixerTankLines';
import { currentInputs, draftFromInputs, draftFromRecipe, draftProblems, needsPlan, newKey, toRequest, unplannedInput, withPlannedProduct, type DraftInput } from './mixerLoadDraft';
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
  const read = useCallback(() => {
    const seq = ++readSeq.current;
    setLoading(true);
    setFailed(false);
    setClosed(false);
    void Promise.all(jobIds.split(',').filter(Boolean).map((jobId) => readJobPlan(jobId).then(
      (lines) => ({ lines, failed: false, closed: false }),
      (error: unknown) => {
        const isClosed = isJobNotMixable(error);
        return { lines: [] as RecipeLine[], failed: !isClosed, closed: isClosed };
      },
    ))).then((perJob) => {
      if (seq !== readSeq.current) return;
      setPlan(perJob.flatMap((job) => job.lines));
      setFailed(perJob.some((job) => job.failed));
      setClosed(perJob.some((job) => job.closed));
      setLoading(false);
    });
  }, [jobIds]);
  useEffect(() => {
    read();
    return () => { readSeq.current += 1; };
  }, [read]);
  return { plan, loading, failed, closed, read };
}

/** Products the jobs planned that the tank does not list, one tap each, and which case adding is for. */
function MissedProducts({ lines, jobLabel, disabled, onAdd }: {
  lines: DraftInput[]; jobLabel: (jobId: string | null) => string; disabled: boolean; onAdd: (line: DraftInput) => void;
}) {
  return (
    <div className="space-y-3 pt-2">
      <p className="text-base">Add a product only if it was already in this tank and was left off. Pouring it in now? Mix a new tank instead; the leftover carries in.</p>
      {lines.length > 0 && (
        <div role="group" aria-labelledby="missed-heading" className="space-y-2">
          <h3 id="missed-heading" className="text-sm font-medium text-secondary">{MISSED_HEADING}</h3>
          <div className="flex flex-wrap gap-3">
            {lines.map((line) => (
              <Button key={`${line.job_id}-${line.job_chemical_id}-${line.product_id}`} variant="secondary" size="lg" disabled={disabled}
                icon={<Plus className="h-5 w-5 shrink-0" />} onClick={() => onAdd(line)}>
                <span className="text-left">{line.product_name} · {jobLabel(line.job_id)}{line.source_label ? ` · Source: ${line.source_label}` : ''}</span>
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Fix what a saved tank says went in: amounts, a wrong product, or one that was left off. What is typed stays until it saves. */
export default function MixerCorrectionForm({ load, products, warehouses, saving, onCancel, onCorrect }: MixerCorrectionFormProps) {
  const [opened] = useState<DraftInput[]>(() => draftFromInputs(currentInputs(load), warehouses));
  const [typedRows, setRows] = useState<DraftInput[]>(opened);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const plans = useJobPlans(load);
  // A substitute's own line is not in the saved input; the plan names it, so picking the planned product again restores
  // the line and its source (Codex App P2).
  const withLine = (row: DraftInput) => (needsPlan([row]) ? withPlannedProduct(row, plans.plan, warehouses) : row);
  const rows = typedRows.map(withLine);
  const start = opened.map(withLine);
  // The acres this tank covered are not known here, so no planned total is worked out.
  const tank: TankLines = { start, saved: start, plan: draftFromRecipe(plans.plan, 0, warehouses), warehouses };
  const jobLabel = (jobId: string | null) => {
    const job = load.jobs.find((j) => j.job_id === jobId);
    return job ? `${job.job_number} · ${job.customer_name}` : 'Job';
  };
  // A line someone substituted for is accounted for, so it is not offered; picking its product still finds it.
  const offered = missedLines(rows, tank).filter((line) => !line.job_chemical_id || !rows.some((row) => row.substitute_for === line.job_chemical_id));
  const problems = [...new Set([
    ...(reason.trim() ? [] : ['Enter why the load is being corrected.']),
    ...draftProblems(rows, true),
    ...lineProblems(rows, tank),
  ])];
  // A plan read that failed while a row still needs it: saving waits for a read that works (mr-c).
  const planNeeded = (plans.failed && needsPlan(rows)) || ((plans.failed || plans.closed) && needsLines(rows, tank));
  // A closed job's plan this login cannot read: a substitute may change its amount, but not its product.
  const productLocked = plans.closed && rows.some((row) => needsPlan([row]) && opened.find((o) => o.key === row.key)?.product_id !== row.product_id);
  const locked = saving || plans.loading;

  return (
    <section aria-labelledby="correct-heading" className="space-y-4">
      <h2 id="correct-heading" className="font-heading text-xl font-bold">Correct this load</h2>
      <p className="text-sm text-gray-600">Fix what really went in. Set a product to 0 if it was never added. Stock is put back or taken to match.</p>
      <MixerInputRows rows={rows} onChange={setRows} products={products} warehouses={warehouses} jobLabel={jobLabel} disabled={locked}
        onPick={(row, product) => pickProduct(row, product, rows, tank)}
        newRow={() => ({ ...unplannedInput(warehouses), added: true })}
        beforeAdd={<MissedProducts lines={offered} jobLabel={jobLabel} disabled={locked} onAdd={(line) => setRows([...rows, { ...line, key: newKey(), amount: '', added: true }])} />} />
      {planNeeded && (
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          The job plan could not be read, and a product below needs it. Try again before saving.{' '}
          <button type="button" className="min-h-11 px-2 font-semibold underline" onClick={plans.read}>Try again</button>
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
        <Button size="lg" loading={saving} disabled={plans.loading || planNeeded || productLocked} onClick={() => {
          setTried(true);
          if (problems.length === 0) onCorrect(reason.trim(), toRequest(rows));
        }}>
          Save correction
        </Button>
      </div>
    </section>
  );
}
