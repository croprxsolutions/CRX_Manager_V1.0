import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import PageHeader from '../components/ui/PageHeader';
import PinnedAction from '../components/ui/PinnedAction';
import { LoadFailedState } from '../components/ui/EmptyState';
import { SkeletonCard } from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { assertRpcResult, supabaseUntyped } from '../lib/db';
import { isDefinitiveRpcRejection } from '../lib/idempotency';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import MixerJobList from '../components/field-app/MixerJobList';
import MixerLoadForm from '../components/field-app/MixerLoadForm';
import MixerLoadView from '../components/field-app/MixerLoadView';
import SavedTanksModal, { type SavedTank } from '../components/field-app/SavedTanksModal';
import { currentInputs, needsPlan, planFingerprint, proposeRows, savedAsAsked, type DraftInput } from '../components/field-app/mixerLoadDraft';
import MixerJobLoadsModal from '../components/field-app/MixerJobLoadsModal';
import type { PendingTank } from '../types';
import { tankConfirmKey, useUnsettledLoadId } from '../components/field-app/useUnsettledLoadId';
import { tankCode } from '../components/field-app/tankCode';
import { useMixerJobs } from '../components/field-app/useMixerJobs';
import {
  confirmLoad, correctLoad, isJobNotMixable, loadFieldLoad, loadJobLoads, loadMixableJobs, loadRecipe,
  mixerErrorMessage,
  type Choice, type ConfirmLoadRequest, type FieldLoad, type JobLoadSummary, type LeftoverDisposition, type LoadInputRequest, type MixableJob, type RecipeLine,
} from '../components/field-app/mixerTabletApi';

type View =
  | { kind: 'list' }
  | { kind: 'mix'; loadId: string; jobs: MixableJob[]; rows: DraftInput[]; recipe: RecipeLine[] | null; note: string | null }
  | { kind: 'load'; load: FieldLoad };

/**
 * Mixer tablet (field app slice 2): pick open jobs, confirm what went into the tank (stock leaves once, here),
 * correct a load with a reason, and record its leftover. The office uses the same screen to enter a load for a
 * job mixed without the tablet. Every rule is enforced by the field-load database functions; this screen only
 * shows their refusals in plain words. Hidden from the menus until field loading is switched on.
 */
export default function MixerTablet() {
  const { profile } = useAuth();
  return <OperatorMixer key={profile?.id} profileId={profile?.id} />;
}

const messageOf = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? '');
/** The database's words for a tank someone has changed since it was read. */
const CHANGED = /^This load has changed/;
const MISMATCH = /^(IDEMPOTENCY_(INTENT|ARGUMENT)_MISMATCH|FIELD_LOAD_ID_REQUEST_MISMATCH)/;

/** What was sent, and the same rows in words. */
interface Correction { reason: string; inputs: LoadInputRequest[]; typed: string[] }

/** A correction belongs to one tank as it was read. */
const scopeOf = (load: FieldLoad) => `${load.load_id}:${load.current_revision_id}`;

/**
 * What came after a revision of a tank: one of these corrections, or another one. A revision is corrected once at most, so when
 * someone else's came first none of these can be saved any more. One by this login that differs in any row, whose product it is
 * included, is not taken for either.
 */
function whatFollowed(now: FieldLoad, revisionId: string, corrections: Correction[], actor: string): 'ours' | 'another' | 'unknown' {
  const next = now.revisions.find((revision) => revision.corrects_revision_id === revisionId);
  if (!next?.performed_by) return 'unknown';
  if (next.performed_by !== actor) return 'another';
  const before = now.revisions.find((revision) => revision.revision_id === revisionId)?.inputs ?? [];
  const same = ({ reason, inputs }: Correction) => next.reason?.trim() === reason.trim() && savedAsAsked(inputs, before, next.inputs);
  return corrections.some(same) ? 'ours' : 'unknown';
}

const SAVED_BEFORE = 'Your earlier correction of this tank was saved, so this one was not.';
const CHANGED_SINCE = 'This load has changed since you opened it, so nothing was saved.';
/** What to say when a correction was refused and the tank, read again, has changed. */
const SETTLED = {
  ours: SAVED_BEFORE,
  another: 'Another correction of this tank was saved first, so yours was not.',
  unknown: 'It is not known whether your earlier correction was saved.',
};

