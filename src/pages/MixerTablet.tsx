import { useCallback, useEffect, useState } from 'react';
import PageHeader from '../components/ui/PageHeader';
import PinnedAction from '../components/ui/PinnedAction';
import { LoadFailedState } from '../components/ui/EmptyState';
import { SkeletonCard } from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import MixerJobList from '../components/field-app/MixerJobList';
import MixerLoadForm from '../components/field-app/MixerLoadForm';
import MixerLoadView from '../components/field-app/MixerLoadView';
import { proposeRows, type DraftInput } from '../components/field-app/mixerLoadDraft';
import MixerJobLoadsModal from '../components/field-app/MixerJobLoadsModal';
import { useUnsettledLoadId } from '../components/field-app/useUnsettledLoadId';
import {
  confirmLoad, correctLoad, loadFieldLoad, loadJobLoads, loadMixableJobs, loadMixerNames, loadProducts, loadRecipe,
  loadRigs, loadWarehouses, mixerErrorMessage, recordLeftover,
  type Choice, type ConfirmLoadRequest, type FieldLoad, type JobLoadSummary, type LeftoverDisposition, type LoadInputRequest, type MixableJob,
} from '../components/field-app/mixerTabletApi';

interface Choices { rigs: Choice[]; warehouses: Choice[]; products: Choice[]; mixerNames: string[] }
type View =
  | { kind: 'list' }
  | { kind: 'mix'; loadId: string; jobs: MixableJob[]; rows: DraftInput[]; acres: number; note: string | null }
  | { kind: 'load'; load: FieldLoad };

/**
 * Mixer tablet (field app slice 2): pick open jobs, confirm what went into the tank (stock leaves once, here),
 * correct a load with a reason, and record its leftover. The office uses the same screen to enter a load for a
 * job mixed without the tablet. Every rule is enforced by the field-load database functions; this screen only
 * shows their refusals in plain words. Hidden from the menus until field loading is switched on.
 */
