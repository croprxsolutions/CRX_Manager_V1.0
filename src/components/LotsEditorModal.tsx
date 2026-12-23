import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import Modal from './ui/Modal';
import Button from './ui/Button';
import { useToast } from './ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { hasRpcCode, RpcErrorCodes, sanitizeError } from '../lib/db';
import { fetchRecordLotState, fetchRecentLots, saveRecordLots } from '../lib/lotRpc';
import type { SaveRecordLotsArgs } from '../lib/lotRpc';
import { Sentry } from '../lib/sentry';
import type { ApplicationProduct, ApplicationRecordLotInput, RecentLotForProduct } from '../types';

interface LotsEditorModalProps {
  open: boolean;
  onClose: () => void;
  // Only the identity is taken from the list row. The products, the "being corrected" mark and the lots are read again when the
  // editor opens: the row may be older than a correction made since, and Save replaces every lot.
  record: { id: string; record_number: string } | null;
  onSaved?: () => void;
}

interface EditableLot {
  lot_number: string;
  /** Set only when the lot was chosen from a received-lot suggestion. */
  source_receiving_record_id: string | null;
  quantity_from_lot: string;
  unit: string;
  /** What the database holds for a lot that was already saved; null for a row added here. */
  saved: { lot_number: string; source_receiving_record_id: string | null } | null;
}

// Save replaces the record's whole lot list, so a row left out of it is a lot lost from every recall search. Only a new
// row nobody filled in may be left out; a saved lot is deleted with its trash button, never by clearing its number.
const needsLotNumber = (row: EditableLot) =>
  !row.lot_number.trim() && (row.saved !== null || row.quantity_from_lot.trim() !== '' || row.unit.trim() !== '');

// Case- and whitespace-insensitive normalization — mirrors the RPC's lower(btrim(...))
// so suggestion matching and the local duplicate check agree with the server.
const norm = (s: string) => s.trim().toLowerCase();

interface EditorProduct {
  product_id: string;
  product_name: string;
}

// What the editor shows before anything is read for the record on screen.
const NOTHING_READ = { products: [] as EditorProduct[], skippedCount: 0, beingCorrected: false };

// Distinct catalog-matched products. Blend-sourced records keep one product_data entry
// PER blend_ticket_products row, so the same product_id can appear more than once (a
// chemical split across lots) — dedupe by product_id so each product gets ONE editor
// section (and the save loop counts its lots once). Drops null product_id (can't carry a lot).
// A lot saved for a product the record no longer lists still gets a section, so Save can never
// delete a lot the person was not shown.
function uniqueProducts(productData: ApplicationProduct[], lots: { product_id: string }[]): EditorProduct[] {
  const seen = new Set<string>();
  const out: EditorProduct[] = [];
  for (const p of productData) {
    if (!p.product_id || seen.has(p.product_id)) continue;
    seen.add(p.product_id);
    out.push({ product_id: p.product_id, product_name: p.product_name });
  }
  for (const l of lots) {
    if (seen.has(l.product_id)) continue;
    seen.add(l.product_id);
    out.push({ product_id: l.product_id, product_name: 'A product no longer on this record' });
  }
  return out;
}

/** The one message that replaces the lot boxes while loading, after a failed load, on a record being corrected, or with nothing to enter. */
function lotsStatus(state: { loading: boolean; loadError: boolean; beingCorrected: boolean; noProducts: boolean }) {
  if (state.loading) return <div className="py-8 text-center text-sm text-secondary">Loading lots…</div>;
  if (state.loadError) {
    return (
      <div className="py-8 text-center text-sm text-red-600">
        Couldn't load this record's existing lots. Close and reopen to try again — saving is
        disabled so nothing already recorded gets overwritten.
      </div>
    );
  }
  if (state.beingCorrected) {
    return (
      <div role="alert" className="py-8 text-center text-sm text-red-600">
        This spray record is being corrected. Finish the correction, then enter its lots. Nothing can be saved here until then.
      </div>
    );
  }
  if (state.noProducts) {
    return (
      <div className="py-8 text-center text-sm text-secondary">
        No catalog-matched products on this record, so lots can't be recorded here.
      </div>
    );
  }
  return null;
}

