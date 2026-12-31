// Passes sprayed over a product's label maximum, the ones that could not be compared, and the office's optional notes.
// A warning: neither close nor Finish correction waits for a note. Also the passes that would be over if a tank that was not
// accounted for all went on; those are not over as recorded, so they take no note.
import { useState } from 'react';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import { assertRpcResult, supabaseUntyped } from '../../lib/db';
import { labelIfWholeText, overOnlyIfWhole, perAcre, quantity, when, type FieldJobUsage, type LabelOver } from './fieldJobUsageModel';
import { replyOf, type Ok, type Send } from './useFieldWork';

const byProduct = <T extends { product_id: string }>(rows: T[]) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(row.product_id, [...(groups.get(row.product_id) ?? []), row]);
  return [...groups.values()];
};
/** A rate just over the maximum must not read as equal to it: then both show the 10 decimals the database compares. */
const overText = (rows: LabelOver[], passNumber: (recordId: string) => number) => {
  const { max_rate: max, max_rate_unit: unit } = rows[0];
  const decimals = rows.some((row) => quantity(row.rate, unit) === quantity(max, unit)) ? 10 : undefined;
  const sprayed = rows.map((row) => `${passNumber(row.record_id) > 0 ? `pass ${passNumber(row.record_id)}` : 'a new pass'} at ${perAcre(row.rate, unit, decimals)}`);
  return `Label maximum ${perAcre(max, unit, decimals)}. Sprayed: ${sprayed.join(', ')}.`;
};
const passes = (count: number) => (count === 1 ? '1 pass' : `${count} passes`);

function NoteDialog({ product, busy, onSave, onClose }: { product: string; busy: boolean; onSave: (note: string) => void; onClose: () => void }) {
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const save = () => { setTried(true); if (note.trim()) onSave(note.trim()); };
  return (
    <Modal open onClose={onClose} closeDisabled={busy} title="Add a label note"
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy} loading={busy} onClick={save}>Save note</Button>
        </div>
      )}>
      <div className="space-y-4">
        <p className="text-sm text-secondary">Explain the rate used for {product}. The note stays with the job. It is optional: the job can close without it.</p>
        <Input id="label-note" label="Note" value={note} disabled={busy} required error={tried && !note.trim() ? 'Type the note first.' : undefined}
          onChange={(e) => setNote(e.target.value)} />
      </div>
    </Modal>
  );
}

export default function FieldJobLabelRates({ usage, passNumber, canNote, busy, send }: {
  usage: FieldJobUsage; passNumber: (recordId: string) => number; canNote: boolean; busy: boolean; send: Send;
}) {
  const [noting, setNoting] = useState<{ product: string; state: string } | null>(null);
  // Rates that moved while the note was open withdraw it: the note would cover something else.
  const live = noting ? usage.label_over.find((row) => row.product_id === noting.product && row.state === noting.state) : undefined;
  const over = byProduct(usage.label_over);
  const ifWhole = byProduct(overOnlyIfWhole(usage));
  const unchecked = byProduct(usage.label_unchecked);
  // A note stays on show after the rate it explained was corrected.
  const oldNotes = usage.label_notes.filter((note) => !usage.label_over.some((row) => row.product_id === note.product_id));
  if (over.length === 0 && ifWhole.length === 0 && unchecked.length === 0 && oldNotes.length === 0) return null;
  const save = (row: LabelOver, note: string) => {
    void send('save_field_job_label_note', async (key) => { const r = await supabaseUntyped.rpc('save_field_job_label_note',
      { p_job_id: usage.job_id, p_product_id: row.product_id, p_state: row.state, p_note: note, p_idempotency_key: key }); replyOf(r); return assertRpcResult<Ok>(r.data, 'save_field_job_label_note'); },
      ['save_field_job_label_note', usage.job_id, row.product_id, row.state, note], 'Label note saved.').then((ok) => { if (ok) setNoting(null); });
  };
  const noteLine = (note: FieldJobUsage['label_notes'][number]) => (
    <p key={note.id} className="mt-1 text-nav-dark">Note, {note.created_by_name ?? 'office'}, {when(note.created_at)}: {note.note}</p>
  );
  return (
    <div className="space-y-2">
      <h4 className="font-medium text-nav-dark">Label rates</h4>
      <ul className="space-y-2">
        {over.map((rows) => (
          <li key={rows[0].product_id} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-nav-dark">{rows[0].product_name}: over the label maximum on {passes(rows.length)}</span>
              {rows.every((row) => row.covered) ? <Badge variant="success" normalCase>Noted</Badge> : <Badge variant="warning" normalCase>No note</Badge>}
            </div>
            <p className="mt-1 text-nav-dark">
              {overText(rows, passNumber)}
            </p>
            {usage.label_notes.filter((note) => note.product_id === rows[0].product_id).map(noteLine)}
            {canNote && (
              <Button size="sm" variant="secondary" className="mt-2 min-h-11" disabled={busy} aria-label={`Add a label note for ${rows[0].product_name}`}
                onClick={() => setNoting({ product: rows[0].product_id, state: rows[0].state })}>Add note</Button>
            )}
          </li>
        ))}
        {ifWhole.map((rows) => (
          <li key={`whole:${rows[0].product_id}`} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-nav-dark">
            <p className="font-medium">{rows[0].product_name}: may be over the label maximum on {passes(rows.length)}</p>
            <p className="mt-1">{labelIfWholeText(usage, rows, passNumber)}</p>
          </li>
        ))}
        {unchecked.map((rows) => (
          <li key={rows[0].product_id} className="rounded-lg border border-gray-200 p-3 text-sm text-nav-dark">
            {rows[0].product_name}: {passes(rows.length)} could not be compared with the label maximum of {perAcre(rows[0].max_rate, rows[0].max_rate_unit)}. Check by hand.
          </li>
        ))}
      </ul>
      {oldNotes.length > 0 && <div className="text-sm"><p className="text-secondary">Earlier notes, for rates that are no longer over:</p>{oldNotes.map(noteLine)}</div>}
      {live && (
        <NoteDialog key={live.state} product={live.product_name} busy={busy} onSave={(note) => save(live, note)} onClose={() => { if (!busy) setNoting(null); }} />
      )}
    </div>
  );
}
