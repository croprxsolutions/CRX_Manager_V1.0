import { useEffect, useMemo, useState } from 'react';
import { Beaker } from 'lucide-react';
import Button from '../ui/Button';
import Dropdown from '../ui/Dropdown';
import PinnedAction from '../ui/PinnedAction';
import SectionCard from '../ui/SectionCard';
import MixerAlreadyOnTank from './MixerAlreadyOnTank';
import MixerField from './MixerField';
import MixerCarryIn from './MixerCarryIn';
import MixerInputRows from './MixerInputRows';
import MixerLeftoverFields from './MixerLeftoverFields';
import MixerLineButtons from './MixerLineButtons';
import MixerRecipe from './MixerRecipe';
import {
  amountBoxId, amountOf, changeProduct, draftFromRecipe, draftProblems, leftoverGallons, leftoverProblem, openLines, sameProductRows, toRequest, unlistedProducts,
  withPlannedProduct, type DraftInput,
} from './mixerLoadDraft';
import { tankCode } from './tankCode';
import type { Choice, ConfirmLoadRequest, LeftoverDisposition, MixableJob, RecipeLine } from './mixerTabletApi';

interface MixerLoadFormProps {
  loadId: string;
  jobs: MixableJob[];
  /** Goes up each time the tablet starts to read its job list; the picked rig's carry-in is then read again too. */
  jobsRead: number;
  initialRows: DraftInput[];
  /** The ticked jobs' planned lines, shown read-only above the tank rows. */
  recipe: RecipeLine[] | null;
  proposalNote: string | null;
  rigs: Choice[];
  mixerNames: string[];
  products: Choice[];
  warehouses: Choice[];
  saving: boolean;
  onCancel: () => void;
  /** `rigOutOfUse` is called when the database refuses this try because the rig is not in use. */
  onConfirm: (request: ConfirmLoadRequest, rigOutOfUse: () => void) => void;
}

