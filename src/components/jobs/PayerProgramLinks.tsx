import { useId, useState, type FormEvent } from 'react';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { useLoad } from '../../hooks/useLoad';
import { assertRpcResult, hasRpcCode, RpcErrorCodes, supabase } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import Button from '../ui/Button';
import { LoadFailedState } from '../ui/EmptyState';
import { useToast } from '../ui/Toast';

type PayerProgramLink = {
  field_id: string;
  field_name: string;
  payer_id: string;
  payer_name: string;
  section_id: string | null;
  can_edit: boolean;
  options: { id: string; label: string }[];
};

async function readPayerPrograms(jobId: string) {
  const { data, error } = await supabase.rpc('get_job_payer_program_links', { p_job_id: jobId });
  if (hasRpcCode(error, RpcErrorCodes.PAYER_PROGRAM_ACCESS_DENIED)) return null;
  if (error) throw error;
  const rows = assertRpcResult<PayerProgramLink[]>(data, 'get_job_payer_program_links');
  if (!Array.isArray(rows)) throw new Error('Invalid payer program links response');
  return rows;
}

function PayerPlanPicker({ jobId, actorId, link, onReload, onAccessDenied, busy, saving, setSaving }: {
  jobId: string; actorId: string; link: PayerProgramLink; onReload: () => Promise<unknown>;
  onAccessDenied: () => void; busy: boolean; saving: boolean; setSaving: (saving: boolean) => void;
}) {
  const inputId = useId();
  const { toast } = useToast();
  const { getKeyFor, resetKeyFor } = useIdempotencyKey('set_job_payer_program_link', actorId);
  const savedSelection = link.section_id ?? '';
  const [selected, setSelected] = useState(savedSelection);
  const invalid = link.section_id !== null && !link.options.some((option) => option.id === link.section_id);
  const changed = selected !== savedSelection;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!link.can_edit || busy || !changed) return;
    setSaving(true);
    const intent = JSON.stringify([link.field_id, link.payer_id, link.section_id, selected]);
    try {
      const { data, error } = await supabase.rpc('set_job_payer_program_link', {
        p_job_id: jobId, p_field_id: link.field_id, p_payer_id: link.payer_id,
        p_section_id: selected || null, p_expected_section_id: link.section_id,
        p_idempotency_key: getKeyFor(intent),
      });
      if (error) throw error;
      const result = assertRpcResult<{ success: boolean }>(data, 'set_job_payer_program_link');
      if (!result.success) throw new Error('The payer program link was not saved.');
      resetKeyFor(intent);
      toast('success', selected ? 'Paying farm’s plan linked.' : 'Paying farm’s plan link removed.');
      await onReload();
    } catch (error: unknown) {
      const ownerOnly = hasRpcCode(error, RpcErrorCodes.PAYER_PROGRAM_NOT_OWNER);
      if (hasRpcCode(error, RpcErrorCodes.PAYER_PROGRAM_BUSY)) {
        toast('warning', 'This plan is being updated. Try again in a moment.');
      } else if (hasRpcCode(error, RpcErrorCodes.PAYER_PROGRAM_ACCESS_DENIED)) {
        resetKeyFor(intent);
        onAccessDenied();
      } else if (ownerOnly || hasRpcCode(error, RpcErrorCodes.PAYER_PROGRAM_LINK_CHANGED)
        || hasRpcCode(error, RpcErrorCodes.PAYER_PROGRAM_PLAN_UNAVAILABLE)
        || hasRpcCode(error, RpcErrorCodes.PAYER_PROGRAM_JOB_UNAVAILABLE)) {
        resetKeyFor(intent);
        setSelected(savedSelection);
        toast('warning', ownerOnly
          ? 'Only the rep responsible for this job or an admin can change this plan link.'
          : 'This plan or job changed. Check the refreshed choices and try again.');
        await onReload();
      } else {
        Sentry.captureException(toSentryError(error), { tags: { action: 'save_payer_program_link' } });
        toast('error', 'Could not confirm the plan link. Try again.');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} className="space-y-2 border-t border-gray-200 py-3">
      <label htmlFor={inputId} className="block text-sm font-medium text-nav-dark">
        {link.payer_name} · {link.field_name}
      </label>
      {invalid && <p className="text-sm text-secondary">
        {link.can_edit ? 'This link is inactive. Select an eligible plan or remove it.' : 'This saved link is inactive.'}
      </p>}
      {!link.can_edit && <p className="text-sm text-secondary">
        Only the rep responsible for this job or an admin can change this plan link.
      </p>}
      <div className="flex flex-wrap items-center gap-2">
        <select id={inputId} value={selected} onChange={(event) => setSelected(event.target.value)}
          disabled={!link.can_edit || busy} className="min-h-11 max-w-full rounded-lg border border-gray-300 bg-white px-3 text-base text-nav-dark focus-visible:ring-2 focus-visible:ring-crx-green">
          <option value="">No plan linked</option>
          {invalid && <option value={link.section_id ?? ''} disabled>Inactive saved link</option>}
          {link.options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
        {link.can_edit && <Button type="submit" variant="secondary" className="min-h-11" loading={saving} disabled={!changed || busy}>
          Save plan link
        </Button>}
      </div>
    </form>
  );
}

export default function PayerProgramLinks({ jobId, actorId }: { jobId: string; actorId: string }) {
  const [accessDenied, setAccessDenied] = useState(false);
  const [savingLink, setSavingLink] = useState<string | null>(null);
  const links = useLoad(accessDenied ? null : jobId, () => readPayerPrograms(jobId));
  const accessUnavailable = accessDenied || (links.status === 'loaded' && links.data === null);
  const visibleLinks = !accessUnavailable && links.status === 'loaded' && !links.stale ? links.data : null;
  const busy = savingLink !== null || (links.status === 'loaded' && links.refreshing);
  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-nav-dark">Paying farms’ program progress</h3>
        {visibleLinks && <Button variant="ghost" size="sm" className="min-h-11" disabled={busy}
          onClick={() => void links.reload()}>Refresh plans</Button>}
      </div>
      {accessUnavailable && <p role="status" className="text-sm text-secondary">
        You no longer have access to paying farm plans for this job.
      </p>}
      {links.status === 'loading' && <p role="status" className="text-sm text-secondary">Loading plans…</p>}
      {!accessUnavailable && (links.status === 'failed' || (links.status === 'loaded' && links.stale)) && (
        <LoadFailedState title="Paying farms’ plans could not be loaded" onRetry={() => void links.reload()} />
      )}
      {visibleLinks && (visibleLinks.length ? visibleLinks.map((link) => {
        const rowId = JSON.stringify([link.field_id, link.payer_id]);
        return <PayerPlanPicker key={JSON.stringify([jobId, rowId, link.section_id, link.options.map(({ id }) => id)])}
          jobId={jobId} actorId={actorId} link={link} onReload={links.reload}
          onAccessDenied={() => setAccessDenied(true)} busy={busy}
          saving={savingLink === rowId} setSaving={(saving) => setSavingLink(saving ? rowId : null)} />;
      }) : <p className="text-sm text-secondary">
        No eligible paying farm plans. If you changed a billing split, save the job and refresh plans.
      </p>)}
    </div>
  );
}
