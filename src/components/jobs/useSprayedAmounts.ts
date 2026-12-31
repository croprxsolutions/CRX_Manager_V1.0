import { useEffect, useState } from 'react';
import { Sentry } from '../../lib/sentry';
import type { JobStockPathRead } from '../../lib/jobSourcedFrom';
import { readSprayedFigures, SprayReportUnavailableError, type SprayedFigures } from '../../lib/sprayRecordFigures';

/**
 * What the job page may say about a finished job's amounts:
 *  - plan: the saved amounts, with nothing to add (not finished, sprayed as planned, or no filed acres)
 *  - reading / unknown: finished, and what was sprayed is not read yet, or could not be read
 *  - planned_only: a finished field-work job, whose filed passes list their own products, so the lines here cannot be scaled
 *  - sprayed: finished on different acres than planned
 */
export type SprayedAmounts =
  | { kind: 'plan' | 'reading' | 'unknown' | 'planned_only' }
  | { kind: 'sprayed'; figures: SprayedFigures };

interface Read { key: string; amounts: SprayedAmounts }

function amountsFrom(figures: SprayedFigures | null): SprayedAmounts {
  // The same test as sprayedQuantity: without both totals, or with equal ones, the plan is what was sprayed.
  if (!figures || figures.fieldAcres.size === 0 || !figures.plannedAcres || figures.plannedAcres < 0
    || Math.abs(figures.sprayedAcres - figures.plannedAcres) < 1e-9) return { kind: 'plan' }; // summed acres carry binary noise
  return { kind: 'sprayed', figures };
}

/** Reads what a finished job sprayed, for display only. `refreshKey` changes each time the job is read again, and an older answer is dropped then. */
export function useSprayedAmounts({ jobId, finished, office, stockPath, refreshKey }: {
  jobId: string | undefined; finished: boolean; office: boolean; stockPath: JobStockPathRead; refreshKey: number;
}): SprayedAmounts {
  const [read, setRead] = useState<Read | null>(null);
  const key = jobId && finished && stockPath.path !== 'batch' ? `${jobId}|${office}|${refreshKey}` : null;
  useEffect(() => {
    if (!key || !jobId) return undefined;
    let current = true;
    readSprayedFigures(jobId, { office, finished: true, includeBatch: false })
      .then((figures) => { if (current) setRead({ key, amounts: amountsFrom(figures) }); })
      .catch((error: unknown) => {
        if (!(error instanceof SprayReportUnavailableError)) Sentry.captureException(error, { tags: { source: 'fetch', action: 'load_job_sprayed_amounts' } });
        if (current) setRead({ key, amounts: { kind: 'unknown' } });
      });
    return () => { current = false; };
  }, [key, jobId, office]);
  if (finished && stockPath.path === 'batch') return { kind: 'planned_only' };
  if (!key) return { kind: 'plan' };
  if (read?.key !== key) return { kind: 'reading' };
  // Until the job is known not to be field work, "nothing to add" is not known either.
  if (read.amounts.kind === 'plan' && !stockPath.available) return { kind: stockPath.loading ? 'reading' : 'unknown' };
  return read.amounts;
}
