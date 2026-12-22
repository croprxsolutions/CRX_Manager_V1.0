import { useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { supabase } from '../../lib/db';
import { readKeptLabels } from '../../lib/jobEpa';
import { Sentry } from '../../lib/sentry';
import {
  applyLabelCorrections,
  findLabelCorrections,
  type LabelCorrectionRow,
  type ProductLabelValues,
} from '../../lib/jobLabelCorrections';
import Button from '../ui/Button';
import { useToast } from '../ui/Toast';

interface Props<T extends LabelCorrectionRow> {
  // The saved job: products it already kept a label for (sprayed, #2952) are never offered a catalog correction.
  jobId: string | null;
  rows: T[];
  canEdit: boolean;
  onApply: (next: T[]) => void;
  // Held by the job page so "Keep job values" survives switching job tabs.
  dismissedSignature: string | null;
  onDismiss: (signature: string) => void;
}

function EditableNotice<T extends LabelCorrectionRow>({ jobId, rows, onApply, dismissedSignature, onDismiss }: Omit<Props<T>, 'canEdit'>) {
  const { toast } = useToast();
  const idsKey = [...new Set(rows.map((row) => row.product_id).filter(Boolean))].sort().join(',');
  const [loadedLabels, setLoadedLabels] = useState<{
    idsKey: string;
    values: Map<string, ProductLabelValues>;
  } | null>(null);
  const [failedIdsKey, setFailedIdsKey] = useState<string | null>(null);
  // The lines as they are now: a click-time check that returns after the lines changed applies nothing.
  const rowsRef = useRef(rows);
  useEffect(() => { rowsRef.current = rows; }, [rows]);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!idsKey) return;
    let cancelled = false;

    void (async () => {
      const { data, error } = await supabase.from('products')
        .select('id, rei_hours, phi_days')
        .in('id', idsKey.split(','));
      if (cancelled) return;
      if (error) {
        Sentry.captureException(error, { extra: { context: 'job_label_corrections_lookup' } });
        setLoadedLabels(null);
        setFailedIdsKey(idsKey);
        return;
      }
      const values = new Map((data ?? []).map((product) => [product.id, {
        rei_hours: product.rei_hours,
        phi_days: product.phi_days,
      }]));
      // #2952 (Mason, 2026-12-20): a product this job was already sprayed with keeps the label it was sprayed
      // under, so a later catalog correction is not offered for it. A failed read throws to the catch below.
      if (jobId) {
        const kept = await readKeptLabels(jobId, [...values.keys()]);
        if (cancelled) return;
        kept.forEach((_label, productId) => values.delete(productId));
      }
      setFailedIdsKey(null);
      setLoadedLabels({ idsKey, values });
    })().catch((error: unknown) => {
      if (cancelled) return;
      Sentry.captureException(error, { extra: { context: 'job_label_corrections_lookup' } });
      setLoadedLabels(null);
      setFailedIdsKey(idsKey);
    });

    return () => { cancelled = true; };
  }, [idsKey, jobId]);

  const corrections = loadedLabels?.idsKey === idsKey
    ? findLabelCorrections(rows, loadedLabels.values)
    : [];
  if (failedIdsKey === idsKey && idsKey) {
    return <p className="mb-4 text-xs text-secondary">Could not check this job's lines against the product label.</p>;
  }
  const signature = corrections.map(({ rowIndex, field, jobValue, productValue }) =>
    `${rowIndex}:${rows[rowIndex]?.product_id}:${field}:${jobValue}:${productValue}`).join('|');
  if (corrections.length === 0 || signature === dismissedSignature) return null;

  return (
    <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-amber-800">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Some lines differ from the product's current label</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {corrections.map((correction) => (
              <li key={`${correction.rowIndex}-${correction.field}`}>
                {correction.product_name || 'Product'} — {correction.field === 'rei_hours' ? 'REI' : 'PHI'}: {correction.jobValue} {correction.field === 'rei_hours' ? 'hr' : 'days'} → {correction.productValue} {correction.field === 'rei_hours' ? 'hr' : 'days'}
              </li>
            ))}
          </ul>
          <p className="text-xs">Only this open job's lines change, and only after you save. Invoices and restricted-use sale records are never changed.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={checking} onClick={() => {
              const clickedRows = rows;
              void (async () => {
                // #2952 (Sol r1): the job may have been sprayed since this notice loaded (same page). Re-read what
                // it kept right now and never apply a catalog value to a product it was sprayed with.
                let apply = corrections;
                if (jobId) {
                  setChecking(true);
                  try {
                    const kept = await readKeptLabels(jobId, corrections.map(({ rowIndex }) => clickedRows[rowIndex]?.product_id).filter(Boolean));
                    apply = corrections.filter(({ rowIndex }) => !kept.has(clickedRows[rowIndex]?.product_id));
                  } catch (error) {
                    Sentry.captureException(error, { extra: { context: 'job_label_corrections_apply' } });
                    toast('error', "Could not check this job's saved label values. Nothing was changed.");
                    return;
                  } finally {
                    setChecking(false);
                  }
                  // Never apply over edits made while the check ran (Sol r2): the user clicks again on the new lines.
                  if (rowsRef.current !== clickedRows) {
                    toast('info', 'The job lines changed while the label check ran. Nothing was changed; review and try again.');
                    return;
                  }
                }
                if (apply.length === 0) {
                  toast('info', 'This job was already sprayed with these products, so it keeps the label it was sprayed under.');
                  onDismiss(signature);
                  return;
                }
                onApply(applyLabelCorrections(clickedRows, apply));
                toast('success', 'Label values updated — save the job to keep them.');
              })();
            }}>
              Update to current label
            </Button>
            <Button type="button" variant="secondary" size="sm" disabled={checking} onClick={() => onDismiss(signature)}>
              Keep job values
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function JobLabelCorrectionsNotice<T extends LabelCorrectionRow>(props: Props<T>) {
  if (!props.canEdit) return null;
  return (
    <EditableNotice
      jobId={props.jobId}
      rows={props.rows}
      onApply={props.onApply}
      dismissedSignature={props.dismissedSignature}
      onDismiss={props.onDismiss}
    />
  );
}
