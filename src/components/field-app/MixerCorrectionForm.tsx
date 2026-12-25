import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import Button from '../ui/Button';
import MixerAlreadyOnTank from './MixerAlreadyOnTank';
import MixerInputRows from './MixerInputRows';
import MixerLineButtons from './MixerLineButtons';
import {
  amountBoxId, amountOf, continuesSaved, correctProduct, currentInputs, draftFromInputs, draftFromRecipe, draftProblems, openLines, productLabel, rowDetails, sameProductRows, toRequest, unlistedProducts, unplannedInput,
  withPlannedProduct, type DraftInput,
} from './mixerLoadDraft';
import { isJobNotMixable, loadClosedRecipe, loadRecipe, type Choice, type FieldLoad, type LoadInputRequest, type RecipeLine } from './mixerTabletApi';

const RETRY = 'min-h-11 px-2 font-semibold underline disabled:cursor-not-allowed disabled:opacity-50';

interface MixerCorrectionFormProps {
  load: FieldLoad;
  products: Choice[];
  warehouses: Choice[];
  saving: boolean;
  /** The tank has changed since it was read, so nothing more can be saved from here. */
  outOfDate?: boolean;
  onCancel: () => void;
  /** `typed` says the same rows in words, to show when they were not saved. */
  onCorrect: (reason: string, inputs: LoadInputRequest[], typed: string[]) => void;
}

/** One job's planned lines. A closed job's are read from its lines directly, which only the office may do. */
const readJobPlan = (jobId: string): Promise<RecipeLine[]> => loadRecipe([jobId]).catch((error: unknown) => {
  if (isJobNotMixable(error)) return loadClosedRecipe(jobId);
  throw error;
});

/**
 * Fix what a saved tank says went in, or put on a product that was left off. A saved row keeps its line, supplier and
 * warehouse, and an added one never takes them from a product's name: it comes from its own planned line's button, or it is
 * CRX stock nobody planned. A product the tank has already is asked about first, whichever way it is added.
 */
