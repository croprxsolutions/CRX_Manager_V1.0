// Office list of tank mismatch flags on a field job (#3206), open or closed. Reads and accepts only through
// 20270419170000_field_tank_flag_not_refuse: the database works out every number and who may accept.
// shortcut: these RPCs are not in the generated Database types yet; switch to typed rpc calls once
// src/types/supabase.ts is regenerated from staging.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check } from 'lucide-react';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import ConfirmModal from '../ui/ConfirmModal';
import { useToast } from '../ui/Toast';
import { assertRpcResult, sanitizeError, supabaseUntyped } from '../../lib/db';
import { BUSINESS_TIMEZONE } from '../../lib/dateUtils';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import type { JobVehicle } from '../../types';

export interface TankFlag {
  load_id: string;
  held_gallons: number;
  carried_in_gallons: number;
  leftover_gallons: number | null;
  used_gallons: number;
  sprayed_gallons: number;
  percent_over: number | null;
  unrated: boolean;
  state_hash: string;
  confirmed_at: string | null;
  vehicle_id: string | null;
  accepted: boolean;
  accepted_at: string | null;
}

/** The database's refusal text after its code ("FIELD_TANK_STATE_CHANGED: This tank changed ..."), else the shared wording. */
function tankFlagErrorMessage(error: unknown): string {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
  const match = /^FIELD_(?:TANK|WORK)_[A-Z_]+:\s*(.+)$/s.exec(message);
  return match ? match[1].trim() : sanitizeError(error);
}

const gallons = (value: number | null) => (value === null ? 'not recorded' : `${Number(value).toLocaleString('en-US', { maximumFractionDigits: 20 })} gal`);
const when = (timestamp: string) => new Date(timestamp).toLocaleString('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: BUSINESS_TIMEZONE,
});

function flagReason(flag: TankFlag): string {
  if (flag.unrated) return 'A pass on this tank has no carrier rate, so its spray cannot be checked.';
  if (flag.used_gallons < 0) return 'The leftover recorded is more than the tank held.';
  if (flag.percent_over === null) return 'Gallons were sprayed but none left the tank.';
  return `Sprayed ${flag.percent_over}% more than left the tank (over the 10% allowance).`;
}

interface TankMismatchFlagsProps {
  jobId: string;
  actorId: string;
  isAdmin: boolean;
  vehicles: JobVehicle[];
  /** Changes after the office changes or adds a pass, so the list is read again. */
  workVersion?: number;
}

