import { useState } from 'react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import { Sentry } from '../../lib/sentry';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import { refusalCode } from '../../lib/productChemistry';
import { addEpaRegistration, type NewRegistrationRup } from '../../lib/epaProposals';

const FIELD = 'w-full rounded-lg border border-gray-200 px-3 py-2 text-base md:text-sm focus:border-crx-green focus:outline-none focus:ring-2 focus:ring-crx-green/20';

const ANSWERS: { value: NewRegistrationRup; label: string }[] = [
  { value: 'unknown', label: 'Not sure yet' },
  { value: 'yes', label: 'Yes, restricted use' },
  { value: 'no', label: 'No, not restricted use' },
];

/** Plain words for what the database can refuse; anything else gets a generic line (the code is never shown). */
function addRegistrationMessage(error: unknown): string {
  switch (refusalCode(error)) {
    case 'ADMIN_REQUIRED': return 'Only an admin can add an EPA registration.';
    case 'EPA_REGISTRATION_STALE': return 'This EPA registration was already added. Close this and reload the product.';
    case 'EPA_REGISTRATION_NOT_SEEDED': return 'EPA registrations have not been set up yet. Ask an admin to set them up first.';
    case 'EPA_REGISTRATION_NUMBER_INVALID': return 'That is not a valid EPA registration number. Check the number on the product.';
    case 'EPA_REGISTRATION_REASON_REQUIRED': return 'Say why you are adding this registration.';
    case 'EPA_REGISTRATION_REASON_TOO_LONG': return 'Keep the reason to 1,000 characters.';
    case 'EPA_REGISTRATION_FACTS_INVALID': return 'The label link or answer was not accepted. Check the link and try again.';
    default: return 'The registration could not be saved. Try again.';
  }
}

/**
 * Adds one EPA registration that has no record yet (issue 3436). Admin only: the lookup panel is admin only and the database
 * refuses anyone else. It sets only the restricted-use answer and an optional label link; EPA lookup fills the rest.
 */
export default function EpaAddRegistrationModal({ epaNumber, profileId, onClose, onAdded }: {
  epaNumber: string; profileId: string; onClose: () => void;
  /** The registration was saved; `postedSales` is how many posted invoice lines under it still need restricted-use records. */
  onAdded: (postedSales: number) => void;
}) {
  const [answer, setAnswer] = useState<NewRegistrationRup>('unknown');
  const [link, setLink] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const trimmedLink = link.trim();
  const trimmedReason = reason.trim();
  // One key per exact request, kept for 10 minutes even if the form is closed: a retry after a lost reply replays it,
  // a changed answer starts a new one.
  const { getKey, resetKey } = useIdempotencyKey('set_epa_registration', profileId, JSON.stringify([epaNumber, answer, trimmedLink, trimmedReason]), true);

  const problem = trimmedReason === '' ? 'Say why you are adding this registration.'
    : trimmedReason.length > 1000 ? 'Keep the reason to 1,000 characters.'
      : trimmedLink !== '' && (!/^https:\/\/\S+$/.test(trimmedLink) || trimmedLink.length > 2000) ? 'The label link must start with https://, have no spaces and be at most 2,000 characters.'
        : null;

  const save = async () => {
    if (busy) return;
    if (problem) { setMessage(problem); return; }
    setBusy(true);
    setMessage(null);
    try {
      const saved = await addEpaRegistration(epaNumber, answer, trimmedLink || null, trimmedReason, getKey());
      resetKey();
      onAdded(Array.isArray(saved.posted_sales_to_record) ? saved.posted_sales_to_record.length : 0);
    } catch (error) {
      if (isDefinitiveRpcRejection(error)) resetKey();
      if (!refusalCode(error)) Sentry.captureException(error, { extra: { context: 'set_epa_registration (add)' } });
      setMessage(addRegistrationMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} closeDisabled={busy} title={`Add EPA registration ${epaNumber}`}
      footer={(
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={busy} className="min-h-11 w-full sm:w-auto">Go back</Button>
          <Button onClick={() => { void save(); }} loading={busy} disabled={busy} className="min-h-11 w-full sm:w-auto">Add registration</Button>
        </div>
      )}>
      <div className="space-y-4">
        <p className="text-sm text-secondary">
          This number has no registration record yet. Adding it lets you run the EPA lookup; the lookup then proposes the label facts for you to review.
        </p>
        <fieldset>
          <legend className="mb-1 block text-sm font-medium text-gray-700">Is it a restricted-use product?</legend>
          <div className="space-y-1">
            {ANSWERS.map((option) => (
              <label key={option.value} className="flex items-center gap-2 text-sm text-primary">
                <input type="radio" name="epa-add-rup" value={option.value} checked={answer === option.value} disabled={busy}
                  onChange={() => setAnswer(option.value)} />
                {option.label}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-secondary">If you are not sure, leave it on Not sure yet. It is never guessed.</p>
        </fieldset>
        <div>
          <label htmlFor="epa-add-link" className="mb-1 block text-sm font-medium text-gray-700">Label link (optional)</label>
          <input id="epa-add-link" type="url" inputMode="url" value={link} disabled={busy} placeholder="https://" className={FIELD}
            onChange={(event) => setLink(event.target.value)} />
        </div>
        <div>
          <label htmlFor="epa-add-reason" className="mb-1 block text-sm font-medium text-gray-700">
            Why are you adding it? <span className="text-red-600">*</span>
          </label>
          <textarea id="epa-add-reason" rows={3} value={reason} disabled={busy} className={FIELD} maxLength={1000}
            onChange={(event) => setReason(event.target.value)} />
        </div>
        {message && <p role="alert" className="text-sm text-red-600">{message}</p>}
      </div>
    </Modal>
  );
}
