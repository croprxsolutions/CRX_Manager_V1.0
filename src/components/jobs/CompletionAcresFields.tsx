import { useId } from 'react';
import { todayInBusinessTz } from '../../lib/dateUtils';
import Button from '../ui/Button';
import DatePicker from '../ui/DatePicker';
import { EARLIEST_SPRAY_DATE, formatCompletionAcres } from './completionAcres';
import type { CompletionAcresState } from './useCompletionAcres';

/** "Date sprayed" and the "Acres sprayed" boxes on the office Complete Job form, one box per field (#3269). */
export default function CompletionAcresFields({ acres, locked }: { acres: CompletionAcresState; locked: boolean }) {
  const base = useId();
  const { review, failure, checked } = acres;
  if (failure) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-red-50 text-sm text-red-700">
        <span>{failure}</span>
        <Button size="sm" variant="secondary" onClick={() => void acres.load()}>Try again</Button>
      </div>
    );
  }
  if (!review) return <p role="status" className="text-sm text-secondary">Loading the acres for each field…</p>;
  const unassigned = review.unassigned > 0 && (
    <p className="p-2.5 rounded-lg bg-amber-50 text-xs text-nav-dark">
      {formatCompletionAcres(review.unassigned)} logged acres are not tied to a field on this job.{review.fields.length > 0 && ' Enter the acres for each field.'}
    </p>
  );
  const today = todayInBusinessTz();
  const latest = review.startedOn && review.startedOn > today ? review.startedOn : today;
  const date = (
    <DatePicker
      label="Date sprayed" value={acres.sprayedOn} minValue={EARLIEST_SPRAY_DATE} maxValue={latest} disabled={locked}
      onChange={acres.setSprayedOn} onIncompleteChange={acres.setDateIncomplete}
      error={acres.dateError || undefined} helper={acres.dateNote || 'The spray record is filed under this date.'}
    />
  );
  if (review.fields.length === 0) return <>{date}{unassigned}</>;
  return (
    <>
    {date}
    <section aria-labelledby={`${base}-title`} className="space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id={`${base}-title`} className="text-sm font-semibold text-nav-dark">Acres sprayed</h3>
          <p className="text-xs text-secondary">The spray record, stock and bill use these acres.</p>
        </div>
        {acres.canUseLogged && <Button size="sm" variant="secondary" onClick={acres.useLogged}>Use logged acres</Button>}
      </div>
      {acres.draft === 'replaced' && (
        <p className="p-2.5 rounded-lg bg-amber-50 text-xs text-nav-dark">
          This job or its logged acres changed since you last had this form open, so the acres you typed were replaced. Check the date, weather and notes too.
        </p>
      )}
      {unassigned}
      <ul className="divide-y divide-gray-100">
        {review.fields.map((f, i) => {
          const id = `${base}-${i}`;
          const error = acres.errors[f.fieldId];
          const note = acres.notes[f.fieldId];
          return (
            <li key={f.fieldId} className="py-2">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor={id} className="min-w-0 text-sm text-nav-dark">
                  <span className="block break-words font-medium">{f.name}</span>
                  <span className="block text-xs text-secondary">
                    Planned {formatCompletionAcres(f.planned)}
                    {review.hasPasses && ` · Logged ${f.logged === null ? 'none' : formatCompletionAcres(f.logged)}${f.passCount > 1 ? ` in ${f.passCount} passes` : ''}`}
                  </span>
                </label>
                {/* A text box: a number box hides half-typed text such as "12e" and would read it as blank. */}
                <input
                  id={id} type="text" inputMode="decimal" autoComplete="off"
                  value={acres.typed[f.fieldId] ?? ''}
                  onChange={(e) => acres.setAcres(f.fieldId, e.target.value)}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error || note ? `${id}-note` : undefined}
                  className={`w-28 shrink-0 px-3 py-2.5 text-sm text-right tabular-nums text-nav-dark bg-white border rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:opacity-50 disabled:bg-gray-50 ${error ? 'border-red-500' : 'border-gray-300'}`}
                />
              </div>
              {(error || note) && (
                <p id={`${id}-note`} role={error ? 'alert' : undefined} className={`mt-1 text-xs ${error ? 'text-red-600' : 'text-amber-800'}`}>{error || note}</p>
              )}
            </li>
          );
        })}
      </ul>
      {checked && Object.keys(checked.errors).every((k) => k === '') && (
        <p className="text-sm text-nav-dark">Total {formatCompletionAcres(checked.total)} of {formatCompletionAcres(review.plannedTotal)} planned acres</p>
      )}
      {acres.errors[''] && <p role="alert" className="text-xs text-red-600">{acres.errors['']}</p>}
    </section>
    </>
  );
}
