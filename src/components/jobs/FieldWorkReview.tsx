// Office review and close of a batch field job (field application milestone 1). Every rule lives in the 2.2 database
// functions (20270417120000_field_work_entries, 20270418020000, 20270418030000): this panel only shows what
// get_field_job_work returns and sends the office's decisions. Contract: docs/plans/2026-12-09-field-office-close-screen-CONTRACT.md.
// shortcut: these RPCs are not in the generated Database types yet; switch to typed rpc calls once
// src/types/supabase.ts is regenerated from staging.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ClipboardCheck } from 'lucide-react';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import ConfirmModal from '../ui/ConfirmModal';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import ReasonModal from '../ui/ReasonModal';
import Select from '../ui/Select';
import { useToast } from '../ui/Toast';
import { assertRpcResult, supabaseUntyped } from '../../lib/db';
import { fieldWorkErrorMessage, suggestedClosureAcres, type FieldJobWork, type FieldWorkField, type FieldWorkPass } from './fieldWorkReviewModel';
import { BUSINESS_TIMEZONE, parseLocalDate } from '../../lib/dateUtils';
import { generateIdempotencyKey } from '../../lib/idempotency';

interface Person { id: string; full_name?: string | null }
interface Rig { id: string; vehicle_name?: string | null }

interface FieldWorkReviewProps {
  jobId: string;
  actorId: string;
  applicators: Person[];
  vehicles: Rig[];
  /** The database lets an admin, the job's creator, or whoever entered a pass remove it; anyone else is refused. */
  isAdmin: boolean;
  /** The job form has unsaved edits: close works from saved data, so it waits until they are saved or discarded. */
  hasUnsavedEdits: boolean;
  /** Called after the job is closed or ended unsprayed, so the page reloads its status. */
  onJobClosed: () => void;
}

const acres = (value: number | null | undefined) =>
  `${Number(value ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} ac`;
const day = (value: string | null) => (value
  ? parseLocalDate(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  : 'No date');
const clock = (value: string | null) => (value
  ? new Date(value).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: BUSINESS_TIMEZONE })
  : null);

type Pending =
  | { kind: 'remove'; pass: FieldWorkPass }
  | { kind: 'link'; pass: FieldWorkPass }
  | { kind: 'closure'; field: FieldWorkField }
  | { kind: 'close' }
  | { kind: 'unsprayed' };

type Ok = { success?: boolean };
/** Sends one write: `call` runs the RPC with the retry key and returns its checked result. */
type Send = (rpc: string, call: (key: string) => Promise<Ok>, scope: unknown[], done: string) => Promise<boolean>;
/** Each call site checks its own reply (assertRpcResult) so the repo's RPC scan can match call and check. */
const replyOf = ({ error }: { error: { message: string } | null }) => { if (error) throw error; };

