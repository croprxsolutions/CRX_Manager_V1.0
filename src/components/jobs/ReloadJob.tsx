// For a job page whose saved job is no longer the one it loaded: only a reload brings the two together again.
import Button from '../ui/Button';

function ReloadJobButton() {
  return <Button size="sm" variant="secondary" className="min-h-11 shrink-0" onClick={() => window.location.reload()}>Reload</Button>;
}

/** At the top of the job page. Until the reload the page saves, sends and cancels nothing. */
export function JobChangedBar() {
  return (
    <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-nav-dark">
      <span>This job changed while you had it open. Copy anything you typed, then reload.</span>
      <ReloadJobButton />
    </div>
  );
}

/** Billing works from the saved job, and a closed job's form has no Save. */
export function UnsavedJobEdits() {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-nav-dark">
      <span>You typed changes on this job that are not saved. Copy anything you typed, then reload.</span>
      <ReloadJobButton />
    </div>
  );
}
