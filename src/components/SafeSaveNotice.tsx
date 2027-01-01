import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { EarlierSave, SafeSavePhase } from '../hooks/useSafeSave';

const BOX = 'rounded-lg border p-3 text-sm';

/** Says what useSafeSave knows about this save, or about one sent before this form was opened. */
export default function SafeSaveNotice({ phase, earlier, thing, whereToCheck, earlierSaved }: {
  phase: SafeSavePhase;
  earlier: EarlierSave | null;
  /** "recipe", "delivery". */
  thing: string;
  whereToCheck: string;
  /** What to say, and offer, once the server confirms the earlier save. */
  earlierSaved: (recordId: string) => ReactNode;
}) {
  let status: ReactNode = null;
  let statusClass = 'sr-only';
  if (phase === 'checking') {
    status = `No reply yet. Checking whether your ${thing} saved…`;
    statusClass = `${BOX} border-gray-200 bg-gray-50 text-nav-dark`;
  } else if (phase === 'idle' && earlier?.state === 'saved') {
    status = (
      <>
        <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-green-600" />
        <div>{earlierSaved(earlier.recordId)}</div>
      </>
    );
    statusClass = `${BOX} flex items-start gap-2 border-green-200 bg-green-50 text-green-800`;
  }
  return (
    <div>
      {/* Always on the page: a screen reader announces a change inside it, not a box that arrives with its text. */}
      <div role="status" className={statusClass}>{status}</div>
      {(phase === 'unknown' || (phase === 'idle' && earlier?.state === 'unsure')) && (
        <div role="alert" className={`${BOX} flex items-start gap-2 border-amber-200 bg-amber-50 text-amber-800`}>
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          {phase === 'unknown' ? (
            <div>
              <p className="font-semibold">We can't tell yet whether this {thing} saved.</p>
              <p>Everything you typed is still here. When your connection is back, press Try again: it sends this same {thing} and won't save it twice.</p>
            </div>
          ) : (
            <p>An earlier {thing} save here may have gone through, but we couldn't confirm it. Check {whereToCheck} before you save again.</p>
          )}
        </div>
      )}
    </div>
  );
}
