import { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { loadCostDate } from '../../lib/costDates';
import { costAgeDays, costAgeTone, costAsOfDate, type CostAgeTone } from '../../lib/costFreshness';
import { parseLocalDate } from '../../lib/dateUtils';

const TONE_CLASS: Record<CostAgeTone, { dot: string; text: string; label: string }> = {
  green: { dot: 'bg-green-500', text: 'text-green-800', label: 'current' },
  yellow: { dot: 'bg-yellow-400', text: 'text-yellow-800', label: 'getting old' },
  orange: { dot: 'bg-orange-500', text: 'text-orange-800', label: 'old' },
  red: { dot: 'bg-red-600', text: 'text-red-700', label: 'may be out of date' },
};

/** The dot itself, for a known cost date (a timestamptz, a YYYY-MM-DD, or null for none recorded). */
export function CostAgeBadge({ costUpdatedDate, utcShortDateFormatter }: {
  costUpdatedDate: string | null;
  utcShortDateFormatter?: Intl.DateTimeFormat;
}) {
  const asOf = costAsOfDate(costUpdatedDate);
  const age = costAgeDays(asOf);
  const tone = TONE_CLASS[costAgeTone(age)];
  const date = asOf ? parseLocalDate(asOf) : null;
  const short = date
    ? utcShortDateFormatter
      // Keep the parsed local calendar date if the device timezone changes during the batched read.
      ? utcShortDateFormatter.format(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12))
      : date.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric', year: '2-digit' })
    : 'No cost date';
  const full = date
    ? `Cost last changed ${date.toLocaleDateString()} (${age} day${age === 1 ? '' : 's'} ago): ${tone.label}`
    : 'No cost change date is recorded: check the price';
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap text-xs ${tone.text}`} title={full}>
      <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full ${tone.dot}`} />
      <span aria-hidden="true">{short}{date && (age ?? 0) > 40 ? ' (old)' : ''}</span>
      <span className="sr-only">{full}</span>
    </span>
  );
}

const CAN_SEE = new Set(['admin', 'sales_rep', 'office']);

/** The cost-age dot for a product, read on demand. Shows nothing for other roles or when the date cannot be read. */
export function CostAgeDot({ productId, utcShortDateFormatter }: {
  productId: string;
  utcShortDateFormatter?: Intl.DateTimeFormat;
}) {
  const { profile } = useAuth();
  const userId = profile?.is_active ? profile.id : null;
  const allowed = !!userId && CAN_SEE.has(profile?.role ?? '');
  const [state, setState] = useState<{ user: string; id: string; value: string | null | undefined } | null>(null);
  useEffect(() => {
    if (!allowed || !userId || !productId) return;
    let live = true;
    void loadCostDate(userId, productId).then((value) => { if (live) setState({ user: userId, id: productId, value }); });
    return () => { live = false; };
  }, [allowed, userId, productId]);
  if (!allowed || !state || state.user !== userId || state.id !== productId || state.value === undefined) return null;
  return <CostAgeBadge costUpdatedDate={state.value} utcShortDateFormatter={utcShortDateFormatter} />;
}