export default function MixerTablet() {
  const { profile } = useAuth();
  const { toast } = useToast();
  const actor = profile?.id ?? 'signed-out';
  const confirmKeys = useIdempotencyKey('confirm_field_load', actor);
  const correctKeys = useIdempotencyKey('correct_field_load', actor);
  const leftoverKeys = useIdempotencyKey('record_field_load_leftover', actor);
  const [jobs, setJobs] = useState<MixableJob[]>([]);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [view, setView] = useState<View>({ kind: 'list' });
  const [saving, setSaving] = useState(false);
  const [jobLoads, setJobLoads] = useState<{ job: MixableJob; loads: JobLoadSummary[] } | null>(null);
  const [unsettledLoadId, setUnsettledLoadId] = useUnsettledLoadId(profile?.id);


  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const [mixable, rigs, warehouses, products, mixerNames] = await Promise.all([
        loadMixableJobs(), loadRigs(), loadWarehouses(), loadProducts(), loadMixerNames(),
      ]);
      setJobs(mixable);
      setChoices({ rigs, warehouses, products, mixerNames });
      setSelected((current) => new Set([...current].filter((id) => mixable.some((job) => job.job_id === id))));
    } catch (error) {
      setLoadFailed(true);
      toast('error', mixerErrorMessage(error, 'Could not load the jobs to mix. Try again.'));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { void refresh(); }, [refresh]);

  function toggle(jobId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(jobId)) next.delete(jobId); else next.add(jobId);
      return next;
    });
  }

  async function startMix() {
    if (!choices || saving) return;
    const picked = jobs.filter((job) => selected.has(job.job_id));
    if (picked.length === 0) return;
    setSaving(true);
    try {
      if (unsettledLoadId && await showIfSaved(unsettledLoadId)) return;
      const acres = Math.round(picked.reduce((sum, job) => sum + job.acres_left, 0) * 100) / 100;
      const recipe = await loadRecipe(picked.map((job) => job.job_id));
      const { rows, noPlan } = proposeRows(picked, recipe, choices.warehouses);
      // A first load needs the plan; the office or the job's own applicator enters it (Luna r3 MED).
      if (noPlan.length > 0) {
        toast('error', `No plan is visible to you for ${noPlan.join(', ')}. Its first load must be entered by the office or the job's own applicator.`);
        return;
      }
      const note = 'Amounts are sized to the acres left. Change them to what really goes in.';
      // After a lost reply the next tank reuses that load id: the database keeps one load per id, so stock can never be taken twice.
      setView({ kind: 'mix', loadId: unsettledLoadId ?? crypto.randomUUID(), jobs: picked, rows, acres, note });
    } catch (error) {
      toast('error', mixerErrorMessage(error, 'Could not load the job plans. Try again.'));
    } finally {
      setSaving(false);
    }
  }

  /** True when the earlier load was saved (and is now shown); false when it never saved. Throws when unknown. */
  async function showIfSaved(loadId: string): Promise<boolean> {
    try {
      const load = await loadFieldLoad(loadId);
      setUnsettledLoadId(null);
      confirmKeys.resetKeyFor(loadId);
      toast('info', 'Your earlier load was saved. Here it is; nothing was taken twice.');
      setView({ kind: 'load', load });
      void refresh();
      return true;
    } catch (error) {
      if (!((error as { message?: string } | null)?.message ?? '').startsWith('FIELD_LOAD_NOT_FOUND')) throw error;
      return false;
    }
  }

  async function openLoad(loadId: string) {
    setSaving(true);
    try {
      const load = await loadFieldLoad(loadId);
      setJobLoads(null);
      setView({ kind: 'load', load });
    } catch (error) {
      toast('error', mixerErrorMessage(error, 'Could not open that load.'));
    } finally {
      setSaving(false);
    }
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

  async function confirm(request: ConfirmLoadRequest) {
    setSaving(true);
    try {
      const load = await confirmLoad(request, confirmKeys.getKeyFor(request.loadId));
      confirmKeys.resetKeyFor(request.loadId);
      setUnsettledLoadId(null);
      toast('success', 'Load confirmed. CRX stock was taken from the confirmed amounts.');
      setSelected(new Set());
      setView({ kind: 'load', load });
      void refresh();
    } catch (error) {
      setUnsettledLoadId(request.loadId);
      toast('error', mixerErrorMessage(error, 'The load may not have been confirmed. Tap Confirm load again; it will not be saved twice.'));
    } finally {
      setSaving(false);
    }
  }

  async function afterLoadChange(loadId: string, fallback: FieldLoad | null, message: string) {
    toast('success', message);
    try {
      setView({ kind: 'load', load: await loadFieldLoad(loadId) });
    } catch {
      if (fallback) setView({ kind: 'load', load: fallback }); else setView({ kind: 'list' });
    }
    void refresh();
  }

  // Who may correct is the database's rule from the approved contract (CONTRACT-batch-stock.md, Who may act): admin,
  // sales reps with Jobs and applicators while no work entry links the load, then admin only. The screen adds no rule.
  async function correct(load: FieldLoad, reason: string, inputs: LoadInputRequest[]) {
    const scope = `${load.load_id}:${load.current_revision_id}`;
    setSaving(true);
    try {
      const result = await correctLoad(load.load_id, load.current_revision_id, reason, inputs, correctKeys.getKeyFor(scope));
      correctKeys.resetKeyFor(scope);
      await afterLoadChange(load.load_id, isLoad(result) ? result : null, 'Load corrected. Stock was adjusted to match.');
    } catch (error) {
      toast('error', mixerErrorMessage(error, 'The correction was not saved.'));
    } finally {
      setSaving(false);
    }
  }

  async function leftover(load: FieldLoad, disposition: LeftoverDisposition, gallons: number) {
    const scope = `${load.load_id}:${load.current_revision_id}`;
    setSaving(true);
    try {
      await recordLeftover(load.load_id, load.current_revision_id, gallons, disposition, leftoverKeys.getKeyFor(scope));
      leftoverKeys.resetKeyFor(scope);
      await afterLoadChange(load.load_id, null, 'Leftover saved.');
    } catch (error) {
      toast('error', mixerErrorMessage(error, 'The leftover was not saved.'));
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
          <MixerJobList jobs={jobs} selected={selected} onToggle={toggle} onOpenLoad={(id) => void openLoad(id)} onListLoads={(job) => void listLoads(job)} busy={saving} />
          {jobs.length > 0 && (
            <PinnedAction onClick={() => void startMix()} disabled={selected.size === 0} loading={saving}>{mixLabel(selected.size)}</PinnedAction>
          )}
        </>
      )}
      {choices && view.kind === 'mix' && (
        <MixerLoadForm
          key={view.loadId}
          loadId={view.loadId}
          jobs={view.jobs}
          initialRows={view.rows}
          proposalNote={view.note}
          acres={view.acres}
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
          onBack={() => setView({ kind: 'list' })}
          onCorrect={(reason, inputs) => void correct(view.load, reason, inputs)}
          onLeftover={(disposition, gallons) => void leftover(view.load, disposition, gallons)}
        />
      )}
      <MixerJobLoadsModal value={jobLoads} busy={saving} onClose={() => setJobLoads(null)} onOpen={(id) => void openLoad(id)} />
    </div>
  );
}

function mixLabel(count: number): string {
  if (count === 0) return 'Tick the jobs for this tank';
  return `Mix a load for ${count} job${count === 1 ? '' : 's'}`;
}

function isLoad(value: unknown): value is FieldLoad {
  return typeof value === 'object' && value != null && 'load_id' in value && 'revisions' in value;
}