/** Only a real id from the link may be looked up or become part of the way back. */
const idFrom = (value: string | null) => (value && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value : null);

function OperatorMixer({ profileId }: { profileId?: string }) {
  const { toast } = useToast();
  const mixer = useMixerJobs();
  const { jobs, choices, loading, loadFailed, selected, setSelected, refresh } = mixer;
  const { view, setView, saving, setSaving, startMix, confirm, savedTanks, closeSavedTanks, leaveLoad } = useTankActions(profileId, mixer);
  const { startCorrection, correct, cancelCorrection, leftover, leftoverSavedFor, refusedOn, forgetNotSaved } = useTankChanges(profileId, { setView, setSaving, refresh });
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // The office's Field work review links here to correct one tank (?load=…&job=…); going back returns to that job.
  const [linkedLoad, linkedJob] = [idFrom(params.get('load')), idFrom(params.get('job'))];
  const linkOpened = useRef(false);
  const [jobLoads, setJobLoads] = useState<{ job: MixableJob; loads: JobLoadSummary[] } | null>(null);

  function toggle(jobId: string) {
    setSelected((current) => (current.has(jobId)
      ? new Set([...current].filter((id) => id !== jobId))
      : new Set([...current, jobId])));
  }

  async function openLoad(loadId: string) {
    setSaving(true);
    try {
      const load = await loadFieldLoad(loadId);
      setJobLoads(null);
      setView({ kind: 'load', load });
    } catch (error) {
      toast('error', mixerErrorMessage(error, 'Could not open that load.'));
      // The office came here for this one tank: without it, go back to the job.
      if (loadId === linkedLoad && linkedJob) navigate(`/jobs/${linkedJob}`);
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    if (!linkedLoad || linkOpened.current) return;
    linkOpened.current = true;
    void openLoad(linkedLoad);
  });

  function back(loadId: string) {
    forgetNotSaved();
    leaveLoad(loadId);
    if (linkedJob && loadId === linkedLoad) navigate(`/jobs/${linkedJob}`);
  }

  async function listLoads(job: MixableJob) {
    setSaving(true);
    try {
      setJobLoads({ job, loads: await loadJobLoads(job.job_id) });
    } catch (error) {
      toast('error', mixerErrorMessage(error, 'Could not list the loads for this job.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-4">
      <PageHeader title="Mixer" accent="Tablet" subtitle="Pick the jobs, confirm what went in the tank, then record the leftover." large />
      {loading && !choices && <div className="space-y-3" aria-busy="true"><SkeletonCard /><SkeletonCard /></div>}
      {loadFailed && !choices && <LoadFailedState onRetry={() => void refresh()} />}
      {choices && view.kind === 'list' && (
        <>
          <MixerJobList jobs={jobs} selected={selected} onToggle={toggle} onOpenLoad={(id) => void openLoad(id)} onListLoads={(job) => void listLoads(job)} busy={saving || loading} />
          {jobs.length > 0 && (
            <PinnedAction onClick={() => void startMix()} disabled={selected.size === 0 || loading} loading={saving}>{mixLabel(selected.size)}</PinnedAction>
          )}
        </>
      )}
      {choices && view.kind === 'mix' && (
        <MixerLoadForm
          key={view.loadId}
          loadId={view.loadId}
          jobs={view.jobs}
          allJobs={jobs}
          initialRows={view.rows}
          recipe={view.recipe}
          proposalNote={view.note}
          rigs={choices.rigs}
          mixerNames={choices.mixerNames}
          products={choices.products}
          warehouses={choices.warehouses}
          saving={saving}
          onCancel={() => setView({ kind: 'list' })}
          onConfirm={(request) => void confirm(request)}
        />
      )}
      {choices && view.kind === 'load' && (
        <MixerLoadView
          key={`${view.load.load_id}:${view.load.current_revision_id}:${view.load.leftover_disposition ?? ''}`}
          load={view.load}
          products={choices.products}
          warehouses={choices.warehouses}
          saving={saving}
          leftoverMayBeOld={leftoverMayBeOld(view.load, jobs) && leftoverSavedFor !== view.load.current_revision_id}
          backLabel={linkedJob && view.load.load_id === linkedLoad ? 'Back to the job' : 'Back to jobs'}
          onBack={() => back(view.load.load_id)}
          onStartCorrection={(open) => void startCorrection(view.load, open)}
          onCorrect={(reason, inputs, typed) => void correct(view.load, { reason, inputs, typed })}
          {...refusedOn(view.load)}
          onCancelCorrection={(close) => void cancelCorrection(view.load, close)}
          onLeftover={(disposition, gallons) => void leftover(view.load, disposition, gallons)}
        />
      )}
      <SavedTanksModal tanks={savedTanks} draftOpen={view.kind === 'mix'} onClose={() => closeSavedTanks(false)} onChecked={() => closeSavedTanks(true)} />
      <MixerJobLoadsModal value={jobLoads} busy={saving} onClose={() => setJobLoads(null)} onOpen={(id) => void openLoad(id)} />
    </div>
  );
}

/**
 * A correction leaves an earlier leftover out of date until it is recorded again; on a closed job it follows the correction.
 * shortcut: get_field_load does not say which revision the leftover belongs to, so this can also show when it is current.
 */
function leftoverMayBeOld(load: FieldLoad, openJobs: MixableJob[]): boolean {
  return load.leftover_disposition != null && load.revisions.length > 1
    && load.jobs.every((job) => openJobs.some((open) => open.job_id === job.job_id));
}

/** The ticked jobs as they are now, so the plan's acres are today's, not from when the list loaded (mr-a); null if one has closed. */
async function readTicked(ticked: MixableJob[]): Promise<MixableJob[] | null> {
  const fresh = await loadMixableJobs();
  const picked = ticked.flatMap((job) => fresh.find((f) => f.job_id === job.job_id) ?? []);
  return picked.length === ticked.length ? picked : null;
}

/**
 * The proposed tank rows and the recipe panel's lines. A repeat load still opens when the recipe cannot be read, its
 * rows coming from the last tank (Sol r1 MED); never for a closed job (Sol r3 MED), a first load, or a substitute that
 * lost its planned product (Codex App P2). Then the read's error is thrown for the caller to show.
 */
async function proposeTank(picked: MixableJob[], warehouses: Choice[]) {
  // Every job's answer is read before deciding, so one job's timeout never hides another's "closed" (mr-g).
  // A "closed" answer ends the wait at once, so one job that never answers cannot hold the screen (Luna MED).
  const reads = await new Promise<PromiseSettledResult<RecipeLine[]>[]>((resolve) => {
    const settled: PromiseSettledResult<RecipeLine[]>[] = [];
    let waiting = picked.length;
    picked.forEach((job, index) => {
      loadRecipe([job.job_id]).then(
        (value): PromiseSettledResult<RecipeLine[]> => ({ status: 'fulfilled', value }),
        (reason: unknown): PromiseSettledResult<RecipeLine[]> => ({ status: 'rejected', reason }),
      ).then((result) => {
        settled[index] = result;
        waiting -= 1;
        if (waiting === 0 || (result.status === 'rejected' && isJobNotMixable(result.reason))) resolve(settled);
      });
    });
  });
  const errors = reads.flatMap((read) => (read.status === 'rejected' ? [read.reason as unknown] : []));
  const recipeError = errors.find(isJobNotMixable) ?? errors[0] ?? null;
  const recipe = errors.length > 0 ? null : reads.flatMap((read) => (read.status === 'fulfilled' ? read.value : []));
  const proposal = proposeRows(picked, recipe, warehouses);
  if (recipeError && (isJobNotMixable(recipeError) || proposal.noPlan.length > 0 || needsPlan(proposal.rows))) throw recipeError;
  return { ...proposal, recipe };
}

const NOT_KNOWN = 'The load may not have been confirmed. Tap Confirm load again; it will not be saved twice.';

function mixLabel(count: number): string {
  if (count === 0) return 'Tick the jobs for this tank';
  return `Mix a load for ${count} job${count === 1 ? '' : 's'}`;
}

function isLoad(value: unknown): value is FieldLoad {
  return typeof value === 'object' && value != null && 'load_id' in value && 'revisions' in value;
}

/** The two changes a mixer may make to a saved tank: a correction and its leftover. */
function useTankChanges(profileId: string | undefined, { setView, setSaving, refresh }: {
  setView: (view: View) => void; setSaving: (saving: boolean) => void; refresh: ReturnType<typeof useMixerJobs>['refresh'];
}) {
  const { toast } = useToast();
  const actor = profileId ?? 'signed-out';
  const correctKeys = useIdempotencyKey('correct_field_load', actor);
  // Tanks that may not be as shown here: a correction got no answer. Kept to tell later whether one of them was saved.
  const uncertain = useRef(new Map<string, Correction[]>());
  // A refused correction, shown beside the tank as it is now until one is saved or the mixer leaves the tank.
  const [notSaved, setNotSaved] = useState<(Correction & { loadId: string }) | null>(null);
  // One refused because the tank had changed, while the tank could not be read: its form can only be left, which reads it again.
  const [outOfDate, setOutOfDate] = useState<(Correction & { scope: string }) | null>(null);
  const leftoverUnanswered = useRef(new Set<string>());
  const leftoverKeys = useIdempotencyKey('record_field_load_leftover', actor);
  // The revision whose leftover was saved here, so the tablet does not ask for it again.
  const [leftoverSavedFor, setLeftoverSavedFor] = useState<string | null>(null);

  async function afterLoadChange(loadId: string, fallback: FieldLoad | null, message: string) {
    toast('success', message);
    try {
      setView({ kind: 'load', load: await loadFieldLoad(loadId) });
    } catch {
      if (fallback) setView({ kind: 'load', load: fallback }); else setView({ kind: 'list' });
    }
    void refresh();
  }

  /** A correction names the saved rows by their ids. A tank shown without them (an old answer) is read again first. */
  async function startCorrection(load: FieldLoad, open: () => void) {
    const complete = (tank: FieldLoad) => currentInputs(tank).every((input) => input.input_id);
    if (complete(load)) {
      open();
      return;
    }
    setSaving(true);
    try {
      const now = await loadFieldLoad(load.load_id);
      if (!complete(now)) {
        toast('error', 'This tank cannot be corrected with this version of the app. Reload the app, then open the tank again.');
        return;
      }
      setView({ kind: 'load', load: now });
      if (now.current_revision_id === load.current_revision_id && now.leftover_disposition === load.leftover_disposition) open();
      else toast('info', 'This tank has changed since you opened it. Check it, then tap Correct load again.');
    } catch (error) {
      toast('error', mixerErrorMessage(error, 'Could not read this tank again, so it is not open for a correction yet. Try again.', false));
    } finally {
      setSaving(false);
    }
  }

  // Who may correct is the database's rule from the approved contract (CONTRACT-batch-stock.md, Who may act): admin,
  // sales reps with Jobs and applicators while no work entry links the load, then admin only. The screen adds no rule.
  async function correct(load: FieldLoad, asked: Correction) {
    const scope = scopeOf(load);
    setSaving(true);
    try {
      const result = await correctLoad(load.load_id, load.current_revision_id, asked.reason, asked.inputs, correctKeys.getKeyFor(scope));
      correctKeys.resetKeyFor(scope);
      // A repeated save is answered with the tank as it was then; someone may have corrected it since, so never show that.
      const current = isLoad(result) && !uncertain.current.has(scope) ? result : null;
      uncertain.current.delete(scope);
      setNotSaved(null);
      await afterLoadChange(load.load_id, current, 'Load corrected. Stock was adjusted to match.');
    } catch (error) {
      // No answer, or one from a gateway in between: only the database can say it was refused.
      if (isDefinitiveRpcRejection(error) || MISMATCH.test(messageOf(error))) await refused(load, asked, error);
      else {
        uncertain.current.set(scope, [...(uncertain.current.get(scope) ?? []), asked]);
        toast('error', 'The correction may not have been saved. Tap Save correction again; it will not be counted twice.');
      }
    } finally {
      setSaving(false);
    }
  }

  /**
   * The database refused a correction. When it says the tank has changed, or an earlier try got no answer, the tank itself is read
   * to say what was saved. A tank that changed is shown as it is now with the refused correction beside it: nothing can be saved
   * from the old one any more.
   */
  async function refused(load: FieldLoad, asked: Correction, error: unknown) {
    const unanswered = uncertain.current.get(scopeOf(load)) ?? [];
    // The key is only refused once an earlier request with it has saved.
    const mismatch = MISMATCH.test(messageOf(error));
    const old = mismatch || CHANGED.test(messageOf(error));
    if (!old && unanswered.length === 0) {
      toast('error', mixerErrorMessage(error, 'The correction was not saved.'));
      return;
    }
    const refusal = mixerErrorMessage(error, 'This try was refused.', false);
    const now = await loadFieldLoad(load.load_id).catch(() => null);
    if (now && now.current_revision_id !== load.current_revision_id) {
      const followed = mismatch ? 'ours' : whatFollowed(now, load.current_revision_id, unanswered, actor);
      showAsItIs(now, load, asked, unanswered.length > 0 || mismatch ? SETTLED[followed] : CHANGED_SINCE);
      return;
    }
    if (old) setOutOfDate({ ...asked, scope: scopeOf(load) });
    if (mismatch || (old && unanswered.length === 0)) toast('error', `${mismatch ? SAVED_BEFORE : CHANGED_SINCE} Tap Cancel correction to see the tank as it is now.`);
    else if (now) toast('error', `${refusal} Your earlier try is not on this tank yet, but it may still go through. Tap Cancel correction to check the tank.`);
    else toast('error', `${refusal} It is not known whether your earlier try was saved. Tap Cancel correction to check the tank.`);
  }

  function showAsItIs(now: FieldLoad, was: FieldLoad, asked: Correction, happened: string) {
    const onIt = whatFollowed(now, was.current_revision_id, [asked], actor) === 'ours';
    setView({ kind: 'load', load: now });
    setNotSaved(onIt ? null : { ...asked, loadId: now.load_id });
    void refresh();
    if (onIt) toast('info', 'Your earlier correction of this tank was saved, so this try was not needed. The tank is shown as it is now.');
    else toast('error', `${happened} The tank is shown as it is now, with what you typed beside it. Check it before correcting it again.`);
  }

  /**
   * Leaving the form after a save without a clear answer reads the tank again: a correction that did save is shown, never
   * lost or entered twice. One that is not there yet may still arrive, so its key stays: it and a new one cannot both count.
   */
  async function cancelCorrection(load: FieldLoad, close: () => void) {
    const old = outOfDate?.scope === scopeOf(load) ? outOfDate : null;
    if (!old && !uncertain.current.has(scopeOf(load))) {
      close();
      return;
    }
    setSaving(true);
    try {
      const now = await loadFieldLoad(load.load_id);
      setView({ kind: 'load', load: now });
      if (old) setNotSaved(whatFollowed(now, load.current_revision_id, [old], actor) === 'ours' ? null : { ...old, loadId: load.load_id });
      setOutOfDate(null);
      close();
      toast('info', now.current_revision_id === load.current_revision_id
        ? 'Your correction is not on this tank yet, but it may still go through. Open the tank again to check before correcting it.'
        : 'This tank has changed since you opened it, maybe by your earlier correction. Check it before correcting it again.');
    } catch {
      toast('error', 'Could not check whether the correction was saved, so it is still open. Try again.');
    } finally {
      setSaving(false);
    }
  }

  async function leftover(load: FieldLoad, disposition: LeftoverDisposition, gallons: number) {
    const scope = `${load.load_id}:${load.current_revision_id}`;
    setSaving(true);
    try {
      const { data, error } = await supabaseUntyped.rpc('record_field_load_leftover', {
        p_load_id: load.load_id,
        p_expected_revision_id: load.current_revision_id,
        p_leftover_gallons: gallons,
        p_disposition: disposition,
        p_idempotency_key: leftoverKeys.getKeyFor(scope),
      });
      if (error) throw error;
      assertRpcResult(data, 'record_field_load_leftover');
      leftoverKeys.resetKeyFor(scope);
      setLeftoverSavedFor(load.current_revision_id);
      await afterLoadChange(load.load_id, null, 'Leftover saved.');
    } catch (error) {
      const answered = isDefinitiveRpcRejection(error) || MISMATCH.test(messageOf(error));
      const earlierTry = leftoverUnanswered.current.has(scope);
      if (!answered) leftoverUnanswered.current.add(scope);
      // The database takes one leftover per mix and answers a second one as "changed": the same mix means it is already recorded.
      // A key refused for other amounts says the same. For any other refusal the tank cannot tell: after a correction it still shows
      // the leftover recorded before it.
      const mismatch = MISMATCH.test(messageOf(error));
      const now = mismatch || CHANGED.test(messageOf(error)) ? await loadFieldLoad(load.load_id).catch(() => null) : null;
      if (now?.leftover_disposition && now.current_revision_id === load.current_revision_id) {
        setLeftoverSavedFor(now.current_revision_id);
        setView({ kind: 'load', load: now });
        toast('info', 'The leftover for this mix was already recorded, so nothing was changed.');
      } else if (!answered) toast('error', 'The leftover may not have been saved. Tap Save leftover again; it will not be counted twice.');
      else if (earlierTry && !mismatch) toast('error', `${mixerErrorMessage(error, 'This try was refused.', false)} It is not known whether your earlier try was saved, so ask the office to check this tank.`);
      else toast('error', mixerErrorMessage(error, 'The leftover was not saved.'));
    } finally {
      setSaving(false);
    }
  }

  const refusedOn = (load: FieldLoad) => ({ outOfDate: outOfDate?.scope === scopeOf(load), notSaved: notSaved?.loadId === load.load_id ? notSaved : null });
  return { startCorrection, correct, cancelCorrection, leftover, leftoverSavedFor, refusedOn, forgetNotSaved: () => setNotSaved(null) };
}

function useTankActions(profileId: string | undefined, mixer: ReturnType<typeof useMixerJobs>) {
  const { toast } = useToast();
  const { jobs, choices, selected, setSelected, refresh } = mixer;
  const [view, setView] = useState<View>({ kind: 'list' });
  const [saving, setSaving] = useState(false);
  const { withTank, acknowledge } = useUnsettledLoadId(profileId);
  const [savedTanks, setSavedTanks] = useState<SavedTank[]>([]);
  // Tanks whose confirmation got no answer: it may still arrive.
  const unanswered = useRef(new Set<string>());

  // A receipt counts as seen when the operator leaves it, not when it arrives: a sleeping tablet may drop the tab first.
  function leaveLoad(loadId: string) {
    acknowledge(loadId);
    setView({ kind: 'list' });
  }

  function closeSavedTanks(checked: boolean) {
    if (checked) savedTanks.forEach(({ id }) => acknowledge(id));
    setSavedTanks([]);
  }

  async function startMix() {
    if (saving) return;
    const ticked = jobs.filter((job) => selected.has(job.job_id));
    if (ticked.length === 0) return;
    setSaving(true);
    try {
      await withTank((tank) => prepareTank(tank, ticked));
    } catch (error) {
      toast('error', mixerErrorMessage(error, 'Could not load the job plans. Try again.'));
      if (isJobNotMixable(error)) void refresh();
    } finally {
      setSaving(false);
    }
  }

  async function prepareTank(tank: PendingTank, ticked: MixableJob[]) {
    if (!choices) return;
    const unsettledLoadId = tank.read();
    // Everything this login opened since this tab last looked, oldest first, before a new ID can exist.
    const saved: SavedTank[] = [];
    const unchecked = tank.unchecked();
    // An erased shared ID must not strand its tank: with nothing pending, the last tank opened is still the one to
    // finish. The same ID and retry key keep a late save from counting twice.
    const pendingId = unsettledLoadId ?? unchecked.at(-1);
    for (const id of unchecked) {
      const found = await findSaved(tank, id);
      if (found) saved.push(found);
      else if (id !== pendingId) {
        toast('error', `Cannot verify ${tankCode(id)}. Check the saved loads with the office, then close this tab and open the mixer in a new one.`);
        return;
      }
    }
    if (saved.length > 0) {
      showSaved(saved);
      return;
    }
    const picked = await readTicked(ticked);
    if (!picked) {
      toast('error', 'A ticked job is no longer open to mix. The list was refreshed; tick the jobs again.');
      void refresh();
      return;
    }
    const { rows, noPlan, changedPlan, recipe } = await proposeTank(picked, choices.warehouses);
    // A first load needs the plan (Luna r3 MED); every mixer can now read it, so an empty plan is the office's to fill.
    if (noPlan.length > 0) {
      toast('error', `${noPlan.join(', ')} ${noPlan.length === 1 ? 'has' : 'have'} no products planned yet. Ask the office to add them to the job before its first load.`);
      return;
    }
    const note = (pendingId ? 'If you already tapped Confirm, check saved loads first and retry only that same tank. If you backed out before confirming, continue here. ' : '')
      + 'Enter what really went in the tank. The plan for the acres left is shown under each product.'
      + (changedPlan.length > 0 ? ` The office changed the plan for ${changedPlan.join(', ')} since the last tank, so this tank starts from the current plan: pick again any product you swapped last time, and check each warehouse.` : '');
    const tankId = pendingId ?? crypto.randomUUID();
    tank.keep(tankId, unsettledLoadId);
    setView({ kind: 'mix', loadId: tankId, jobs: picked, rows, recipe, note });
  }

  /** The saved tank, or null when the server has none (reuse the same retry ID). Throws when unknown. */
  async function findSaved(tank: PendingTank, id: string): Promise<SavedTank | null> {
    let load: FieldLoad | null = null;
    try {
      load = await loadFieldLoad(id);
    } catch (error) {
      const message = ((error as { message?: string } | null)?.message ?? '').trim();
      if (message.startsWith('FIELD_LOAD_NOT_FOUND')) return null;
      if (!message.startsWith('FIELD_LOAD_ALREADY_INVOICED') && !message.startsWith('FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE')) throw error;
    }
    tank.clear(id);
    return { id, load };
  }

  function showSaved(saved: SavedTank[]) {
    const [{ load }] = saved;
    if (view.kind !== 'mix') setSelected(new Set());
    if (saved.length === 1 && load && view.kind !== 'mix') {
      toast('info', 'This tank was already recorded. Check the amounts before starting another.');
      setView({ kind: 'load', load });
    } else {
      setSavedTanks(saved);
    }
    void refresh();
  }

  /** Shows this tank if it was already saved. */
  async function showIfSaved(tank: PendingTank, id: string): Promise<boolean> {
    const saved = await findSaved(tank, id);
    if (saved) showSaved([saved]);
    return !!saved;
  }

  async function confirm(request: ConfirmLoadRequest) {
    setSaving(true);
    try {
      await withTank((tank) => submitTank(tank, request));
    } catch (error) {
      toast('error', mixerErrorMessage(error, NOT_KNOWN));
    } finally {
      setSaving(false);
    }
  }

  async function submitTank(tank: PendingTank, request: ConfirmLoadRequest) {
    const id = request.loadId;
    const planChanged = await planChangedWhileOpen();
    const stale = tank.read() !== id;
    if (stale || planChanged) {
      if (await showIfSaved(tank, id)) return;
      if (planChanged) void refresh();
      toast('error', stale
        ? 'The pending tank changed. Check saved loads with the office before starting again.'
        : 'The job plan changed or could not be checked. Go back to jobs and check this tank before starting again.');
      return;
    }
    tank.keep(id, id);
    let load: FieldLoad;
    try {
      load = await confirmLoad(request, tankConfirmKey(id));
    } catch (error) {
      // No answer, or one from a gateway in between: only the database can say it was refused.
      if (!isDefinitiveRpcRejection(error) && !MISMATCH.test(messageOf(error))) {
        unanswered.current.add(id);
        toast('error', NOT_KNOWN);
        return;
      }
      // An earlier try, here or in another tab, may have been saved with its reply lost. The tank itself says so.
      const saved = await showIfSaved(tank, id).catch(() => null);
      if (saved) return;
      toast('error', saved === false ? mixerErrorMessage(error, NOT_KNOWN, !unanswered.current.has(id))
        : `${mixerErrorMessage(error, 'This try was refused.', false)} It is not known whether an earlier try was saved. Check the saved loads before trying again.`);
      return;
    }
    tank.clear(id);
    // The server answers a replay exactly like a first save, so never imply this tap took stock again.
    toast('success', `${tankCode(id)} is recorded. Stock was taken once for this tank.`);
    setSelected(new Set());
    setView({ kind: 'load', load });
    void refresh();
  }

  // The plan is read again at Confirm. A form opened on a read plan is refused if that read fails or differs (Luna HIGH);
  // one opened on an unreadable plan is refused once the plan can be read, so the tank starts from it (Sol r5 MED), and
  // otherwise left to the database's own checks.
  async function planChangedWhileOpen(): Promise<boolean> {
    if (view.kind !== 'mix') return false;
    const now = await loadRecipe(view.jobs.map((job) => job.job_id)).catch(() => null);
    if (!view.recipe) return now != null;
    return now == null || planFingerprint(now) !== planFingerprint(view.recipe);
  }

  return { view, setView, saving, setSaving, startMix, confirm, savedTanks, closeSavedTanks, leaveLoad };
}
