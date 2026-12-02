import { useCallback, useState } from 'react';
import type { useFieldMarkerEditor } from '../../hooks/useFieldMarkerEditor';
import { fieldObstacleName } from '../../lib/fieldObstacles';
import Button from '../ui/Button';
import ConfirmModal from '../ui/ConfirmModal';
import { MarkerKindSelect } from './FieldMarkerPanel';

type MarkerEditor = ReturnType<typeof useFieldMarkerEditor>;

/** Names the marker and its field, so a Delete tapped on the wrong row is caught in the dialog (#2654). */
function deleteMessage(target: NonNullable<MarkerEditor['target']>, fieldName: string | undefined): string {
  const note = target.label?.trim();
  return `Delete ${fieldObstacleName(target)}${note ? ` “${note}”` : ''} from ${fieldName || 'this field'}? `
    + 'The pin will be removed from this field’s maps and future printouts.';
}

/** Drops a pending save that cannot be confirmed (#2623). */
function DiscardPendingSave({ editor }: { editor: MarkerEditor }) {
  const [confirming, setConfirming] = useState(false);
  if (!editor.draft?.submitted) return null;
  return (
    <>
      <Button type="button" variant="ghost" disabled={editor.saving} onClick={() => setConfirming(true)}>Discard pending save</Button>
      <ConfirmModal open={confirming} onClose={() => setConfirming(false)}
        onConfirm={() => { setConfirming(false); void editor.discard(); }}
        title="Discard pending save?"
        message={'This device will stop trying to save this marker, and no tab can send it again. '
          + 'If an earlier try reached the server before the connection dropped, the marker will still appear on the map.'}
        confirmLabel="Discard pending save" loading={editor.saving} />
    </>
  );
}

export default function FieldMarkerEditor({ editor, fieldName, ready, unavailable }: {
  editor: MarkerEditor;
  fieldName: string | undefined;
  ready: boolean;
  unavailable: boolean;
}) {
  const { draft, placing, saving, target } = editor;
  const focusForm = useCallback((form: HTMLFormElement | null) => {
    // On a phone the editor can open above the visible screen; bring it into view before focusing.
    form?.scrollIntoView?.({ block: 'nearest' });
    form?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      {editor.message && <p role="status" className="text-sm text-nav-dark">{editor.message}</p>}
      {draft && unavailable && <>
        <Button type="button" variant="ghost" disabled={saving} onClick={editor.cancel}>
          {draft.submitted ? 'Keep for later' : 'Cancel'}
        </Button>
        <DiscardPendingSave editor={editor} />
      </>}
      {draft && !unavailable && (
        <form ref={focusForm} tabIndex={-1} aria-label="Field marker editor"
          className="space-y-3 rounded-lg border border-gray-300 p-3"
          onSubmit={(event) => { event.preventDefault(); void editor.save(); }}>
          <h3 className="font-semibold">{draft.marker ? 'Edit marker on' : 'Add marker to'} {draft.field.name}</h3>
          {placing && <p role="status" className="text-sm">Tap the map where the marker belongs.</p>}
          <MarkerKindSelect kind={draft.kind} onChange={(kind) => editor.patch({ kind })} disabled={saving || draft.submitted} />
          <label className="block text-sm font-medium">
            Note (optional)
            <textarea className="mt-1 block w-full rounded border border-gray-300 p-2 text-base"
              value={draft.note} disabled={saving || draft.submitted} onChange={(event) => editor.patch({ note: event.target.value })}
              rows={2} />
          </label>
          <div className="flex flex-wrap gap-2">
            {!placing && !draft.submitted && <Button type="button" variant="secondary" disabled={saving || !ready}
              onClick={() => editor.setPlacing(true)}>Move pin on map</Button>}
            <Button type="submit" loading={saving} disabled={!ready || placing || (!draft.marker && !draft.point)}>
              {draft.submitted ? 'Retry save' : 'Save marker'}
            </Button>
            <Button type="button" variant="ghost" disabled={saving} onClick={editor.cancel}>
              {draft.submitted ? 'Keep for later' : 'Cancel'}
            </Button>
            <DiscardPendingSave editor={editor} />
          </div>
        </form>
      )}
      <ConfirmModal open={target !== null} onClose={editor.cancel} onConfirm={() => void editor.remove()}
        title="Delete field marker?"
        message={target ? deleteMessage(target, fieldName) : ''}
        confirmLabel="Delete marker" loading={saving} />
    </>
  );
}
