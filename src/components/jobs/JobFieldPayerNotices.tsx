import Button from '../ui/Button';
import { differsFromFieldSetup, paidByOne, payersNotReadMessage, sharesToSend, splitProblem, type FieldPayers, type ShareRow } from '../../lib/jobFieldPayers';

/** At the top of the job while a field's payer could not be read. */
export function PayersNotReadBar({ fieldNames, canChange, retryOffered, onRetry }: {
  fieldNames: string[]; canChange: boolean; retryOffered: boolean; onRetry: () => void;
}) {
  if (fieldNames.length === 0) return null;
  return (
    <div role="alert" className="flex items-center justify-between gap-3 px-4 py-2.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
      <span>{payersNotReadMessage(fieldNames, canChange)}</span>
      {retryOffered && <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

/** How the job bills: from its saved split, or from the split of the day sprayed. Null until that is known: then nothing is promised. */
type BilledFrom = 'job' | 'spray day' | null;

interface JobState { canChange: boolean; planned: boolean; completed: boolean; endedUnsprayed: boolean; billedFrom: BilledFrom; /** CompletedJobPayerPick says that nobody is saved, and takes the answer. */ asksWhoPays: boolean }

function payerNote(fieldName: string, shares: ShareRow[], { canChange, planned, completed, endedUnsprayed, billedFrom, asksWhoPays }: JobState): string | null {
  // An empty row next to it is not saved, so it is no second payer.
  if (planned && shares.some((share) => share.picked) && paidByOne(sharesToSend(shares)).length > 0) {
    return `When the job starts, ${fieldName} bills Field Setup's split, or its owner if there is none. To have another farm pay for all of it, set that up in Field Setup.`;
  }
  const filledIn = shares.find((share) => share.owner_filled_in);
  if (filledIn) {
    const owner = filledIn.payerLabel ?? "the field's owner";
    // A batch job's bill never comes from the copy a save stores, unless the office picks it.
    if (billedFrom === null) return `No billing split is set for ${fieldName}.`;
    if (billedFrom === 'job' && filledIn.kept_owner) {
      return `No billing split is saved for ${fieldName}. Saving this job will bill ${owner} 100%. If another farm owned it when the job started, pick that farm.`;
    }
    return billedFrom === 'spray day'
      ? `No billing split is set for ${fieldName}. A batch job bills Field Setup's split on the day it is sprayed, or ${owner} 100% if there is none.`
      : `No billing split is set. ${planned ? `If nothing changes before the job starts, it bills ${owner}` : `Saving this job will bill ${owner}`} 100% for ${fieldName}.`;
  }
  if (shares.length === 0 && !canChange && !asksWhoPays) {
    const billed = billedFrom === 'spray day' ? " The bill goes by Field Setup's split on the day it was sprayed, or the farm that owned the field when the job started if there is none."
      : ' Check Field Setup before invoicing.';
    return `No billing split is saved for ${fieldName}.${completed && !endedUnsprayed ? billed : ''}`;
  }
  return null;
}

const PROBLEM_WORDS = { twice: 'a customer is listed twice', 'no percent': 'a customer needs a percent', 'no customer': 'needs a customer', 'not 100': 'must equal 100%' } as const;

/** Top of a field's Customer Shares box: the total, and whether the payer shown is only filled in, not read, or missing. */
export function FieldSharesHeader({ fieldName, shares, read, crew, canChange, planned, completed, endedUnsprayed, billedFrom, asksWhoPays }: JobState & { fieldName: string; shares: ShareRow[]; read: 'loading' | 'failed' | undefined; crew: boolean }) {
  const problem = splitProblem(shares);
  const total = shares.reduce((sum, share) => sum + (parseFloat(share.split_pct) || 0), 0);
  const note = crew || read ? null : payerNote(fieldName, shares, { canChange, planned, completed, endedUnsprayed, billedFrom, asksWhoPays });
  return (
    <>
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-xs font-semibold text-nav-dark">Customer Shares</span>
        {read && (
          <span className="text-xs font-medium text-secondary">
            {read === 'loading' ? 'Loading billing information…' : 'Not loaded from Field Setup'}
          </span>
        )}
        {!crew && !read && (
          <span className={`text-xs font-medium ${problem ? 'text-red-600' : 'text-secondary'}`}>
            Total: {total.toFixed(1)}%{problem && ` — ${PROBLEM_WORDS[problem]}`}
          </span>
        )}
      </div>
      {note && <p className="mb-1.5 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded px-2 py-1">{note}</p>}
    </>
  );
}

/** Says when Field Setup's split is no longer the one on the job. The job keeps its own until the button is pressed (Field Setup is
 *  read again then) and the job is saved. */
export function FieldSetupDiffers({ setup, shares, completed, pickOffered, disabled, read, onUse }: {
  setup: FieldPayers | undefined; shares: ShareRow[]; completed: boolean; /** One farm can still be picked on this completed job. */ pickOffered: boolean; disabled: boolean; read: 'loading' | 'failed' | undefined; onUse: () => void;
}) {
  const differs = setup && differsFromFieldSetup(shares, setup.setupSplit);
  // With no difference to show, a press still being read, or one that failed, keeps its words and its button.
  if (!differs && !read) return null;
  const split = differs && setup.setupSplit.map((share) => `${share.name ?? 'Customer'} ${share.split_pct}%`).join(', ');
  return (
    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded px-2 py-1">
      <span>{split && `Field Setup now says ${split}.`}{completed && (pickOffered ? ' This job keeps the farm picked below.' : " This job is completed, so its split can't be changed here.")}
        {read === 'failed' && <span role="alert" className="block font-semibold">We couldn&apos;t load the field&apos;s split. Nothing was changed. Try again.</span>}
      </span>
      {!completed && <Button size="sm" variant="secondary" disabled={disabled} loading={read === 'loading'} onClick={onUse}>Use the field&apos;s split</Button>}
    </div>
  );
}
