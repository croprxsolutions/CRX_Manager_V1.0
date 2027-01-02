import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Button from '../ui/Button';
import { useToast } from '../ui/Toast';
import { sanitizeError } from '../../lib/errorSanitizer';

/** A job whose paper downloaded but whose Printed update failed. */
export interface UnstampedReport {
  jobId: string;
  jobNumber: string;
  /** What was printed, as the notice names it. */
  paper: string;
  /** The failed attempt's key, reused so a retry cannot stamp twice. */
  idempotencyKey: string;
}

interface Props {
  reports: UnstampedReport[];
  /** Marks the job Printed and removes its report from `reports`; rejects if the update fails. */
  markPrinted: (jobId: string, idempotencyKey: string) => Promise<void>;
  onDismiss: (jobId: string) => void;
}

/** Retries only the missing Printed update (#3483); the report is not generated again. */
export default function PrintedStampRetryNotice({ reports, markPrinted, onDismiss }: Props) {
  const { toast } = useToast();
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());

  const retry = async ({ jobId, jobNumber, idempotencyKey }: UnstampedReport) => {
    setPending((prev) => new Set(prev).add(jobId));
    try {
      await markPrinted(jobId, idempotencyKey);
      toast('success', `Job ${jobNumber} marked Printed`);
    } catch (err) {
      toast('error', `Job ${jobNumber} is still not marked Printed. ${sanitizeError(err)}`);
    } finally {
      setPending((prev) => new Set([...prev].filter((id) => id !== jobId)));
    }
  };

  if (reports.length === 0) return null;
  return (
    <section aria-label="Jobs not marked Printed" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      {reports.map((report) => (
        <div key={report.jobId} className="flex flex-wrap items-center gap-2">
          <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
          <p className="min-w-0 flex-1 basis-56">
            The {report.paper} for job {report.jobNumber} downloaded, but the job could not be marked Printed.
          </p>
          <Button
            variant="secondary"
            loading={pending.has(report.jobId)}
            onClick={() => retry(report)}
            aria-label={`Mark job ${report.jobNumber} as Printed`}
          >
            Mark as Printed
          </Button>
          <Button
            variant="ghost"
            disabled={pending.has(report.jobId)}
            onClick={() => onDismiss(report.jobId)}
            aria-label={`Dismiss the Printed notice for job ${report.jobNumber}`}
          >
            Dismiss
          </Button>
        </div>
      ))}
    </section>
  );
}