export default function TankMismatchFlags({ jobId, actorId, isAdmin, vehicles, workVersion = 0 }: TankMismatchFlagsProps) {
  const { toast } = useToast();
  const [flags, setFlags] = useState<TankFlag[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<TankFlag | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [loading, setLoading] = useState(false);
  // One retry key per (tank, state the admin saw): the hook keeps each scope's key until resetKey, so reopening the
  // same flag after an unclear failure replays it, and a changed tank (new state_hash) gets a fresh key.
  const acceptKey = useIdempotencyKey('accept_field_tank_mismatch', actorId, confirming ? `${confirming.load_id}:${confirming.state_hash}` : '');

  // Only the newest read may set the list, so a slow earlier reply cannot undo a later one.
  const latestLoad = useRef(0);
  const load = useCallback(async (onFailure: (message: string) => void = setLoadError) => {
    const mine = ++latestLoad.current;
    setLoading(true);
    try {
      const { data, error } = await supabaseUntyped.rpc('get_field_job_tank_flags', { p_job_id: jobId });
      if (mine !== latestLoad.current) return;
      // Only batch jobs have field passes and tanks; the reader refuses every other job, which simply has no flags.
      const notBatch = error && /^FIELD_WORK_BATCH_ONLY(?::|$)/.test(String(error.message));
      if (error && !notBatch) throw error;
      setFlags(notBatch ? [] : assertRpcResult<TankFlag[] | null>(data, 'get_field_job_tank_flags') ?? []);
      setLoadError(null);
    } catch (thrown) {
      if (mine === latestLoad.current) onFailure(tankFlagErrorMessage(thrown));
    } finally {
      if (mine === latestLoad.current) setLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    void load();
  }, [load, workVersion]);

  const accept = async () => {
    if (!confirming) return;
    setAccepting(true);
    try {
      const { data, error } = await supabaseUntyped.rpc('accept_field_tank_mismatch', {
        p_job_id: jobId,
        p_load_id: confirming.load_id,
        p_state_hash: confirming.state_hash,
        p_idempotency_key: acceptKey.getKey(),
      });
      if (error) throw error;
      if (assertRpcResult<{ success?: boolean }>(data, 'accept_field_tank_mismatch').success === true) {
        acceptKey.resetKey();
        toast('success', 'Tank mismatch accepted.');
      } else {
        toast('error', 'The acceptance was not recorded. Reload the job and try again.');
      }
    } catch (error) {
      toast('error', tankFlagErrorMessage(error));
    } finally {
      setConfirming(null);
      // Reload either way: a changed tank shows its new numbers and needs a fresh look before accepting.
      // Buttons stay disabled until the fresh list is in, so a stale row cannot be accepted twice.
      await load((message) => toast('error', `Tank flags could not reload: ${message}`));
      setAccepting(false);
    }
  };

  const tankLabel = (flag: TankFlag) => `${vehicles.find((v) => v.id === flag.vehicle_id)?.vehicle_name ?? 'Tank'}${flag.confirmed_at ? ` · mixed ${when(flag.confirmed_at)}` : ''}`;

  if (loadError) {
    return (
      <p role="alert" className="text-sm text-red-700 py-2">
        Tank flags could not load: {loadError}{' '}
        <button type="button" className="underline" disabled={loading} onClick={() => { void load(); }}>Try again</button>
      </p>
    );
  }
  if (flags.length === 0) return null;

  return (
    <div className="space-y-3">
      <h3 className="font-heading text-lg font-semibold text-nav-dark flex items-center gap-2">
        <AlertTriangle className="w-5 h-5 text-amber-600" aria-hidden="true" />
        Tank mismatch flags
      </h3>
      <p className="text-sm text-secondary">
        The crew's numbers for these tanks do not add up. Fix the numbers or have an admin accept the mismatch; an open job cannot close until then.
      </p>
      <ul className="space-y-2">
        {flags.map((flag) => (
          <li key={flag.load_id} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-nav-dark">
                {tankLabel(flag)}
              </span>
              {flag.accepted
                ? <Badge variant="success">Accepted{flag.accepted_at ? ` ${when(flag.accepted_at)}` : ''}</Badge>
                : <Badge variant="warning">Needs review</Badge>}
            </div>
            <p className="mt-1 text-nav-dark">{flagReason(flag)}</p>
            <p className="mt-1 text-secondary">
              Held {gallons(flag.held_gallons)} (carried in {gallons(flag.carried_in_gallons)}), leftover {gallons(flag.leftover_gallons)},
              {' '}used {gallons(flag.used_gallons)}, sprayed {gallons(flag.sprayed_gallons)}.
            </p>
            {isAdmin && !flag.accepted && (
              <Button size="sm" variant="secondary" className="mt-2" disabled={accepting || loading} aria-label={`Accept mismatch for ${tankLabel(flag)}`} onClick={() => setConfirming(flag)}>
                <Check className="w-4 h-4 mr-1" aria-hidden="true" />
                Accept mismatch
              </Button>
            )}
          </li>
        ))}
      </ul>
      <ConfirmModal
        open={confirming !== null}
        onClose={() => { if (!accepting) setConfirming(null); }}
        onConfirm={() => { void accept(); }}
        title="Accept this tank mismatch?"
        message={confirming
          ? `${tankLabel(confirming)}: used ${gallons(confirming.used_gallons)}, sprayed ${gallons(confirming.sprayed_gallons)}. This records that you reviewed these numbers and accept them as they are. It cannot be undone, but any later change to the tank brings the flag back.`
          : ''}
        confirmLabel="Accept mismatch"
        variant="warning"
        loading={accepting}
      />
    </div>
  );
}
