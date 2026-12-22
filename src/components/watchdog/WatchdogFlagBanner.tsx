/**
 * WatchdogFlagBanner — inline advisory flags for a specific job or invoice.
 *
 * Renders a compact list of active (non-dismissed) watchdog flags for the
 * given entity. Each flag shows a plain-English message and a one-tap dismiss
 * button with "looks fine / needs fix" options.
 *
 * Advisory only — never blocks workflow.
 */
import { useEffect, useState, useCallback, useRef } from 'react';
import { AlertTriangle, CheckCircle, X } from 'lucide-react';
import { supabaseUntyped, assertRpcResult } from '../../lib/db';
import { logActivity } from '../../lib/activityLogger';
import { getIdempotencyBindingRejection, getIdempotencyMismatchResult, isDefinitiveRpcRejection } from '../../lib/idempotency';
import { useAuth } from '../../contexts/AuthContext';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { Sentry } from '../../lib/sentry';
import { useToast } from '../ui/Toast';
import type {
  WatchdogFlag,
  WatchdogFlagType,
  WatchdogResolution,
  DismissWatchdogFlagResult,
  RefreshWatchdogFlagsResult,
} from '../../types';

const FLAG_LABELS: Record<WatchdogFlagType, string> = {
  acre_divergence:   'Acre Divergence',
  rate_over_label:   'Over-Label Rate',
  double_bill:       'Possible Double-Bill',
  rei_not_cleared:   'REI Not Cleared',
};

const RESOLUTION_LABELS: Record<WatchdogResolution, string> = {
  looks_fine: 'Looks fine',
  needs_fix:  'Needs fix',
};

interface Props {
  jobId?: string;
  invoiceId?: string;
  /** If true, also shows already-dismissed flags (greyed out). Default: false */
  showDismissed?: boolean;
  /**
   * When true and a jobId is present, runs the DB-side detection sweep scoped to
   * this job BEFORE reading flags, so opening the record always shows CURRENT flags
   * without anyone clicking "Run sweep". Advisory and non-blocking — a sweep failure
   * is swallowed to Sentry and the read still runs. Default: false.
   */
  autoRefresh?: boolean;
}

