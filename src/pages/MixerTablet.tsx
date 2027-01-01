import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import OtherRepNotice from '../components/jobs/OtherRepNotice';
import { useOtherRepWarning } from '../hooks/useOtherRepWarning';
import MixerJobList from '../components/field-app/MixerJobList';
import MixerLoadForm from '../components/field-app/MixerLoadForm';
import MixerLoadView from '../components/field-app/MixerLoadView';
import SavedTanksModal, { type SavedTank } from '../components/field-app/SavedTanksModal';
import { currentInputs, needsPlan, planFingerprint, proposeRows, type DraftInput, type TypedCorrection } from '../components/field-app/mixerLoadDraft';
import MixerJobLoadsModal from '../components/field-app/MixerJobLoadsModal';
import type { PendingTank } from '../types';
import { tankConfirmKey, useUnsettledLoadId } from '../components/field-app/useUnsettledLoadId';
import { tankCode } from '../components/field-app/tankCode';
import { useMixerJobs } from '../components/field-app/useMixerJobs';
import {
  confirmLoad, correctLoad, isJobNotMixable, isRigOutOfUse, loadFieldLoad, loadJobLoads, loadRecipe,
  mixerErrorMessage,
  type Choice, type ConfirmLoadRequest, type FieldLoad, type JobLoadSummary, type LeftoverDisposition, type LoadInputRequest, type MixableJob, type RecipeLine,
} from '../components/field-app/mixerTabletApi';

type View =
  | { kind: 'list' }
  | { kind: 'mix'; loadId: string; jobs: MixableJob[]; rows: DraftInput[]; recipe: RecipeLine[] | null; note: string | null }
  /** `turn` goes up when an open correction must close, though the tank reads the same. */
  | { kind: 'load'; load: FieldLoad; turn?: number };

/**
 * Mixer tablet (field app slice 2): pick open jobs, confirm what went into the tank (stock leaves once, here),
 * correct a load with a reason, and record its leftover. The office uses the same screen to enter a load for a
 * job mixed without the tablet. Every rule is enforced by the field-load database functions; this screen only
 * shows their refusals in plain words. Hidden from the menus until field loading is switched on.
 */
export default function MixerTablet() {
  const { profile } = useAuth();
  const [params] = useSearchParams();
  // Another login, or a link to another tank, starts a new screen: nothing still on its way for the old one can act on it.
  return <OperatorMixer key={`${profile?.id}:${idFrom(params.get('load')) ?? ''}`} profileId={profile?.id} />;
}

const messageOf = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? '');
/** The database's words for a tank someone has changed since it was read. */
const CHANGED = /^This load has changed/;
const MISMATCH = /^(IDEMPOTENCY_(INTENT|ARGUMENT)_MISMATCH|FIELD_LOAD_ID_REQUEST_MISMATCH)/;

/** Only an answer with a database code is a refusal; a gateway in between may send the same words. */
const refusedByDatabase = (error: unknown) => isDefinitiveRpcRejection(error)
  || (MISMATCH.test(messageOf(error)) && isDefinitiveRpcRejection({ code: (error as { code?: unknown }).code }));

/** A correction belongs to one tank as it was read. */
const scopeOf = (load: FieldLoad) => `${load.load_id}:${load.current_revision_id}`;

/**
 * What is on screen, and the one rule for who may change it: going to another screen, and starting a tank read or a save, each take
 * the next number. An answer may touch the screen only while its number is still the last one and the mixer is on this page.
 */
function useScreen() {
  const [view, setView] = useState<View>({ kind: 'list' });
  const last = useRef(0);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => { left.current = true; };
  }, []);

  /** The mixer goes to another screen. */
  function go(next: View) {
    last.current += 1;
    setView(next);
  }

  /** Call this as a tank read or a save starts. A save keeps its number for the read that follows it. */
  function start() {
    const mine = ++last.current;
    const owns = () => !left.current && last.current === mine;
    return {
      owns,
      /** Shows the tank, or the list when it could not be read. */
      show(load: FieldLoad | null, close = false) {
        if (!owns()) return;
        setView((now) => (load ? { kind: 'load', load, turn: ((now.kind === 'load' && now.turn) || 0) + (close ? 1 : 0) } : { kind: 'list' }));
      },
    };
  }

  return { view, go, start };
}
type Ticket = ReturnType<ReturnType<typeof useScreen>['start']>;

