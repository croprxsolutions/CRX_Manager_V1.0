import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, UserRound } from 'lucide-react';
import { useOtherRepJobs, type useOtherRepWarning } from '../../hooks/useOtherRepWarning';
import type { OtherRepJobs } from '../../lib/myRecords';
import ConfirmModal from '../ui/ConfirmModal';

const listNames = (names: string[]) => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

const jobText = ({ names }: OtherRepJobs) => `This is ${listNames(names)}'s job.`;
const tankText = ({ jobIds, names }: OtherRepJobs) => (jobIds.length === 1
  ? `This tank has a job that belongs to ${listNames(names)}.`
  : `This tank has jobs that belong to ${listNames(names)}.`);

/** The question can sit on top of an open form, whose own Tab handling would pull the focus back down. Keeps Tab here. */
function keepTab(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Tab') return;
  event.preventDefault();
  event.stopPropagation();
  const buttons = [...event.currentTarget.querySelectorAll('button')];
  const at = buttons.findIndex((button) => button === document.activeElement);
  // From the text itself (a tap on it puts the focus there): back goes to the last button, forward to the first.
  if (at < 0) buttons[event.shiftKey ? buttons.length - 1 : 0]?.focus();
  else buttons[(at + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus();
}

/** The strip that says whose job or tank this is, and the question `ask` raises. Nothing when it is the rep's own. */
export default function OtherRepNotice({ warning, tank = false, more = '', asked = '' }: {
  warning: ReturnType<typeof useOtherRepWarning>;
  tank?: boolean;
  /** Added to the strip only: what this rep can and cannot do here. */
  more?: string;
  /** Added to the question only: what going ahead also does to the job. */
  asked?: string;
}) {
  if (!warning.others) return null;
  const text = tank ? tankText(warning.others) : jobText(warning.others);
  return (
    <>
      <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
        <UserRound className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{`${text} ${more}`.trim()}</span>
      </div>
      {/* On the page body, so it is above a form that is already open. */}
      {warning.asking && createPortal(
        <div onKeyDown={keepTab}>
          <ConfirmModal
            open
            onClose={warning.goBack}
            onConfirm={warning.goAhead}
            title="Check whose job this is"
            message={`${text} ${asked ? `${asked} ` : ''}Go ahead anyway?`}
            confirmLabel="Go ahead"
            cancelLabel="Go back"
            variant="info"
            icon={AlertTriangle}
          />
        </div>,
        document.body,
      )}
    </>
  );
}

/** One line for a bulk action: how many of the jobs it covers belong to other reps. */
export function OtherRepJobsLine({ jobIds }: { jobIds: string[] }) {
  const others = useOtherRepJobs(jobIds);
  if (!others) return null;
  const [count, names] = [others.jobIds.length, others.names.join(', ')];
  const whose = others.names.length === 1 ? 'another rep' : 'other reps';
  return (
    <p role="status" className="mt-2 text-sm text-amber-700">
      {jobIds.length === 1
        ? `This job belongs to ${whose} (${names}).`
        : `${count} of these ${jobIds.length} jobs ${count === 1 ? 'belongs' : 'belong'} to ${whose} (${names}).`}
    </p>
  );
}