export default function MixerCorrectionForm({ load, products, warehouses, saving, outOfDate = false, onCancel, onCorrect }: MixerCorrectionFormProps) {
  const locked = saving || outOfDate;
  const [saved] = useState<DraftInput[]>(() => draftFromInputs(currentInputs(load), warehouses));
  const [rows, setRows] = useState<DraftInput[]>(saved);
  // Rows put on in here and taken off again, as they were then; they can be put back like a saved one.
  const [setAside, setSetAside] = useState<DraftInput[]>([]);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  // Every job's lines: undefined while they are read, null when any job's could not be. Until they are here a row keeps its
  // product and none is added, because the plan is what says whose a product is. Amounts never wait for it.
  const [plan, setPlan] = useState<RecipeLine[] | null>();
  // A row whose product the tank has already, until the mixer says to add more or go to the other row.
  const [asking, setAsking] = useState<DraftInput | null>(null);
  const [goTo, setGoTo] = useState<string | null>(null);
  // Only the newest read may be used (mr-b); leaving the form drops the one in flight.
  const readSeq = useRef(0);
  const jobIds = load.jobs.map((job) => job.job_id).join(',');

  const readPlan = useCallback(async () => {
    const seq = ++readSeq.current;
    setPlan(undefined);
    const lines = await Promise.all(jobIds.split(',').filter(Boolean).map(readJobPlan)).catch(() => null);
    if (seq === readSeq.current) setPlan(lines && lines.flat());
  }, [jobIds]);
  useEffect(() => {
    void readPlan();
    return () => { readSeq.current += 1; };
  }, [readPlan]);

  // The acres this tank covered are not known here, so no planned total is shown.
  const planned = useMemo(() => draftFromRecipe(plan ?? [], 0, warehouses).map((row): DraftInput => ({ ...row, added: 'planned' })), [plan, warehouses]);
  // A substitute's own line is not in the saved input; the plan names it.
  const withPlan = (list: DraftInput[]) => list.map((row) => withPlannedProduct(row, plan ?? [], warehouses));
  const takenOff = withPlan([...saved, ...setAside].filter((row) => !rows.some((r) => r.key === row.key)));
  const onTank = (row: DraftInput) => sameProductRows(row, rows).length > 0;
  // A line the office replaced since has a new id, so a product the tank has may be offered too: it says so, and comes last.
  const leftOff = openLines(planned, rows, takenOff).sort((a, b) => Number(onTank(a)) - Number(onTank(b)));
  // A planned product no row has its line for is added by its own button, which knows whose it is. No row can change to it by
  // name. A row that stands for the line, also as a substitute saved earlier, always has the line's product (productChoices).
  const byButton = new Set(planned.filter((line) => !rows.some((row) => row.job_chemical_id === line.job_chemical_id)).map((line) => line.product_id));
  const notPlanned = products.filter((p) => !byButton.has(p.id));

  const jobLabel = (jobId: string | null) => {
    const job = load.jobs.find((j) => j.job_id === jobId);
    return job ? `${job.job_number} · ${job.customer_name}` : 'Job';
  };
  const problems = [...(reason.trim() ? [] : ['Enter why the load is being corrected.']), ...draftProblems(rows, warehouses)];
  const put = (row: DraftInput) => setRows((current) => (current.some((r) => r.key === row.key) ? current.map((r) => (r.key === row.key ? row : r)) : [...current, row]));
  /** Whether a row put on in here has anything its own button would not put on again. */
  const typedIn = (row: DraftInput) => {
    const start = row.added === 'planned' ? planned.find((line) => line.job_chemical_id === row.job_chemical_id) : unplannedInput(warehouses);
    return !start || row.amount.trim() !== '' || row.product_id !== start.product_id || row.unit.trim() !== start.unit || row.warehouse_id !== start.warehouse_id;
  };
  /** Takes a row put on in here off again. It waits to be put back if anything was typed or picked in it. */
  const setDown = (row: DraftInput) => setSetAside((current) => [...current.filter((r) => r.key !== row.key), ...(typedIn(row) ? [row] : [])]);
  const change = (next: DraftInput[]) => {
    rows.filter((row) => row.added && !next.some((r) => r.key === row.key)).forEach(setDown);
    setRows(next);
  };
  /** The one way a product gets on the tank: a planned line, a pick on any row, or a row put back. */
  const add = (row: DraftInput) => {
    if (onTank(row)) setAsking(row); else put(row);
    return !onTank(row);
  };
  // The row whose product was being changed when the question came. Its old product is not what the mixer meant any more, so going
  // to another row never leaves it to be saved unseen: the question says what becomes of it.
  const changing = asking && rows.find((row) => row.key === asking.key);
  const leaving = changing ? whenLeft(changing) : null;
  function whenLeft(row: DraftInput): { says: string | null; leave: () => void } {
    const original = saved.find((r) => r.key === row.key);
    if (original && continuesSaved(row)) return { says: `the row you were changing stays ${row.product_name}, ${amountOf(row)}. Set it to 0 if it was never added.`, leave: () => {} };
    if (original) return { says: `the row you were changing goes back to how it was saved: ${original.product_name}, ${amountOf(original)}.`, leave: () => put(original) };
    const blank = !row.product_id;
    const typed = typedIn(row);
    return {
      says: typed ? `${blank ? 'what you typed' : `the ${row.product_name} row you were changing`} comes off and is not saved. It waits under "Removed just now".` : null,
      leave: () => {
        setRows((current) => current.filter((r) => r.key !== row.key));
        if (typed) setDown(blank && asking ? asking : row);
      },
    };
  }
  const addMore = () => {
    if (!asking) return;
    put(asking);
    setGoTo(asking.key);
    setAsking(null);
  };
  const goToRow = (key: string) => {
    leaving?.leave();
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
      {byButton.size > 0 && <p className="text-base">A planned product that is not on this tank is not in the product lists: tap its button below the rows. If a substitute was logged for it, change that row instead.</p>}
      <MixerInputRows rows={withPlan(rows)} onChange={change} {...lists} allowAdd={false} pickable={notPlanned} productsLocked={!plan} onPick={(row, product) => add(correctProduct(row, product, planned))} />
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
      {plan === undefined && <p role="status" className="text-base text-gray-600">Reading the plan, to add or change a product. Amounts can be corrected now.</p>}
      {plan === null && (
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          A product cannot be added or changed here, because the job&apos;s plan could not be read. Amounts can still be corrected.{' '}
          <button type="button" className={RETRY} disabled={locked} onClick={() => void readPlan()}>Try again</button>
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
      {outOfDate && (
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-base text-amber-800">
          This tank has changed since you opened it, so this cannot be saved. Tap Cancel correction to see the tank as it is now, with what you typed beside it.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" size="lg" onClick={onCancel} disabled={saving}>Cancel correction</Button>
        <Button size="lg" loading={saving} disabled={outOfDate} onClick={() => {
          setTried(true);
          if (problems.length === 0) onCorrect(reason.trim(), toRequest(rows), rows.map((row) => `${productLabel(row.product_id, row.product_name, products)} · ${rowDetails(row, rows, warehouses, jobLabel)}`));
        }}>
          Save correction
        </Button>
      </div>
      <MixerAlreadyOnTank row={asking} already={asking ? sameProductRows(asking, rows) : []} leaving={leaving?.says ?? null} warehouses={warehouses} jobLabel={jobLabel}
        onAddMore={addMore} onGoTo={goToRow} onClose={() => setAsking(null)} />
    </section>
  );
}