/** A form or a saved tank opened from the job list starts at the top, not as far down as the list was scrolled. Nothing else moves the page. */
function useOpensAtTop(shown: View['kind'] | null) {
  const before = useRef(shown);
  useLayoutEffect(() => {
    if (before.current === 'list' && shown !== 'list') document.getElementById('main-content')?.scrollIntoView?.({ block: 'start' });
    before.current = shown;
  }, [shown]);
}

/** The jobs on the tank on screen, being mixed or already saved. */
function jobIdsOf(view: View): string[] {
  if (view.kind === 'list') return [];
  return (view.kind === 'mix' ? view.jobs : view.load.jobs).map((job) => job.job_id);
}

/** Only a real id from the link may be looked up or become part of the way back. */
const idFrom = (value: string | null) => (value && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value : null);

/** Said before mixing for another rep's job: the first load starts it, and the start settles who pays. */
const startsJobs = (kind: string) => (kind === 'mix'
  ? "A job that has not started yet starts now. It then bills each field by Field Setup, or to the field's owner, also where another farm was picked by hand." : '');

function OperatorMixer({ profileId }: { profileId?: string }) {
  const { toast } = useToast();
  const mixer = useMixerJobs();
  const { jobs, choices, loading, loadFailed, selected, setSelected, refresh } = mixer;
  const { screen, saving, setSaving, startMix, confirm, savedTanks, closeSavedTanks, leaveLoad } = useTankActions(profileId, mixer);
  const { startCorrection, correct, cancelCorrection, leftover, leftoverSavedFor, typed, dismissTyped } = useTankChanges(profileId, { start: screen.start, setSaving, refresh });
  const { view } = screen;
  useOpensAtTop(choices && view.kind);
  const otherRep = useOtherRepWarning(jobIdsOf(view));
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
    const ticket = screen.start();
    try {
      const load = await loadFieldLoad(loadId);
      if (!ticket.owns()) return;
      setJobLoads(null);
      ticket.show(load);
    } catch (error) {
      if (!ticket.owns()) return;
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
      {choices && <OtherRepNotice warning={otherRep} tank
        asked={startsJobs(view.kind)} />}
      {choices && view.kind === 'mix' && (
        <MixerLoadForm
          key={view.loadId}
          loadId={view.loadId}
          jobs={view.jobs}
          jobsRead={mixer.jobsRead}
          initialRows={view.rows}
          recipe={view.recipe}
          proposalNote={view.note}
          rigs={choices.rigs}
          mixerNames={choices.mixerNames}
          products={choices.products}
          warehouses={choices.warehouses}
          saving={saving}
          onCancel={() => screen.go({ kind: 'list' })}
          // An unsaved tank keeps its id when other jobs are ticked for it, so the jobs are part of which try this is.
          onConfirm={(request, rigOutOfUse) => otherRep.ask(() => void confirm(request, rigOutOfUse), `confirm:${request.loadId}:${request.jobIds.join()}`)}
        />
      )}
      {choices && view.kind === 'load' && (
        <MixerLoadView
          key={`${view.load.load_id}:${view.load.current_revision_id}:${view.load.leftover_disposition ?? ''}:${view.turn ?? 0}`}
          load={view.load}
          products={choices.products}
          warehouses={choices.warehouses}
          saving={saving}
          leftoverMayBeOld={leftoverMayBeOld(view.load, jobs, leftoverSavedFor === view.load.current_revision_id)}
          backLabel={linkedJob && view.load.load_id === linkedLoad ? 'Back to the job' : 'Back to jobs'}
          onBack={() => back(view.load.load_id)}
          onStartCorrection={(open) => otherRep.ask(() => void startCorrection(view.load, open))}
          onCorrect={(mine, inputs) => otherRep.ask(() => void correct(view.load, mine, inputs), `correct:${scopeOf(view.load)}`)}
          onCancelCorrection={(mine) => void cancelCorrection(view.load, mine)}
          typed={typed[view.load.load_id]}
          onDismissTyped={() => dismissTyped(view.load.load_id)}
          onLeftover={(disposition, gallons) => otherRep.ask(() => void leftover(view.load, disposition, gallons), `leftover:${scopeOf(view.load)}`)}
        />
      )}
      <SavedTanksModal tanks={savedTanks} draftOpen={view.kind === 'mix'} onClose={() => closeSavedTanks(false)} onChecked={() => closeSavedTanks(true)} />
      <MixerJobLoadsModal value={jobLoads} busy={saving} onClose={() => setJobLoads(null)} onOpen={(id) => void openLoad(id)} />
    </div>
  );
}

