// Passes sprayed over a product's label maximum, the ones that could not be compared, and the office's optional notes.
// A warning: neither close nor Finish correction waits for a note.
import { useState } from 'react';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import ReasonModal from '../ui/ReasonModal';
import { assertRpcResult, supabaseUntyped } from '../../lib/db';
import { quantity, when, type FieldJobUsage, type LabelOver } from './fieldJobUsageModel';
import { replyOf, type Ok, type Send } from './useFieldWork';

const byProduct = <T extends { product_id: string }>(rows: T[]) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(row.product_id, [...(groups.get(row.product_id) ?? []), row]);
  return [...groups.values()];
};
const passes = (count: number) => (count === 1 ? '1 pass' : `${count} passes`);
export default function FieldJobLabelRates({ usage, passNumber, canNote, busy, send }: {
  usage: FieldJobUsage; passNumber: (recordId: string) => number; canNote: boolean; busy: boolean; send: Send;
}) {
  const [noting, setNoting] = useState<{ product: string; state: string } | null>(null);
  // Rates that moved while the note was open withdraw it: the note would cover something else.
  const live = noting ? usage.label_over.find((row) => row.product_id === noting.product && row.state === noting.state) : undefined;
  const over = byProduct(usage.label_over);
  const unchecked = byProduct(usage.label_unchecked);
  // A note stays on show after the rate it explained was corrected.
  const oldNotes = usage.label_notes.filter((note) => !usage.label_over.some((row) => row.product_id === note.product_id));
  if (over.length === 0 && unchecked.length === 0 && oldNotes.length === 0) return null;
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
              {rows.every((row) => row.covered) ? <Badge variant="success">Noted</Badge> : <Badge variant="warning">No note</Badge>}
            </div>
            <p className="mt-1 text-nav-dark">
              Label maximum {quantity(rows[0].max_rate, rows[0].max_rate_unit)}. Sprayed: {rows.map((row) => `pass ${passNumber(row.record_id)} at ${quantity(row.rate, row.max_rate_unit)}`).join(', ')}.
            </p>
            {usage.label_notes.filter((note) => note.product_id === rows[0].product_id).map(noteLine)}
            {canNote && (
              <Button size="sm" variant="secondary" className="mt-2" disabled={busy} aria-label={`Add a label note for ${rows[0].product_name}`}
                onClick={() => setNoting({ product: rows[0].product_id, state: rows[0].state })}>Add note</Button>
            )}
          </li>
        ))}
        {unchecked.map((rows) => (
          <li key={rows[0].product_id} className="rounded-lg border border-gray-200 p-3 text-sm text-nav-dark">
            {rows[0].product_name}: {passes(rows.length)} could not be compared with the label maximum of {quantity(rows[0].max_rate, rows[0].max_rate_unit)}. Check by hand.
          </li>
        ))}
      </ul>
      {oldNotes.length > 0 && <div className="text-sm"><p className="text-secondary">Earlier notes, for rates that are no longer over:</p>{oldNotes.map(noteLine)}</div>}
      <ReasonModal
        open={live !== undefined}
        onClose={() => { if (!busy) setNoting(null); }}
        onConfirm={(note) => { if (live) save(live, note); }}
        title="Add a label note"
        message={live ? `Explain the rate used for ${live.product_name}. The note stays with the job. It is optional: the job can close without it.` : ''}
        confirmLabel="Save note"
        variant="info"
        placeholder="Note (required)"
        loading={busy}
      />
    </div>
  );
}