/** Reads the job's work (and creator) and sends writes; every write reloads, so the panel shows the database's state. */
function useFieldWork(jobId: string, actorId: string) {
  const { toast } = useToast();
  const [work, setWork] = useState<FieldJobWork | null>(null);
  const [createdBy, setCreatedBy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // One retry key per operation and payload, kept until a confirmed success: a double click or a lost reply replays the
  // same request, and a changed payload (or a pass's new entry_version after a reload) is a new request.
  const keys = useRef(new Map<string, string>());

  // Only the newest read may set the panel, so a slow earlier reply cannot undo a later one.
  const latestLoad = useRef(0);
  const load = useCallback(async (): Promise<FieldJobWork | null> => {
    const mine = ++latestLoad.current;
    try {
      const creatorRead = supabaseUntyped.from('jobs').select('created_by').eq('id', jobId).maybeSingle();
      const { data, error } = await supabaseUntyped.rpc('get_field_job_work', { p_job_id: jobId });
      const creator = await creatorRead;
      if (mine !== latestLoad.current) return null;
      // Only batch jobs have field passes; the reader refuses every other job, which simply has no panel.
      if (error && /^FIELD_WORK_BATCH_ONLY(?::|$)/.test(String(error.message))) {
        setWork(null);
        setLoadError(null);
        return null;
      }
      if (error) throw error;
      const fresh = assertRpcResult<FieldJobWork>(data, 'get_field_job_work');
      // A failed creator read only hides Remove on other people's passes; the database decides on submit either way.
      setCreatedBy(creator.error ? null : (creator.data as { created_by: string | null } | null)?.created_by ?? null);
      setWork(fresh);
      setLoadError(null);
      return fresh;
    } catch (thrown) {
      // A failed read replaces the whole panel with the error, so no stale button stays clickable.
      if (mine === latestLoad.current) setLoadError(fieldWorkErrorMessage(thrown));
      return null;
    }
  }, [jobId]);

  useEffect(() => { void load(); }, [load]);

  const send: Send = async (rpc, call, scope, done) => {
    const id = JSON.stringify(scope);
    let key = keys.current.get(id);
    if (!key) {
      key = generateIdempotencyKey(String(scope[0]), actorId);
      keys.current.set(id, key);
    }
    setBusy(true);
    let succeeded = false;
    try {
      if ((await call(key)).success !== true) throw new Error(`The change was not recorded (${rpc}). Reload the job and try again.`);
      keys.current.delete(id);
      succeeded = true;
      toast('success', done);
    } catch (error) {
      toast('error', fieldWorkErrorMessage(error));
    } finally {
      await load();
      setBusy(false);
    }
    return succeeded;
  };

  // Refresh holds the buttons until the new read lands, so nothing is sent with a version the screen is replacing.
  const refresh = async () => {
    setBusy(true);
    try { await load(); } finally { setBusy(false); }
  };

  return { work, createdBy, loadError, busy, setBusy, load, refresh, send };
}

function FieldAcresTable({ fields, open, busy, onCloseAcres }: {
  fields: FieldWorkField[]; open: boolean; busy: boolean; onCloseAcres: (field: FieldWorkField) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <caption className="sr-only">Acres by field</caption>
        <thead>
          <tr className="text-left text-secondary border-b border-gray-200">
            <th scope="col" className="py-2 pr-3 font-medium">Field</th>
            <th scope="col" className="py-2 pr-3 font-medium text-right">Planned</th>
            <th scope="col" className="py-2 pr-3 font-medium text-right">Sprayed</th>
            <th scope="col" className="py-2 pr-3 font-medium text-right">Closed</th>
            <th scope="col" className="py-2 pr-3 font-medium text-right">Left</th>
            <th scope="col" className="py-2 pr-3 font-medium text-right">Crew says left</th>
            {open && <th scope="col" className="py-2 font-medium"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <tr key={field.field_id} className="border-b border-gray-100">
              <th scope="row" className="py-2 pr-3 font-medium text-nav-dark text-left">{field.field_name}</th>
              <td className="py-2 pr-3 text-right tabular-nums">{acres(field.planned_acres)}</td>
              <td className="py-2 pr-3 text-right tabular-nums">{acres(field.sprayed_acres)}</td>
              <td className="py-2 pr-3 text-right tabular-nums">{acres(field.closed_acres)}</td>
              <td className="py-2 pr-3 text-right tabular-nums">{acres(field.acres_left)}</td>
              <td className="py-2 pr-3 text-right tabular-nums">{field.reported_acres_left > 0 ? acres(field.reported_acres_left) : '-'}</td>
              {open && (
                <td className="py-2 text-right">
                  {(field.acres_left > 0 || field.reported_acres_left > 0 || field.closed_acres > 0) && (
                    <Button size="sm" variant="secondary" disabled={busy} aria-label={`Close remaining acres on ${field.field_name}`} onClick={() => onCloseAcres(field)}>
                      {field.closed_acres > 0 ? 'Change closed acres' : 'Close acres'}
                    </Button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const passWhere = (pass: FieldWorkPass) => pass.field.field_name ?? `Note only: ${pass.field.extra_field_note ?? 'no field named'}`;

function PassActions({ pass, label, busy, canRemove, onReview, onRemove, onLink }: {
  pass: FieldWorkPass; label: string; busy: boolean; canRemove: boolean;
  onReview: (decision: 'kept' | 'clear', done: string) => void; onRemove: () => void; onLink: () => void;
}) {
  const removed = pass.review_decision === 'removed';
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {pass.duplicate && (
        <Button size="sm" variant="secondary" disabled={busy} aria-label={`Keep pass ${label}`} onClick={() => onReview('kept', 'Pass kept.')}>Keep</Button>
      )}
      {!removed && canRemove && (
        <Button size="sm" variant="ghost" disabled={busy} aria-label={`Remove pass ${label}`} onClick={onRemove}>Remove</Button>
      )}
      {pass.review_decision !== null && (
        <Button size="sm" variant="ghost" disabled={busy} aria-label={`${removed ? 'Restore' : 'Undo keep on'} pass ${label}`}
          onClick={() => onReview('clear', removed ? 'Pass restored.' : 'Decision cleared.')}>
          {removed ? 'Restore' : 'Undo keep'}
        </Button>
      )}
      {!removed && !pass.field.field_id && (
        <Button size="sm" variant="secondary" disabled={busy} aria-label={`Link pass ${label} to a field`} onClick={onLink}>Link to field</Button>
      )}
    </div>
  );
}

function PassCard({ pass, who, rig, actions }: { pass: FieldWorkPass; who: string; rig: string | null; actions: ReactNode }) {
  const removed = pass.review_decision === 'removed';
  const times = [clock(pass.start_at), clock(pass.end_at)].filter(Boolean).join('–');
  const tanks = pass.segments.length === 1 ? '1 tank' : `${pass.segments.length} tanks`;
  return (
    <li className={`rounded-lg border p-3 text-sm ${pass.duplicate ? 'border-amber-200 bg-amber-50' : 'border-gray-200'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`font-medium text-nav-dark ${removed ? 'line-through' : ''}`}>
          {passWhere(pass)} · {day(pass.spray_date)}{times ? ` · ${times}` : ''} · {acres(pass.applied_acres)}
        </span>
        <span className="flex flex-wrap gap-1">
          {pass.field.extra_field && <Badge variant="sky">Extra field</Badge>}
          {pass.duplicate && <Badge variant="warning">Possible duplicate</Badge>}
          {pass.review_decision === 'kept' && <Badge variant="success">Kept</Badge>}
          {removed && <Badge variant="error">Removed</Badge>}
        </span>
      </div>
      <p className="mt-1 text-secondary">
        {who}{rig ? ` · ${rig}` : ''} · {pass.entry_source === 'office' ? 'typed by the office' : 'logged on the phone'} · {tanks}
        {pass.segments.some((s) => s.changed) ? ' (a tank was corrected since)' : ''}
      </p>
      {(pass.field.acres_left ?? 0) > 0 && (
        <p className="mt-1 text-nav-dark">Crew left {acres(pass.field.acres_left)}{pass.field.resume_note ? `: ${pass.field.resume_note}` : ''}</p>
      )}
      {pass.notes && <p className="mt-1 text-nav-dark">Note: {pass.notes}</p>}
      {removed && pass.review_reason && <p className="mt-1 text-red-700">Removed: {pass.review_reason}</p>}
      {actions}
    </li>
  );
}

function ClosureDialog({ jobId, field, busy, send, onClose }: {
  jobId: string; field: FieldWorkField | null; busy: boolean; send: Send; onClose: () => void;
}) {
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (field) { setValue(String(suggestedClosureAcres(field))); setReason(''); }
  }, [field]);
  const amount = Number(value);
  const valid = value.trim() !== '' && Number.isFinite(amount) && amount >= 0 && reason.trim() !== '';
  const save = () => {
    if (!field) return;
    const why = reason.trim();
    void send('close_field_remaining_acres', async (key) => { const r = await supabaseUntyped.rpc('close_field_remaining_acres',
      { p_job_id: jobId, p_field_id: field.field_id, p_acres: amount, p_reason: why, p_idempotency_key: key }); replyOf(r); return assertRpcResult<Ok>(r.data, 'close_field_remaining_acres'); },
      ['close_field_remaining_acres', jobId, field.field_id, amount, why], 'Acres closed.').then((ok) => { if (ok) onClose(); });
  };
  return (
    <Modal open={field !== null} onClose={() => { if (!busy) onClose(); }} closeDisabled={busy}
      title={field ? `Close acres on ${field.field_name}` : 'Close acres'}
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !valid} loading={busy} onClick={save}>Save</Button>
        </div>
      )}>
      <div className="space-y-3">
        <p className="text-sm text-secondary">
          Total acres on this field the crew will not spray on this job{field ? ` (now ${acres(field.closed_acres)} closed)` : ''}.
          {' '}What you enter replaces that total; 0 reopens them.
        </p>
        <Input label="Acres to close" type="number" inputMode="decimal" min={0} step="any" value={value} disabled={busy} onChange={(e) => setValue(e.target.value)} />
        <Input label="Reason" disabled={busy} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Required" />
      </div>
    </Modal>
  );
}

function LinkDialog({ jobId, pass, plannedFields, busy, send, onClose }: {
  jobId: string; pass: FieldWorkPass | null; plannedFields: FieldWorkField[]; busy: boolean; send: Send; onClose: () => void;
}) {
  const { toast } = useToast();
  const [fieldId, setFieldId] = useState('');
  const [extras, setExtras] = useState<{ value: string; label: string }[]>([]);
  useEffect(() => {
    if (!pass) return;
    let cancelled = false;
    setFieldId('');
    setExtras([]);
    void (async () => {
      try {
        const { data, error } = await supabaseUntyped.rpc('get_field_extra_field_choices', { p_job_id: jobId });
        if (error) throw error;
        const rows = assertRpcResult<{ field_id: string; field_name: string; acres: number }[] | null>(data, 'get_field_extra_field_choices') ?? [];
        if (!cancelled) setExtras(rows.map((f) => ({ value: f.field_id, label: `${f.field_name} (extra, ${acres(f.acres)})` })));
      } catch (error) {
        if (!cancelled) toast('error', `Extra fields could not load: ${fieldWorkErrorMessage(error)}. Planned fields are still listed.`);
      }
    })();
    return () => { cancelled = true; };
  }, [jobId, pass, toast]);
  const choices = [
    ...plannedFields.filter((f) => f.planned_acres > 0).map((f) => ({ value: f.field_id, label: `${f.field_name} (planned, ${acres(f.planned_acres)})` })),
    ...extras,
  ];
  const link = () => {
    if (!pass) return;
    void send('link_field_work_pass_field', async (key) => { const r = await supabaseUntyped.rpc('link_field_work_pass_field',
      { p_record_id: pass.record_id, p_field_id: fieldId, p_expected_version: pass.entry_version, p_idempotency_key: key }); replyOf(r); return assertRpcResult<Ok>(r.data, 'link_field_work_pass_field'); },
      ['link_field_work_pass_field', pass.record_id, pass.entry_version, fieldId], 'Pass linked.').then((ok) => { if (ok) onClose(); });
  };
  return (
    <Modal open={pass !== null} onClose={() => { if (!busy) onClose(); }} closeDisabled={busy} title="Link this pass to a field"
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !fieldId} loading={busy} onClick={link}>Link</Button>
        </div>
      )}>
      <div className="space-y-3">
        {pass && (
          <p className="text-sm text-secondary">
            Pass on {day(pass.spray_date)}, {acres(pass.applied_acres)}. Crew note: {pass.field.extra_field_note ?? 'none'}.
            {' '}Once linked, the pass cannot be moved to another field here.
          </p>
        )}
        <Select label="Field" disabled={busy} value={fieldId} onChange={(e) => setFieldId(e.target.value)} options={choices} placeholder="Choose a field" />
      </div>
    </Modal>
  );
}

function CloseActions({ work, busy, hasUnsavedEdits, onUnsprayed, onClose }: {
  work: FieldJobWork; busy: boolean; hasUnsavedEdits: boolean; onUnsprayed: () => void; onClose: () => void;
}) {
  return (
    <div className="space-y-3">
      {work.close_blockers.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
          <p className="font-medium text-nav-dark">Before this job can close:</p>
          <ul className="mt-1 list-disc pl-5 text-nav-dark">
            {work.close_blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {work.applied_acres <= 0 && (
          <Button variant="secondary" disabled={busy || hasUnsavedEdits} onClick={onUnsprayed}>End unsprayed</Button>
        )}
        <Button disabled={busy || hasUnsavedEdits || work.close_blockers.length > 0} onClick={onClose}>Close job</Button>
      </div>
      {hasUnsavedEdits && <p className="text-sm text-nav-dark">Save or discard your job edits before closing: close works from the saved job.</p>}
    </div>
  );
}

const closeMessage = (work: FieldJobWork) => {
  const filed = work.passes.filter((p) => p.review_decision !== 'removed' && Number(p.applied_acres) > 0).length;
  return `This writes the legal spray record for each active pass (${filed} passes, ${acres(work.applied_acres)} sprayed) and marks the job completed. `
    + `Passes cannot be changed after this. ${work.ready_for_review ? 'The crew marked this job done.' : 'The crew has not marked this job done.'} `
    + 'Stock was already taken when the tanks were mixed; closing takes none.';
};

// Only completed means closed here; an ended-unsprayed job is completed with no sprayed acres.
function closedLabel(work: FieldJobWork): string {
  if (work.status === 'completed') return work.applied_acres > 0 ? 'Closed' : 'Closed · nothing sprayed';
  if (work.status === 'cancelled') return 'Cancelled';
  if (work.status === 'invoiced') return 'Invoiced';
  return work.status;
}

export default function FieldWorkReview({ jobId, actorId, applicators, vehicles, isAdmin, hasUnsavedEdits, onJobClosed }: FieldWorkReviewProps) {
  const { work, createdBy, loadError, busy, setBusy, load, refresh, send } = useFieldWork(jobId, actorId);
  const [pending, setPending] = useState<Pending | null>(null);
  const done = () => setPending(null);
  // A job edit withdraws an open Close or End unsprayed for good; it must not come back once the edit is saved.
  useEffect(() => {
    if (hasUnsavedEdits) setPending((p) => (p?.kind === 'close' || p?.kind === 'unsprayed' ? null : p));
  }, [hasUnsavedEdits]);

  /** Close re-reads first, so the confirmation describes the work as it is now, not as the page first loaded it. */
  const openClose = async () => {
    setBusy(true);
    const fresh = await load();
    setBusy(false);
    if (fresh && fresh.close_blockers.length === 0 && (fresh.status === 'scheduled' || fresh.status === 'in_progress')) setPending({ kind: 'close' });
  };
  const review = (pass: FieldWorkPass, decision: 'kept' | 'removed' | 'clear', reason: string | null, message: string) =>
    send('review_field_work_pass', async (key) => { const r = await supabaseUntyped.rpc('review_field_work_pass',
      { p_record_id: pass.record_id, p_decision: decision, p_reason: reason, p_expected_version: pass.entry_version, p_idempotency_key: key }); replyOf(r); return assertRpcResult<Ok>(r.data, 'review_field_work_pass'); },
      ['review_field_work_pass', pass.record_id, pass.entry_version, decision, reason], message).then(done);
  const finish = (rpc: string, call: (key: string) => Promise<Ok>, scope: unknown[], message: string) =>
    send(rpc, call, scope, message).then((ok) => { done(); if (ok) onJobClosed(); });

  if (loadError) {
    return (
      <div role="alert" className="text-sm text-red-700 py-2">
        Field work could not load: {loadError}{' '}
        <button type="button" className="underline" onClick={() => { void load(); }}>Try again</button>
      </div>
    );
  }
  if (!work) return null;

  const open = work.status === 'scheduled' || work.status === 'in_progress';
  const canRemoveAny = isAdmin || (createdBy !== null && createdBy === actorId);
  const personName = (id: string | null) => applicators.find((a) => a.id === id)?.full_name ?? 'Applicator not on the active list';
  const rigName = (id: string | null) => vehicles.find((v) => v.id === id)?.vehicle_name ?? null;

  return (
    <section aria-labelledby="field-work-review-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="field-work-review-heading" className="font-heading text-lg font-semibold text-nav-dark flex items-center gap-2">
          <ClipboardCheck className="w-5 h-5 text-crx-green" aria-hidden="true" />
          Field work review
        </h3>
        <span className="flex items-center gap-2">
          {!open
            ? <Badge variant={work.status === 'cancelled' ? 'default' : 'success'}>{closedLabel(work)}</Badge>
            : work.ready_for_review ? <Badge variant="info">Ready for review</Badge> : <Badge variant="default">Crew still working</Badge>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void refresh(); }}>Refresh</Button>
        </span>
      </div>
      <p className="text-sm text-secondary">
        Planned {acres(work.planned_acres)} · sprayed {acres(work.applied_acres)} (removed passes not counted).
      </p>

      <FieldAcresTable fields={work.fields} open={open} busy={busy} onCloseAcres={(field) => setPending({ kind: 'closure', field })} />

      <div className="space-y-2">
        <h4 className="font-medium text-nav-dark">Passes ({work.passes.length})</h4>
        {work.passes.length === 0 && <p className="text-sm text-secondary">No passes logged yet.</p>}
        <ul className="space-y-2">
          {work.passes.map((pass) => (
            <PassCard key={pass.record_id} pass={pass} who={personName(pass.applicator_id)} rig={rigName(pass.vehicle_id)}
              actions={open && (
                <PassActions pass={pass} label={`${passWhere(pass)}, ${day(pass.spray_date)}${pass.start_at ? ` ${clock(pass.start_at)}` : ''}`} busy={busy}
                  canRemove={canRemoveAny || pass.created_by === actorId}
                  onReview={(decision, message) => { void review(pass, decision, null, message); }}
                  onRemove={() => setPending({ kind: 'remove', pass })}
                  onLink={() => setPending({ kind: 'link', pass })} />
              )} />
          ))}
        </ul>
      </div>

      {open && (
        <CloseActions work={work} busy={busy} hasUnsavedEdits={hasUnsavedEdits}
          onUnsprayed={() => setPending({ kind: 'unsprayed' })} onClose={() => { void openClose(); }} />
      )}

      <ReasonModal
        open={pending?.kind === 'remove'}
        onClose={() => { if (!busy) done(); }}
        onConfirm={(reason) => { if (pending?.kind === 'remove') void review(pending.pass, 'removed', reason, 'Pass removed.'); }}
        title="Remove this pass?"
        message="Its acres stop counting toward the job. Nothing is deleted: Restore brings it back."
        confirmLabel="Remove pass"
        loading={busy}
      />
      {/* Unsaved job edits close these confirmations: both act on the saved job. */}
      <ReasonModal
        open={pending?.kind === 'unsprayed' && !hasUnsavedEdits}
        onClose={() => { if (!busy) done(); }}
        onConfirm={(reason) => { void finish('end_field_job_unsprayed', async (key) => { const r = await supabaseUntyped.rpc('end_field_job_unsprayed',
          { p_job_id: jobId, p_reason: reason, p_idempotency_key: key }); replyOf(r); return assertRpcResult<Ok>(r.data, 'end_field_job_unsprayed'); }, ['end_field_job_unsprayed', jobId, reason], 'Job ended unsprayed.'); }}
        title="End this job unsprayed?"
        message="The job is marked completed with no spray record. Loads, stock and leftovers stay as recorded. This cannot be undone here."
        confirmLabel="End unsprayed"
        variant="warning"
        loading={busy}
      />
      <ConfirmModal
        open={pending?.kind === 'close' && !hasUnsavedEdits}
        onClose={() => { if (!busy) done(); }}
        onConfirm={() => { void finish('close_field_job', async (key) => { const r = await supabaseUntyped.rpc('close_field_job', { p_job_id: jobId, p_idempotency_key: key }); replyOf(r); return assertRpcResult<Ok>(r.data, 'close_field_job'); }, ['close_field_job', jobId], 'Job closed. Spray records written.'); }}
        title="Close this job?"
        message={closeMessage(work)}
        confirmLabel="Close job"
        variant="warning"
        loading={busy}
      />
      <ClosureDialog jobId={jobId} field={pending?.kind === 'closure' ? pending.field : null} busy={busy} send={send} onClose={done} />
      <LinkDialog jobId={jobId} pass={pending?.kind === 'link' ? pending.pass : null} plannedFields={work.fields} busy={busy} send={send} onClose={done} />
    </section>
  );
}