export default function WatchdogFlagBanner({
  jobId,
  invoiceId,
  showDismissed = false,
  autoRefresh = false,
}: Props) {
  const { profile } = useAuth();
  const [flags, setFlags] = useState<WatchdogFlag[]>([]);
  const [loading, setLoading] = useState(false);
  // Monotonic token: each load bumps it; a stale in-flight load whose token no longer
  // matches must NOT write flags (prevents an older record's response landing last and
  // showing/dismissing the wrong record's flags when navigating quickly).
  const loadSeq = useRef(0);
  // Second, INDEPENDENT operand: loadSeq only answers "has a NEWER load started?", which is
  // silent about whether this load still has a component to write to. Unmount with nothing
  // newer behind it (navigate away from /jobs/:id while the RPC is in flight) leaves
  // seq === loadSeq.current true, so the finally-block below wrote state into a torn-down
  // tree. Under Vitest that write lands after the jsdom environment is gone and surfaces as
  // an unhandled `ReferenceError: window is not defined` — the suite's tests all pass and
  // the run still exits non-zero. Kept alongside loadSeq rather than replacing it: they
  // answer different questions (superseded vs. gone) and neither implies the other.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // Flags this screen knows are dismissed. A read that started before the save may still list one.
  const dismissedIds = useRef(new Set<string>());

  // The watchdog RPCs are admin/sales_rep-only. /jobs/:id is also reachable by
  // applicators — without this gate every applicator opening a job would trip
  // WATCHDOG_ACCESS_DENIED (Sentry noise) and render nothing anyway. So the banner
  // is inert for other roles: it makes no RPC calls and renders null.
  const canViewWatchdog = profile?.role === 'admin' || profile?.role === 'sales_rep';

  const fetchFlags = useCallback(async (seq: number) => {
    if (!canViewWatchdog) return;
    if (!jobId && !invoiceId) return;
    try {
      // get_watchdog_flags ANDs its scope filters, so passing BOTH job and invoice
      // would only return flags matching both — and would hide an invoice-only flag
      // (job_id NULL) or a job-only flag (invoice_id NULL). When both scopes are
      // present we query each separately and merge by id, so the banner surfaces
      // job flags (acre/rate/REI) AND the invoice's own flags (double-bill).
      const scopes: Array<{ p_job_id: string | null; p_invoice_id: string | null }> = [];
      if (jobId)     scopes.push({ p_job_id: jobId,  p_invoice_id: null });
      if (invoiceId) scopes.push({ p_job_id: null,   p_invoice_id: invoiceId });

      const results = await Promise.all(
        scopes.map(async (scope) => {
          const { data, error } = await supabaseUntyped.rpc('get_watchdog_flags', {
            ...scope,
            p_flag_type:         null,
            p_include_dismissed: showDismissed,
          });
          if (error) throw error;
          return assertRpcResult<WatchdogFlag[]>(data, 'get_watchdog_flags');
        }),
      );

      const byId = new Map<string, WatchdogFlag>();
      for (const list of results) {
        for (const f of list) {
          // The job-scoped read returns EVERY flag on the job, including double-bill
          // flags that belong to a SIBLING invoice on the same job. When an invoiceId
          // is in scope, drop any invoice-bound flag whose invoice_id isn't this one,
          // so the banner never shows (or lets you dismiss) a sibling's warning.
          if (invoiceId && f.invoice_id && f.invoice_id !== invoiceId) continue;
          byId.set(f.id, f);
        }
      }
      // Ignore a stale response: a newer load (different record / re-run) has started,
      // or the component is gone and there is nothing left to write to.
      if (!mounted.current || seq !== loadSeq.current) return;
      setFlags([...byId.values()].filter(f => !dismissedIds.current.has(f.id)));
    } catch (err) {
      Sentry.captureException(err, { tags: { component: 'WatchdogFlagBanner' } });
    } finally {
      if (mounted.current && seq === loadSeq.current) setLoading(false);
    }
  }, [canViewWatchdog, jobId, invoiceId, showDismissed]);

  // GAP 2 — always-on check: when enabled, refresh this job's flags on load before
  // reading them, so the advisory surfaces current issues without the manual button.
  // Scoped to jobId only (the cheap, safe path); invoice-only views still read live.
  const refreshAndFetch = useCallback(async () => {
    if (!canViewWatchdog) return;
    // Bump the load token so any earlier in-flight load becomes stale and won't write.
    const seq = ++loadSeq.current;
    // Clear the prior record's flags and show loading BEFORE the sweep, so navigating
    // from one job/invoice to another never leaves the previous record's banner on
    // screen (where it could be read or dismissed against the wrong record).
    setLoading(true);
    setFlags([]);
    if (autoRefresh && jobId) {
      try {
        const { data, error } = await supabaseUntyped.rpc('refresh_watchdog_flags', {
          p_job_id:                    jobId,
          p_acre_divergence_threshold: 10,
          p_rate_fallback_multiple:    3,
        });
        if (error) throw error;
        assertRpcResult<RefreshWatchdogFlagsResult>(data, 'refresh_watchdog_flags');
      } catch (err) {
        // Non-blocking: advisory only. Fall through to the read so stale flags still show.
        Sentry.captureException(err, {
          tags: { component: 'WatchdogFlagBanner', action: 'auto_refresh' },
        });
      }
    }
    // A newer load superseded us during the sweep, or the component went away while it ran.
    if (!mounted.current || seq !== loadSeq.current) return;
    await fetchFlags(seq);
  }, [canViewWatchdog, autoRefresh, jobId, fetchFlags]);

  // The read for the record now on screen. A late reply can still hold the previous record's read.
  const currentRead = useRef(fetchFlags);
  useEffect(() => {
    currentRead.current = fetchFlags;
    void refreshAndFetch();
  }, [fetchFlags, refreshAndFetch]);

  // The save is proven, so drop the flag here. A re-read could fail and leave it dismissable twice, or
  // finish after a switch to another record and show this record's flags there.
  const handleDismissed = useCallback((flagId: string) => {
    dismissedIds.current.add(flagId);
    if (mounted.current) setFlags(prev => prev.filter(f => f.id !== flagId));
  }, []);

  // Re-read (no re-sweep needed) under a fresh token. False when staff have moved to another record, whose
  // own load must not be replaced by this one.
  const refetch = useCallback(() => {
    if (currentRead.current !== fetchFlags) return false;
    void fetchFlags(++loadSeq.current);
    return true;
  }, [fetchFlags]);

  if (!canViewWatchdog) return null;
  if (loading) return null;
  const activeFlags = flags.filter(f => !f.is_dismissed);
  if (activeFlags.length === 0) return null;

  return (
    <div className="space-y-2 mb-4">
      {activeFlags.map(flag => (
        <FlagItem
          key={flag.id}
          flag={flag}
          profileId={profile?.id ?? null}
          onDismissed={handleDismissed}
          onReplaced={refetch}
        />
      ))}
    </div>
  );
}

// ── FlagItem — own component so each can have its own idempotency hook ────────

interface FlagItemProps {
  flag:       WatchdogFlag;
  profileId:  string | null;
  onDismissed: (flagId: string) => void;
  /** The flag no longer exists: a recheck replaces undismissed flags with new ones. False if this record is no longer shown. */
  onReplaced: () => boolean;
}