/**
 * Edit the chemical lot(s) applied per product for one application record.
 * Multiple lots per product; a suggestion dropdown (received lots) with free-type
 * override. Saves the whole set only if it still matches the loaded lot version.
 */
export default function LotsEditorModal({ open, onClose, record, onSaved }: LotsEditorModalProps) {
  const { toast } = useToast();
  const { profile } = useAuth();
  const { getKey, resetKey } = useIdempotencyKey('set_application_record_lots', profile?.id || '');
  const [lotsByProduct, setLotsByProduct] = useState<Record<string, EditableLot[]>>({});
  // What the editor read when it opened: the lot version, the record version, the mark and the boxes to show.
  const [loadedLots, setLoadedLots] = useState<{
    recordId: string;
    version: SaveRecordLotsArgs['p_expected_lots'];
    recordVersion: string;
    beingCorrected: boolean;
    products: EditorProduct[];
    skippedCount: number;
  } | null>(null);
  const [suggestionsByProduct, setSuggestionsByProduct] = useState<Record<string, RecentLotForProduct[]>>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  // Set by a refused Save: from then on every row that still needs a lot number is marked.
  const [markMissing, setMarkMissing] = useState(false);
  const rowsRef = useRef<HTMLDivElement>(null);
  // Monotonic load token: a newer load (record switch or reopen) invalidates an in-flight
  // one so a slow resolve for record A can't apply A's lots to record B (replace-all save
  // would then wipe/corrupt B). Every post-await setState is guarded against this.
  const loadIdRef = useRef(0);

  // One editor section per product, from the record as it was read when the editor opened. Null-product rows can't
  // carry a lot and are surfaced as a skipped note.
  const forThisRecord = loadedLots?.recordId === record?.id ? loadedLots : null;
  const { products, skippedCount, beingCorrected } = forThisRecord ?? NOTHING_READ;

  const load = useCallback(async () => {
    if (!record) return;
    const myLoadId = ++loadIdRef.current; // claim this load; a newer one invalidates it
    const recId = record.id;
    setLoading(true);
    setLoadError(false);
    setLoadedLots(null);
    setMarkMissing(false);
    resetKey(); // each loaded snapshot starts a fresh save intent
    try {
      const state = await fetchRecordLotState(recId);
      if (loadIdRef.current !== myLoadId) return; // record switched/closed — drop stale result
      const existing = state.lots;
      const prods = uniqueProducts(state.product_data || [], existing);

      const grouped: Record<string, EditableLot[]> = {};
      existing.forEach((l) => {
        (grouped[l.product_id] ||= []).push({
          lot_number: l.lot_number,
          source_receiving_record_id: l.source_receiving_record_id,
          quantity_from_lot: l.quantity_from_lot != null ? String(l.quantity_from_lot) : '',
          unit: l.unit || '',
          saved: { lot_number: l.lot_number, source_receiving_record_id: l.source_receiving_record_id },
        });
      });
      setLotsByProduct(grouped);
      setLoadedLots({
        recordId: recId,
        version: Object.fromEntries(existing.map((lot) => [lot.id, lot.source_receiving_record_id])),
        recordVersion: state.version,
        beingCorrected: state.being_corrected,
        products: prods,
        skippedCount: (state.product_data || []).filter((p) => !p.product_id).length,
      });

      // Suggestions are best-effort: a failure (e.g. RLS denial) must not block editing.
      const sugg: Record<string, RecentLotForProduct[]> = {};
      await Promise.all(
        prods.map(async (p) => {
          try {
            sugg[p.product_id] = await fetchRecentLots(p.product_id);
          } catch {
            /* optional suggestions — ignore and let the user free-type */
          }
        })
      );
      if (loadIdRef.current !== myLoadId) return;
      setSuggestionsByProduct(sugg);
    } catch (err) {
      if (loadIdRef.current !== myLoadId) return; // stale failure — don't disturb the current record
      Sentry.captureException(err, { tags: { source: 'fetch', action: 'load_application_record_lots' } });
      toast('error', 'Failed to load lots');
      // Block saving: with existing lots unloaded, a replace-all save would wipe them.
      setLoadError(true);
    } finally {
      if (loadIdRef.current === myLoadId) setLoading(false);
    }
  }, [record, toast, resetKey]);

  useEffect(() => {
    if (open && record) load();
    if (!open) {
      loadIdRef.current++; // invalidate any in-flight load for the closing record
      setLotsByProduct({});
      setLoadedLots(null);
      setSuggestionsByProduct({});
      setLoadError(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, record?.id]);

  const addLot = (pid: string) =>
    setLotsByProduct((m) => ({
      ...m,
      [pid]: [...(m[pid] || []), { lot_number: '', source_receiving_record_id: null, quantity_from_lot: '', unit: '', saved: null }],
    }));

  const removeLot = (pid: string, idx: number) =>
    setLotsByProduct((m) => ({ ...m, [pid]: (m[pid] || []).filter((_, i) => i !== idx) }));

  const updateLot = (pid: string, idx: number, patch: Partial<EditableLot>) =>
    setLotsByProduct((m) => {
      const rows = [...(m[pid] || [])];
      rows[idx] = { ...rows[idx], ...patch };
      return { ...m, [pid]: rows };
    });

  // When the lot text matches a suggestion, carry its receiving_record_id so the saved
  // row keeps the receipt link (and passes the RPC's source-receipt validation). A free-typed
  // value clears the link, but typing a saved lot's own number back restores the
  // receipt it was saved with, or none if it had none: a guessed receipt would show in Lot Trace as fact.
  const onLotNumberChange = (pid: string, idx: number, value: string) => {
    const { saved } = lotsByProduct[pid][idx];
    const match = (suggestionsByProduct[pid] || []).find((s) => norm(s.lot_number) === norm(value));
    const receipt = saved && norm(saved.lot_number) === norm(value) ? saved.source_receiving_record_id : match?.receiving_record_id;
    updateLot(pid, idx, { lot_number: value, source_receiving_record_id: receipt ?? null });
  };

  const handleSave = async () => {
    if (!record || !profile || loading || loadError || saving || !forThisRecord || beingCorrected) return;

    // Refused before anything is sent and before the retry key is touched; what was typed stays.
    const missing = products.filter((p) => (lotsByProduct[p.product_id] || []).some(needsLotNumber));
    if (missing.length > 0) {
      setMarkMissing(true);
      toast('error', `Not saved. Enter the missing lot number, or remove the row, for: ${missing.map((p) => p.product_name).join(', ')}`);
      return;
    }
    // A half-typed number ("1e") reads as an empty box, so the row would be saved without it, or left out as blank.
    const boxes = rowsRef.current?.querySelectorAll<HTMLInputElement>('input[type="number"]') ?? [];
    if (Array.from(boxes).some((box) => box.validity.badInput)) {
      toast('error', 'Not saved. A quantity is not a complete number: finish it or clear it.');
      return;
    }

    const p_lots: ApplicationRecordLotInput[] = [];
    const seen = new Set<string>();
    for (const p of products) {
      for (const row of lotsByProduct[p.product_id] || []) {
        const lot = row.lot_number.trim();
        if (!lot) continue; // a new row nobody filled in
        const key = `${p.product_id}|${norm(lot)}`;
        if (seen.has(key)) {
          toast('error', `"${lot}" is listed more than once for ${p.product_name}`);
          return;
        }
        seen.add(key);
        const qtyRaw = row.quantity_from_lot.trim();
        const qty = qtyRaw === '' ? null : Number(qtyRaw);
        if (qty !== null && (!Number.isFinite(qty) || qty < 0)) {
          toast('error', `Invalid quantity for lot "${lot}"`);
          return;
        }
        p_lots.push({
          product_id: p.product_id,
          lot_number: lot,
          source_receiving_record_id: row.source_receiving_record_id,
          quantity_from_lot: qty,
          unit: row.unit.trim() || null,
        });
      }
    }

    setSaving(true);
    const saveLoadId = loadIdRef.current;
    try {
      const result = await saveRecordLots({
        p_application_record_id: record.id,
        p_lots,
        p_performed_by: profile.id,
        p_expected_lots: forThisRecord.version,
        p_expected_record_version: forThisRecord.recordVersion,
        p_idempotency_key: getKey(),
      });
      // A save that committed after the editor switched records still refreshes the parent list.
      if (loadIdRef.current !== saveLoadId) { onSaved?.(); return; }
      resetKey(); // success — next save is a new intent
      toast('success', `Saved ${result.count} lot${result.count !== 1 ? 's' : ''}`);
      onSaved?.();
      onClose();
    } catch (err) {
      if (loadIdRef.current !== saveLoadId) {
        Sentry.captureException(err, { tags: { source: 'rpc', action: 'set_application_record_lots' } });
        return;
      }
      // The correction began after this editor opened: show the record as it is now, with its mark, before anyone types again.
      if (hasRpcCode(err, RpcErrorCodes.APPLICATION_RECORD_BEING_CORRECTED)) {
        toast('error', 'This spray record is being corrected, so your changes were NOT saved. Finish the correction, then enter its lots.');
        await load();
        return;
      }
      if (hasRpcCode(err, RpcErrorCodes.APPLICATION_RECORD_LOTS_STALE)) {
        toast('error', 'This spray record or its lots changed since you opened them, so your changes were NOT saved. The newest version is shown: re-enter your changes and save again.');
        await load();
        return;
      }
      // An earlier save whose reply was lost may have committed; this edited retry reused its key.
      // Reload (which starts a fresh key) so the operator sees what is stored before saving again.
      if (hasRpcCode(err, RpcErrorCodes.IDEMPOTENCY_INTENT_MISMATCH)) {
        toast('error', 'Your earlier save may already have gone through, so these changes were NOT saved. The newest list is shown: check it and save again if needed.');
        await load();
        return;
      }
      // Keep the idempotency key (no resetKey) so a retry deduplicates on the server.
      let msg: string;
      if (hasRpcCode(err, RpcErrorCodes.DUPLICATE_LOT)) msg = 'The same lot is listed more than once for a product.';
      else if (hasRpcCode(err, RpcErrorCodes.PRODUCT_NOT_ON_RECORD)) msg = 'A lot references a product that is not on this record.';
      else if (hasRpcCode(err, RpcErrorCodes.SOURCE_RECEIPT_MISMATCH)) msg = 'A chosen received lot no longer matches its product/lot — re-pick it from the list.';
      else if (hasRpcCode(err, RpcErrorCodes.LOT_MISSING_NUMBER)) msg = 'Every lot needs a lot number.';
      else if (hasRpcCode(err, RpcErrorCodes.INSUFFICIENT_ROLE)) msg = 'You do not have permission to edit lots.';
      else msg = sanitizeError(err);
      Sentry.captureException(err, { tags: { source: 'rpc', action: 'set_application_record_lots' } });
      toast('error', msg);
    } finally {
      setSaving(false);
    }
  };

  // While a save is in flight, block ALL modal dismiss paths (Escape / backdrop / X), not just the
  // footer Cancel. Otherwise a user could close THIS record mid-save, open/edit a DIFFERENT record,
  // and have this save's completion (onClose) close that record and drop its unsaved lot edits.
  // The save-success path calls onClose() directly (intentional close), bypassing this guard.
  const handleClose = useCallback(() => {
    if (saving) return;
    onClose();
  }, [saving, onClose]);

  const status = lotsStatus({ loading, loadError, beingCorrected, noProducts: products.length === 0 });

  if (!record) return null;

  return (
    <Modal open={open} onClose={handleClose} title="Lots —" accent={record.record_number} size="large">
      <div className="space-y-5">
        <p className="text-sm text-secondary">
          Record which product lot(s) were applied, so a lot can later be traced to its fields, dates, and customers.
          Pick a received lot from the list or type one in. Multiple lots per product are allowed.
        </p>

        {status ?? (
          <div ref={rowsRef} className="space-y-4">
            {products.map((p) => {
              const rows = lotsByProduct[p.product_id] || [];
              const listId = `lots-${p.product_id}`;
              return (
                <div key={p.product_id} className="border border-gray-200 rounded-lg p-4">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-sm font-semibold text-nav-dark">{p.product_name}</h4>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Plus className="w-4 h-4" />}
                      showChevron={false}
                      onClick={() => addLot(p.product_id)}
                      disabled={saving}
                    >
                      Add lot
                    </Button>
                  </div>

                  <datalist id={listId}>
                    {(suggestionsByProduct[p.product_id] || []).map((s) => (
                      <option key={s.receiving_record_id} value={s.lot_number} />
                    ))}
                  </datalist>

                  {rows.length === 0 ? (
                    <p className="text-xs text-secondary">No lots recorded for this product.</p>
                  ) : (
                    <div className="space-y-2">
                      {rows.map((row, idx) => {
                        const missing = markMissing && needsLotNumber(row);
                        const missingId = `lot-missing-${p.product_id}-${idx}`;
                        return (
                        <div key={idx} className="flex flex-wrap items-center gap-2">
                          <input
                            list={listId}
                            value={row.lot_number}
                            onChange={(e) => onLotNumberChange(p.product_id, idx, e.target.value)}
                            placeholder="Lot number"
                            aria-label={`Lot number for ${p.product_name}`}
                            aria-invalid={missing || undefined}
                            aria-describedby={missing ? missingId : undefined}
                            disabled={saving}
                            className={`flex-1 min-w-[10rem] px-3 py-2 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green ${missing ? 'border-red-600' : 'border-gray-200'}`}
                          />
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={row.quantity_from_lot}
                            onChange={(e) => updateLot(p.product_id, idx, { quantity_from_lot: e.target.value })}
                            placeholder="Qty (optional)"
                            aria-label={`Quantity from lot for ${p.product_name}`}
                            disabled={saving}
                            className="w-28 px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                          />
                          <input
                            value={row.unit}
                            onChange={(e) => updateLot(p.product_id, idx, { unit: e.target.value })}
                            placeholder="Unit"
                            aria-label={`Unit for ${p.product_name}`}
                            disabled={saving}
                            className="w-24 px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                          />
                          <button
                            type="button"
                            onClick={() => removeLot(p.product_id, idx)}
                            aria-label={`Remove lot ${idx + 1} for ${p.product_name}`}
                            disabled={saving}
                            className="p-2 text-secondary hover:text-red-600 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                          {missing && (
                            <p id={missingId} className="w-full text-xs text-red-600">
                              Enter the lot number, or remove this row.
                            </p>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
            {skippedCount > 0 && (
              <p className="text-xs text-secondary">
                {skippedCount} product line(s) without a catalog match are not shown — lots need a matched product.
              </p>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
          <Button variant="secondary" showChevron={false} onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            showChevron={false}
            onClick={handleSave}
            disabled={saving || loading || loadError || !forThisRecord || beingCorrected || products.length === 0}
          >
            {saving ? 'Saving…' : 'Save lots'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