/**
 * A correction leaves an earlier leftover out of date until it is recorded again, and no open job on the tank can close until then.
 * The tank says which it is; one that does not say (the database not updated yet) is asked about unless it was saved here. A tank
 * never corrected is not asked about: the reply of its first save is made before the leftover is stamped.
 */
function leftoverMayBeOld(load: FieldLoad, openJobs: MixableJob[], savedHere: boolean): boolean {
  return load.leftover_disposition != null && load.revisions.length > 1 && !(load.leftover_is_current ?? savedHere)
    && load.jobs.some((job) => openJobs.some((open) => open.job_id === job.job_id));
}

/** The ticked jobs as they are now, so the plan's acres are today's, not from when the list loaded (mr-a); null if one has closed. */
async function readTicked(ticked: MixableJob[], readJobs: () => Promise<MixableJob[]>): Promise<MixableJob[] | null> {
  const fresh = await readJobs();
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
function useTankChanges(profileId: string | undefined, { start, setSaving, refresh }: {
  start: () => Ticket; setSaving: (saving: boolean) => void; refresh: ReturnType<typeof useMixerJobs>['refresh'];
}) {
  const { toast } = useToast();
  const actor = profileId ?? 'signed-out';
  const correctKeys = useIdempotencyKey('correct_field_load', actor);
  // Tanks that may not be as shown here: 'maybe' after a correction got no answer, 'old' once the database has said so. Neither is
  // corrected before it is read again, and an old one not before a newer one is on screen.
  const doubts = useRef(new Map<string, 'maybe' | 'old'>());
  // What was typed for a tank in doubt, by tank: shown beside it until a correction of it is saved or the mixer puts it away.
  const [typed, setTyped] = useState<Record<string, TypedCorrection[]>>({});
  const dismissTyped = (loadId: string) => setTyped(({ [loadId]: _gone, ...others }) => others);
  const leftoverUnanswered = useRef(new Set<string>());
  const leftoverKeys = useIdempotencyKey('record_field_load_leftover', actor);
  // The revision whose leftover was saved here, for a tank that does not say whether its leftover is up to date.
  const [leftoverSavedFor, setLeftoverSavedFor] = useState<string | null>(null);

  async function afterLoadChange(ticket: Ticket, loadId: string, fallback: FieldLoad | null, message: string) {
    toast('success', message);
    ticket.show(await loadFieldLoad(loadId).catch(() => fallback));
    void refresh();
  }

  /** A correction names the saved rows by their ids. A tank shown without them (an old answer), or in doubt, is read again first. */
  async function startCorrection(load: FieldLoad, open: () => void) {
    const complete = (tank: FieldLoad) => currentInputs(tank).every((input) => input.input_id);
    const doubt = doubts.current.get(scopeOf(load));
    if (!doubt && complete(load)) {
      open();
      return;
    }
    setSaving(true);
    const ticket = start();
    try {
      const now = await loadFieldLoad(load.load_id);
      if (!ticket.owns()) return;
      if (!complete(now)) {
        toast('error', 'This tank cannot be corrected with this version of the app. Reload the app, then open the tank again.');
        return;
      }
      ticket.show(now);
      const same = scopeOf(now) === scopeOf(load);
      if (same && doubt === 'old') toast('error', 'This tank has changed, but the change could not be read yet. Try again.');
      else if (same && now.leftover_disposition === load.leftover_disposition && now.leftover_gallons === load.leftover_gallons) open();
      else toast('info', 'This tank has changed since you opened it. Check it, then tap Correct load again.');
    } catch (error) {
      if (!ticket.owns()) return;
      toast('error', mixerErrorMessage(error, 'Could not read this tank again, so it is not open for a correction yet. Try again.', false));
    } finally {
      setSaving(false);
    }
  }

  // Who may correct is the database's rule from the approved contract (CONTRACT-batch-stock.md, Who may act): admin,
  // sales reps with Jobs and applicators while no work entry links the load, then admin only. The screen adds no rule.
  async function correct(load: FieldLoad, mine: TypedCorrection, inputs: LoadInputRequest[]) {
    const scope = scopeOf(load);
    setSaving(true);
    const ticket = start();
    try {
      const result = await correctLoad(load.load_id, load.current_revision_id, mine.reason, inputs, correctKeys.getKeyFor(scope));
      correctKeys.resetKeyFor(scope);
      // A repeated save is answered with the tank as it was then; someone may have corrected it since, so never show that.
      const current = isLoad(result) && !doubts.current.has(scope) ? result : null;
      doubts.current.delete(scope);
      dismissTyped(load.load_id);
      await afterLoadChange(ticket, load.load_id, current, 'Load corrected. Stock was adjusted to match.');
    } catch (error) {
      const old = MISMATCH.test(messageOf(error)) || CHANGED.test(messageOf(error));
      if (!refusedByDatabase(error)) {
        doubts.current.set(scope, doubts.current.get(scope) ?? 'maybe');
        toast('error', 'The correction may not have been saved. Tap Save correction again; it will not be counted twice.');
      } else if (old) {
        doubts.current.set(scope, 'old');
        toast('error', await checkTank(ticket, load, mine, 'This tank has changed since you opened it.'));
      } else if (doubts.current.has(scope)) toast('error', await checkTank(ticket, load, mine, mixerErrorMessage(error, 'This try was refused.', false)));
      else toast('error', mixerErrorMessage(error, 'The correction was not saved.'));
    } finally {
      setSaving(false);
    }
  }

  /**
   * A correction that may or may not be on the tank: the form closes, the tank is read again, and what was typed is shown beside
   * it. The mixer compares the two; the tablet never says what became of an earlier try. The retry key of this revision stays, so
   * a late save and a new one cannot both count. Gives the words to tell the mixer.
   */
  async function checkTank(ticket: Ticket, load: FieldLoad, mine: TypedCorrection, says: string): Promise<string> {
    setTyped(({ [load.load_id]: before = [], ...others }) => ({
      ...others, [load.load_id]: [...before.filter((other) => JSON.stringify(other) !== JSON.stringify(mine)), mine],
    }));
    const now = await loadFieldLoad(load.load_id).catch(() => null);
    ticket.show(now ?? load, true);
    const unread = !now || (scopeOf(now) === scopeOf(load) && doubts.current.get(scopeOf(load)) === 'old');
    void refresh();
    return unread ? `${says} It could not be read again just now, so it is shown as it was. Correct load reads it first.` : `${says} Check it against what you typed.`;
  }

  /** Leaving the form drops what was typed, unless the tank is in doubt. What was kept earlier stays either way. */
  async function cancelCorrection(load: FieldLoad, mine: TypedCorrection | null) {
    if (!mine || !doubts.current.has(scopeOf(load))) return;
    setSaving(true);
    const ticket = start();
    const told = await checkTank(ticket, load, mine, 'This tank may have changed.');
    if (ticket.owns()) toast('error', told);
    setSaving(false);
  }

  async function leftover(load: FieldLoad, disposition: LeftoverDisposition, gallons: number) {
    const scope = scopeOf(load);
    setSaving(true);
    const ticket = start();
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
      await afterLoadChange(ticket, load.load_id, null, 'Leftover saved.');
    } catch (error) {
      const answered = refusedByDatabase(error);
      const earlierTry = leftoverUnanswered.current.has(scope);
      if (!answered) leftoverUnanswered.current.add(scope);
      // The database takes one leftover per mix and answers a second one as "changed": the same mix means it is already recorded.
      // A key refused for other amounts says the same. For any other refusal the tank cannot tell: after a correction it still shows
      // the leftover recorded before it.
      const mismatch = answered && MISMATCH.test(messageOf(error));
      const now = mismatch || (answered && CHANGED.test(messageOf(error))) ? await loadFieldLoad(load.load_id).catch(() => null) : null;
      if (now?.leftover_disposition && now.current_revision_id === load.current_revision_id) {
        setLeftoverSavedFor(now.current_revision_id);
        ticket.show(now);
        toast('info', 'The leftover for this mix was already recorded, so nothing was changed.');
      } else if (now && now.current_revision_id !== load.current_revision_id) {
        // Corrected meanwhile: the tank just read is the one to look at, never the old one with a refusal over it.
        ticket.show(now);
        toast('error', `This tank has changed since you opened it, so this leftover was not saved. Check the tank${earlierTry ? '. It is not known whether your earlier try was saved, so ask the office to check it.' : ', then record its leftover again.'}`);
      } else if (!answered) toast('error', 'The leftover may not have been saved. Tap Save leftover again; it will not be counted twice.');
      else if (earlierTry && !mismatch) toast('error', `${mixerErrorMessage(error, 'This try was refused.', false)} It is not known whether your earlier try was saved, so ask the office to check this tank.`);
      else toast('error', mixerErrorMessage(error, 'The leftover was not saved.'));
    } finally {
      setSaving(false);
    }
  }

  return { startCorrection, correct, cancelCorrection, leftover, leftoverSavedFor, typed, dismissTyped };
}

