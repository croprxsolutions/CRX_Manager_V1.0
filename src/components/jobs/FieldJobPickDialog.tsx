// The office's price for a product, or rate for the application, on this job: a listed one with a click, or a typed one with a reason.
import { useState } from 'react';
import Button from '../ui/Button';
import Dropdown from '../ui/Dropdown';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import { hasWords, pickChanges, REASON_LENGTH, typedPrice, type BillingProblem, type PickDraft, type PickFacts, type PickOption } from './fieldJobBillingModel';

export interface PickAnswer { value: string; source: string | null; reason: string | null }

const AUTO = 'auto';
const FREE = 'free';
const TYPED = 'typed';
const blank = (options: PickOption[], canGoBack: boolean): PickDraft => ({ choice: options.length === 0 && !canGoBack ? TYPED : null, typed: '', reason: '' });

/** What the choice and what was typed come to. */
function readChoice(choice: string | null, options: PickOption[], typed: string, reason: string) {
  const listed = options.find((o) => o.key === choice);
  const price = choice === TYPED ? typedPrice(typed) : null;
  const typedCents = price && 'cents' in price ? price.cents : null;
  const cents = choice === FREE ? 0 : listed?.cents ?? typedCents;
  const needsReason = choice === TYPED || cents === 0;
  return {
    listed, cents, needsReason, typedProblem: price && 'problem' in price ? price.problem : null,
    reasonProblem: needsReason && !hasWords(reason) ? 'Enter a reason.' : null,
    // A price the reload took off the list is no longer a choice.
    chosen: choice === AUTO || choice === FREE || choice === TYPED || listed !== undefined,
  };
}

export default function FieldJobPickDialog({ title, unit, options, unusable, canGoBack, busy, seen, now, draft, refused, onLooked, onSave, onClose }: {
  title: string; unit: string | null; options: PickOption[]; unusable: string[];
  /** The job as this dialog was opened on it, and as it is now. An answer belongs to what was seen, so a change needs another look. */
  seen: PickFacts; now: PickFacts; onLooked: () => void;
  /** Opened again on a refusal, after a reload that took it off the screen: what was filled in, and what was said. */
  draft?: PickDraft; refused: string | null;
  /** An office pick is in use: offer to drop it. */
  canGoBack: boolean; busy: boolean;
  /** Resolves to what went wrong, or null once it is saved. */
  onSave: (answer: PickAnswer, draft: PickDraft) => Promise<BillingProblem | null>; onClose: () => void;
}) {
  const [first] = useState(() => draft ?? blank(options, canGoBack));
  const [choice, setChoice] = useState(first.choice);
  const [typed, setTyped] = useState(first.typed);
  const [reason, setReason] = useState(first.reason);
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(refused);

  const { listed, typedProblem, cents, needsReason, reasonProblem, chosen } = readChoice(choice, options, typed, reason);
  const changed = seen.state !== now.state;
  const looked = () => { setProblem(null); onLooked(); };

  const save = async () => {
    setTried(true);
    if (!chosen || typedProblem || reasonProblem) return;
    setProblem(null);
    const answer = choice === AUTO ? { value: AUTO, source: null } : { value: String(cents), source: listed?.source ?? null };
    const failed = await onSave({ ...answer, reason: reason.trim() || null }, { choice, typed, reason });
    if (failed) setProblem(failed.text);
  };
  const per = unit ? ` per ${unit}` : '';
  return (
    <Modal open onClose={onClose} closeDisabled={busy} title={title}
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          {changed ? <Button loading={busy} onClick={looked}>Continue</Button> : <Button loading={busy} onClick={() => { void save(); }}>Save</Button>}
        </div>
      )}>
      <div className="space-y-4">
        {problem && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{problem}</p>}
        {changed && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-nav-dark">{pickChanges(seen, now)} Check your answer, then press Continue. Nothing is saved yet.</p>}
        <p className="text-sm text-nav-dark">Amount on this job: {now.amount}</p>
        <Dropdown label="Bill at" value={chosen ? choice : null} disabled={busy} onChange={setChoice} placeholder="Choose"
          error={tried && !chosen ? 'Choose what to bill.' : undefined}
          options={[
            ...options.map((o) => ({ value: o.key, label: o.label })),
            { value: TYPED, label: options.length > 0 ? 'Type another' : 'Type it' },
            { value: FREE, label: 'No charge ($0.00)' },
            ...(canGoBack ? [{ value: AUTO, label: 'Drop the choice made here' }] : []),
          ]} />
        {unusable.map((text) => <p key={text} className="text-sm text-secondary">{text}: cannot be used, it does not come to whole cents{per}.</p>)}
        {choice === TYPED && (
          <Input id="billing-typed-price" label={`Price${per}`} inputMode="decimal" value={typed} disabled={busy} required
            error={tried ? typedProblem ?? undefined : undefined} onChange={(e) => setTyped(e.target.value)} />
        )}
        <Input id="billing-pick-reason" label={needsReason ? 'Reason' : 'Reason (optional)'} value={reason} disabled={busy} required={needsReason} maxLength={REASON_LENGTH}
          error={tried ? reasonProblem ?? undefined : undefined} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}