/** Confirm what really went into the tank. Stock leaves once, from these amounts, when the load is confirmed. */
export default function MixerLoadForm(props: MixerLoadFormProps) {
  const { jobs, rigs, mixerNames, saving } = props;
  const [rows, setRows] = useState<DraftInput[]>(props.initialRows);
  // A rig that is not in use, at the start or since it was picked, is left to pick, so the box never shows nothing while a rig is sent.
  const inUse = (id: string | null) => rigs.some((rig) => rig.id === id);
  const [rigId, setRigId] = useState<string>(jobs.map((j) => j.rig_id).find(inUse) ?? '');
  // The rig that was picked is out of use. It is not picked again until somebody picks it.
  const [rigCleared, setRigCleared] = useState(false);
  const clearRig = () => { setRigId(''); setRigCleared(true); };
  if (rigId && !inUse(rigId)) clearRig();
  // Picking the rig that is picked already reads it again.
  const [picks, setPicks] = useState(0);
  const pickRig = (id: string) => { setRigId(id); setPicks((count) => count + 1); };
  const [mixer, setMixer] = useState<string>(mixerNames.length === 1 ? mixerNames[0] : '');
  const [finished, setFinished] = useState('');
  const [water, setWater] = useState('');
  const [leftover, setLeftover] = useState<LeftoverDisposition | ''>('');
  const [leftoverText, setLeftoverText] = useState('');
  const [tried, setTried] = useState(false);
  // A row whose product the tank has already, until the mixer says to add more or go to the other row.
  const [asking, setAsking] = useState<DraftInput | null>(null);
  const [goTo, setGoTo] = useState<string | null>(null);

  const jobLabel = (jobId: string | null) => {
    const job = jobs.find((j) => j.job_id === jobId);
    return job ? `${job.job_number} · ${job.customer_name}` : 'Job';
  };
  // Compare the proposed mix per job, so two first loads with different plans warn too (Sol r2 HIGH 5).
  const mixesDiffer = useMemo(() => {
    const signature = (jobId: string) => props.initialRows.filter((r) => r.job_id === jobId)
      .map((r) => `${r.planned_product_id ?? r.product_id}:${r.rate_per_acre}:${r.rate_unit}`).sort().join('|');
    return jobs.length > 1 && new Set(jobs.map((j) => signature(j.job_id))).size > 1;
  }, [jobs, props.initialRows]);

  // A row removed by mistake goes back with one tap as it was proposed, with the last tank's warehouse if it came from there.
  // A planned line the last tank did not have is offered from the plan.
  const planned = useMemo(() => jobs.flatMap((job) => draftFromRecipe((props.recipe ?? []).filter((line) => line.job_id === job.job_id), job.acres_left, props.warehouses)),
    [jobs, props.recipe, props.warehouses]);
  const takenOff = props.initialRows.filter((row) => !rows.some((r) => r.key === row.key));
  const leftOff = openLines(planned, rows, takenOff);
  const lists = { products: props.products, unlisted: unlistedProducts(props.products, [...props.initialRows, ...planned]), warehouses: props.warehouses, jobLabel, disabled: saving };
  const onTank = (row: DraftInput) => sameProductRows(row, rows).length > 0;
  const put = (row: DraftInput) => setRows((current) => (current.some((r) => r.key === row.key) ? current.map((r) => (r.key === row.key ? row : r)) : [...current, row]));
  /** The one way the mixer puts a product on: a pick on any row, a planned line, or a row put back. The proposed rows never ask. */
  const add = (row: DraftInput) => {
    if (onTank(row)) setAsking(row); else put(row);
    return !onTank(row);
  };
  // The row whose product was being changed when the question came. An empty one comes off if the mixer goes to another row.
  const changing = asking && rows.find((row) => row.key === asking.key);
  const leaving = changing ? leavingText(changing) : null;
  const addMore = () => {
    if (!asking) return;
    put(asking);
    setGoTo(asking.key);
    setAsking(null);
  };
  const goToRow = (key: string) => {
    if (changing && !changing.product_id) setRows((current) => current.filter((r) => r.key !== changing.key));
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
  // A substitute picked on a planned row does not name the product it stands for; the plan does.
  const named = (list: DraftInput[]) => list.map((row) => withPlannedProduct(row, props.recipe ?? [], props.warehouses));

  const problems = [
    ...pickProblems(rigId, mixer),
    ...gallonProblems(finished, water),
    ...draftProblems(rows, props.warehouses),
    ...(leftover ? [leftoverProblem(leftover, leftoverText)].filter((p): p is string => p != null) : []),
  ];

  function submit() {
    setTried(true);
    if (problems.length > 0 || saving) return;
    props.onConfirm({
      loadId: props.loadId,
      vehicleId: rigId,
      mixedByName: mixer,
      finishedGallons: Number(finished),
      waterGallons: Number(water),
      leftoverDisposition: leftover || null,
      leftoverGallons: leftover ? leftoverGallons(leftover, leftoverText) : null,
      jobIds: jobs.map((j) => j.job_id),
      inputs: toRequest(rows),
    }, clearRig);
  }

  return (
    // Keep keyboard focus between the header and the pinned action plus bottom navigation.
    <div className="space-y-6 [&_:is(input,button)]:scroll-mt-24 [&_:is(input,button)]:scroll-mb-[calc(9rem+env(safe-area-inset-bottom))]">
      <SectionCard id="mixer-load" icon={<Beaker className="h-5 w-5" />} title="Confirm load">
        <div className="space-y-4 p-4">
          <p className="text-base text-nav-dark">
            {tankCode(props.loadId)} for {jobs.map((j) => `${j.job_number} (${j.field_names.join(', ') || 'no fields'})`).join('; ')}
          </p>
          {mixesDiffer && (
            <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
              These jobs' last mixes differ. Check the products below before mixing them in one tank.
            </p>
          )}
          {props.proposalNote && <p className="text-sm text-gray-600">{props.proposalNote}</p>}
          <div className="grid gap-4 md:grid-cols-2">
            <RigPicker rigs={rigs} rigId={rigId} onPick={pickRig} disabled={saving} />
            <Dropdown label="Mixed by" value={mixer || null} onChange={setMixer} options={mixerNames.map((n) => ({ value: n, label: n }))} placeholder="Tap your name" disabled={saving} />
          </div>
          <DifferentRigs jobs={jobs} />
          {rigCleared && !rigId && (
            <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">The rig you picked is no longer in use. Pick the rig this tank is on.</p>
          )}
          <MixerCarryIn rigId={rigId} turn={props.jobsRead + picks} saving={saving} recipeRead={props.recipe != null} onRigOutOfUse={clearRig} />
        </div>
      </SectionCard>

      <MixerRecipe jobs={jobs} recipe={props.recipe} />

      <MixerInputRows rows={rows} onChange={setRows} {...lists} onPick={(row, product) => add(changeProduct(row, product))} />
      <MixerLineButtons id="taken-off-heading" heading="Removed just now: tap to put it back" rows={takenOff} {...lists} onAdd={add} onTank={onTank} />
      <MixerLineButtons id="left-off-heading" heading="Planned for this tank, but not listed" rows={leftOff} {...lists} onAdd={add} onTank={onTank} />

      <div className="grid gap-4 md:grid-cols-2">
        <MixerField label="Gallons mixed now (not counting carry-in)" numeric value={finished} onChange={setFinished} disabled={saving} />
        <MixerField label="Water gallons" numeric value={water} onChange={setWater} disabled={saving} />
      </div>

      <MixerLeftoverFields
        legend="Leftover (optional now; the sprayer can record it later)"
        disposition={leftover}
        gallons={leftoverText}
        onDisposition={setLeftover}
        onGallons={setLeftoverText}
        disabled={saving}
        optional
      />

      {tried && problems.length > 0 && (
        <ul role="alert" className="list-disc space-y-1 rounded-lg border border-red-200 bg-red-50 p-3 pl-8 text-sm text-red-700">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}

      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" size="lg" onClick={props.onCancel} disabled={saving}>Back to jobs</Button>
      </div>
      <PinnedAction onClick={submit} loading={saving}>{saving ? 'Saving…' : 'Confirm load'}</PinnedAction>
      <MixerAlreadyOnTank row={asking && named([asking])[0]} already={asking ? named(sameProductRows(asking, rows)) : []} leaving={leaving} warehouses={props.warehouses} jobLabel={jobLabel}
        onAddMore={addMore} onGoTo={goToRow} onClose={() => setAsking(null)} />
    </div>
  );
}

/** What happens to the row that was being changed, when the mixer goes to another row instead. */
function leavingText(row: DraftInput): string {
  return row.product_id
    ? `the row you were changing stays ${row.product_name}, ${amountOf(row)}. Remove it if it was not added.`
    : 'the row you were filling in comes off and is not saved.';
}

function pickProblems(rigId: string, mixer: string): string[] {
  return [...(rigId ? [] : ['Pick the rig this tank is on.']), ...(mixer ? [] : ['Pick who mixed it.'])];
}

function gallonProblems(finished: string, water: string): string[] {
  const f = Number(finished);
  const w = Number(water);
  const problems: string[] = [];
  if (finished.trim() === '' || !Number.isFinite(f) || f < 0) problems.push('Enter the finished gallons.');
  if (water.trim() === '' || !Number.isFinite(w) || w < 0) problems.push('Enter the water gallons (0 for a dry load).');
  else if (Number.isFinite(f) && w > f) problems.push('Water cannot be more than the finished gallons.');
  return problems;
}

/** Reports every pick, also of the rig that is picked already: a dropdown given its value drops that one, so this one is given only what to show. */
function RigPicker({ rigs, rigId, onPick, disabled }: { rigs: Choice[]; rigId: string; onPick: (id: string) => void; disabled: boolean }) {
  const picked = rigs.find((rig) => rig.id === rigId);
  return (
    <Dropdown label="Rig" value={null} valueLabel={picked && <span className="text-nav-dark">{picked.name}</span>} onChange={onPick} placeholder="Pick the rig" disabled={disabled}
      options={rigs.map((r) => ({ value: r.id, label: r.name, description: r === picked ? 'Picked. Tap to check its carry-in again.' : undefined }))} />
  );
}

function DifferentRigs({ jobs }: { jobs: MixableJob[] }) {
  const assignedRigs = [...new Set(jobs.map((j) => j.rig_name).filter((name): name is string => !!name))];
  if (assignedRigs.length < 2) return null;
  return (
    <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
      These jobs are assigned to different rigs ({assignedRigs.join(', ')}). The load is recorded on the rig you pick.
    </p>
  );
}