function useTankActions(profileId: string | undefined, mixer: ReturnType<typeof useMixerJobs>) {
  const { toast } = useToast();
  const { jobs, choices, selected, setSelected, refresh, readJobs } = mixer;
  const screen = useScreen();
  const { view } = screen;
  const [saving, setSaving] = useState(false);
  const { withTank, acknowledge } = useUnsettledLoadId(profileId);
  const [savedTanks, setSavedTanks] = useState<SavedTank[]>([]);
  // Tanks whose confirmation got no answer: it may still arrive.
  const unanswered = useRef(new Set<string>());

  // A receipt counts as seen when the operator leaves it, not when it arrives: a sleeping tablet may drop the tab first.
  function leaveLoad(loadId: string) {
    acknowledge(loadId);
    screen.go({ kind: 'list' });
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
    const ticket = screen.start();
    try {
      await withTank((tank) => prepareTank(ticket, tank, ticked));
    } catch (error) {
      toast('error', mixerErrorMessage(error, 'Could not load the job plans. Try again.'));
      if (isJobNotMixable(error)) void refresh();
    } finally {
      setSaving(false);
    }
  }

  async function prepareTank(ticket: Ticket, tank: PendingTank, ticked: MixableJob[]) {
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
      showSaved(ticket, saved);
      return;
    }
    const picked = await readTicked(ticked, readJobs);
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
    if (!ticket.owns()) return;
    const tankId = pendingId ?? crypto.randomUUID();
    tank.keep(tankId, unsettledLoadId);
    screen.go({ kind: 'mix', loadId: tankId, jobs: picked, rows, recipe, note });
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

  function showSaved(ticket: Ticket, saved: SavedTank[]) {
    const [{ load }] = saved;
    if (view.kind !== 'mix') setSelected(new Set());
    // From a screen the mixer has left, the tank is told in the dialog, never put over the one they are on.
    if (saved.length === 1 && load && view.kind !== 'mix' && ticket.owns()) {
      toast('info', 'This tank was already recorded. Check the amounts before starting another.');
      ticket.show(load);
    } else {
      setSavedTanks(saved);
    }
    void refresh();
  }

  /** Shows this tank if it was already saved. */
  async function showIfSaved(ticket: Ticket, tank: PendingTank, id: string): Promise<boolean> {
    const saved = await findSaved(tank, id);
    if (saved) showSaved(ticket, [saved]);
    return !!saved;
  }

  async function confirm(request: ConfirmLoadRequest, rigOutOfUse: () => void) {
    setSaving(true);
    const ticket = screen.start();
    try {
      await withTank((tank) => submitTank(ticket, tank, request, rigOutOfUse));
    } catch (error) {
      toast('error', mixerErrorMessage(error, NOT_KNOWN));
    } finally {
      setSaving(false);
    }
  }

  async function submitTank(ticket: Ticket, tank: PendingTank, request: ConfirmLoadRequest, rigOutOfUse: () => void) {
    const id = request.loadId;
    const planChanged = await planChangedWhileOpen();
    const stale = tank.read() !== id;
    if (stale || planChanged) {
      if (await showIfSaved(ticket, tank, id)) return;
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
      if (!refusedByDatabase(error)) {
        unanswered.current.add(id);
        toast('error', NOT_KNOWN);
        return;
      }
      if (isRigOutOfUse(error)) {
        // Cleared here: the refresh brings the rig list up to date, and may fail.
        rigOutOfUse();
        void refresh();
      }
      // An earlier try, here or in another tab, may have been saved with its reply lost. The tank itself says so.
      const saved = await showIfSaved(ticket, tank, id).catch(() => null);
      if (saved) return;
      // An earlier try with no answer may still be on its way, so a tank not found yet does not settle it.
      toast('error', saved === false && !unanswered.current.has(id) ? mixerErrorMessage(error, NOT_KNOWN)
        : `${mixerErrorMessage(error, 'This try was refused.', false)} It is not known whether an earlier try was saved. Check the saved loads before trying again.`);
      return;
    }
    tank.clear(id);
    // The server answers a replay exactly like a first save, so never imply this tap took stock again.
    toast('success', `${tankCode(id)} is recorded. Stock was taken once for this tank.`);
    setSelected(new Set());
    ticket.show(load);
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

  return { screen, saving, setSaving, startMix, confirm, savedTanks, closeSavedTanks, leaveLoad };
}
