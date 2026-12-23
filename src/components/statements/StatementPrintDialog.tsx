import { useId, useState } from 'react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import DatePicker from '../ui/DatePicker';
import { FileText } from 'lucide-react';
import { localToday } from '../../lib/dateUtils';
import type { StatementOptions } from '../../types';

interface StatementPrintDialogProps {
  open: boolean;
  onClose: () => void;
  onGenerate: (options: StatementOptions) => void;
  loading?: boolean;
  defaultDate?: string;
}

// The two Chem Man layouts (T2.1 canvas StmtDlg). The stored modes keep their names: summary = Condensed, detailed = Full.
const LAYOUTS = [
  ['summary', 'Condensed', 'One block per open invoice: growers, payments and Net Due'],
  ['detailed', 'Full', 'Adds each invoice\u2019s products, price per acre and grower shares'],
] as const;

export default function StatementPrintDialog({
  open,
  onClose,
  onGenerate,
  loading = false,
  defaultDate,
}: StatementPrintDialogProps) {
  const layoutName = `statement-layout-${useId()}`;
  const [mode, setMode] = useState<'summary' | 'detailed'>('summary');
  const [showShares, setShowShares] = useState(true);
  const [asOfDate, setAsOfDate] = useState(defaultDate || localToday());
  // Every opening starts from the defaults, so a date changed and then cancelled never prints next time.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setMode('summary');
      setShowShares(true);
      setAsOfDate(defaultDate || localToday());
    }
  }

  const handleGenerate = () => {
    onGenerate({
      mode,
      show_shares: showShares,
      as_of_date: asOfDate,
    });
  };

  return (
    // While a download runs, nothing can change or dismiss the dialog (X, backdrop and Escape included).
    <Modal open={open} onClose={onClose} title="Statement" closeDisabled={loading}>
      <div className="space-y-4">
        <fieldset disabled={loading}>
          <legend className="text-xs font-semibold uppercase tracking-wide text-secondary mb-1.5">Layout</legend>
          <div role="radiogroup" aria-label="Layout" className="grid gap-2 sm:grid-cols-2">
            {LAYOUTS.map(([value, label, hint]) => (
              <label
                key={value}
                className="flex min-h-11 md:min-h-0 cursor-pointer items-start gap-3 rounded-lg border border-gray-200 p-3 transition hover:bg-gray-50 has-[:checked]:border-crx-green has-[:checked]:bg-crx-green-tint has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-crx-green"
              >
                <input
                  type="radio"
                  name={layoutName}
                  value={value}
                  checked={mode === value}
                  onChange={() => setMode(value)}
                  className="mt-0.5 h-4 w-4 border-gray-300 text-crx-green focus:ring-crx-green"
                />
                <span>
                  <span className="block text-sm font-semibold text-nav-dark">{label}</span>
                  <span className="block text-xs text-secondary">{hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset disabled={loading} className="max-w-60">
          <legend className="text-xs font-semibold uppercase tracking-wide text-secondary mb-1.5">As of</legend>
          <DatePicker
            aria-label="Statement date"
            value={asOfDate}
            disabled={loading}
            onChange={(value) => setAsOfDate(value ?? '')}
            helper="Open invoices, payments and credits up to the end of this day."
          />
        </fieldset>

        {mode === 'detailed' && (
          <fieldset disabled={loading}>
            <legend className="text-xs font-semibold uppercase tracking-wide text-secondary mb-1.5">Full layout only</legend>
            <label className="flex min-h-11 md:min-h-0 items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={showShares}
                onChange={(e) => setShowShares(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-gray-300 text-crx-green focus:ring-crx-green"
              />
              <div>
                <div className="text-sm font-medium text-nav-dark">Grower shares</div>
                <div className="text-xs text-secondary">Each grower&rsquo;s share, acres and total under the invoice</div>
              </div>
            </label>
          </fieldset>
        )}

        <div className="flex flex-col-reverse gap-2 pt-2 md:flex-row md:justify-end md:gap-3">
          <Button variant="ghost" className="min-h-11 md:min-h-0" onClick={onClose} disabled={loading}>Cancel</Button>
          <Button
            className="min-h-11 md:min-h-0"
            icon={<FileText className="w-4 h-4" />}
            onClick={handleGenerate}
            loading={loading}
            disabled={!asOfDate}
          >
            Download PDF
          </Button>
        </div>
      </div>
    </Modal>
  );
}