function FlagItem({ flag, profileId, onDismissed, onReplaced }: FlagItemProps) {
  const { toast } = useToast();
  const [pending, setPending]     = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [dismissError, setDismissError] = useState<string | null>(null);
  // An earlier try may have been saved without a reply. A later refusal says nothing about that one.
  const mayBeSaved = useRef(false);
  const closedWhileSaving = useRef(false);
  const dismissIdem = useIdempotencyKey('dismiss_watchdog_flag', profileId ?? 'anon');
  // Same defect as the banner above, one component down: a dismiss awaits an RPC and then
  // logActivity, and navigating away mid-dismiss unmounts this row while both are in flight.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const handleDismiss = useCallback(async (resolution: WatchdogResolution) => {
    if (!profileId || dismissing) return;
    // Runs even if this row is gone: the dismissal is saved, whoever is still looking.
    // `saved` is null when the server proved a dismissal was saved but not which choice it was.
    const finish = async (saved: WatchdogResolution | null) => {
      await logActivity({
        event:       'watchdog_flag_dismissed',
        description: saved
          ? `Watchdog flag dismissed as "${saved}": ${flag.message}`
          : `Watchdog flag dismissed (choice not confirmed): ${flag.message}`,
        performedBy: profileId,
        entityType:  'watchdog_flag',
        entityId:    flag.id,
      });
      dismissIdem.resetKey();
      if (closedWhileSaving.current && mounted.current) {
        toast('info', 'The flag you closed was dismissed. Closing the choices did not undo it.');
      }
      onDismissed(flag.id);
    };
    closedWhileSaving.current = false;
    setDismissing(true);
    setDismissError(null);
    try {
      const { data, error } = await supabaseUntyped.rpc('dismiss_watchdog_flag', {
        p_flag_id:           flag.id,
        p_resolution:        resolution,
        p_note:              null,
        p_performed_by:      profileId,
        // Both choices share the key, so a changed choice after a lost reply cannot save twice.
        p_idempotency_key:   dismissIdem.getKey(),
      });
      if (error) throw error;
      assertRpcResult<DismissWatchdogFlagResult>(data, 'dismiss_watchdog_flag');
      await finish(resolution);
    } catch (err) {
      Sentry.captureException(err, {
        tags: { component: 'WatchdogFlagBanner', action: 'dismiss' },
      });
      if (getIdempotencyBindingRejection(err) === 'intent') {
        // An earlier try was saved but its reply was lost, then the other choice was pressed.
        const first = getIdempotencyMismatchResult(err, 'dismiss_watchdog_flag')?.resolution;
        const saved = first === 'looks_fine' || first === 'needs_fix' ? first : null;
        if (mounted.current) {
          toast('warning', saved
            ? `Your first choice, "${RESOLUTION_LABELS[saved]}", was already saved for this flag.`
            : 'An earlier choice was already saved for this flag. Check it on Watchdog Flags with Show dismissed on.');
        }
        await finish(saved);
        return;
      }
      if (!mounted.current) return;
      if (String((err as { message?: unknown } | null)?.message ?? '').startsWith('WATCHDOG_FLAG_NOT_FOUND')) {
        if (onReplaced()) {
          toast('warning', 'This flag was rechecked since you opened it, so it was not dismissed. Review the current flags.');
        }
        return;
      }
      if (!isDefinitiveRpcRejection(err)) mayBeSaved.current = true;
      setDismissError(!mayBeSaved.current
        ? 'The flag was not dismissed. Try again.'
        : 'Could not confirm the flag was dismissed. Try again.');
    } finally {
      if (mounted.current) setDismissing(false);
    }
  }, [flag, profileId, dismissing, dismissIdem, onDismissed, onReplaced, toast]);

  return (
    <div className="flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3">
      <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-amber-700 uppercase tracking-wide">
            {FLAG_LABELS[flag.flag_type] ?? flag.flag_type}
          </span>
        </div>
        <p className="text-sm text-amber-900 mt-0.5">{flag.message}</p>
        {dismissing && !pending && <p role="status" className="text-sm text-amber-800 mt-1">Your choice is still being saved…</p>}
        {dismissError && <p role="alert" className="text-sm text-red-700 mt-1">{dismissError}</p>}
      </div>

      {/* Dismiss controls */}
      {pending ? (
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs text-amber-700">Mark as:</span>
          {/* aria-disabled, not disabled: a failed try must leave keyboard focus on the button to press again. */}
          <button
            onClick={() => void handleDismiss('looks_fine')}
            aria-disabled={dismissing}
            className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded bg-green-100 text-green-800 hover:bg-green-200 aria-disabled:opacity-50 transition-colors"
          >
            <CheckCircle className="w-3 h-3" />
            Looks fine
          </button>
          <button
            onClick={() => void handleDismiss('needs_fix')}
            aria-disabled={dismissing}
            className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded bg-red-100 text-red-800 hover:bg-red-200 aria-disabled:opacity-50 transition-colors"
          >
            <AlertTriangle className="w-3 h-3" />
            Needs fix
          </button>
          <button
            onClick={() => { closedWhileSaving.current = dismissing; setPending(false); }}
            className="text-amber-500 hover:text-amber-700 transition-colors"
            aria-label="Cancel"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      ) : (
        <button
          onClick={() => setPending(true)}
          className="shrink-0 text-xs text-amber-600 hover:text-amber-800 underline transition-colors"
        >
          Dismiss
        </button>
      )}
    </div>
  );
}
