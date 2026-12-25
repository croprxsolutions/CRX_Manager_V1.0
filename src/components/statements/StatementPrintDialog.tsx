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
  ['summary', 'Condensed', 'One block per open invoice: payments and Net Due'],
  ['detailed', 'Full', 'Adds each invoice\u2019s products, price per acre and the customer\u2019s own share'],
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
  const [asOfDate, setAsOfDate] = useState(defaultDate || localToday());
  // A blank month, day or year: the picker still holds its last whole date, so never print that one (G12).
  const [dateIncomplete, setDateIncomplete] = useState(false);
  // Every opening starts from the defaults, so a date changed and then cancelled never prints next time.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setMode('summary');
      setAsOfDate(defaultDate || localToday());
      setDateIncomplete(false);
    }
  }

  const handleGenerate = () => {
    if (!asOfDate || dateIncomplete) return; // a click queued before the button turned off
    onGenerate({ mode, as_of_date: asOfDate });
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
            onIncompleteChange={setDateIncomplete}
            helper={dateIncomplete ? 'Fill in the whole date to download.' : 'Open invoices, payments and credits up to the end of this day.'}
          />
        </fieldset>
        <p role="status" className="sr-only">{dateIncomplete ? 'Fill in the whole date to download.' : ''}</p>

        <div className="flex flex-col-reverse gap-2 pt-2 md:flex-row md:justify-end md:gap-3">
          <Button variant="ghost" className="min-h-11 md:min-h-0" onClick={onClose} disabled={loading}>Cancel</Button>
          <Button
            className="min-h-11 md:min-h-0"
            icon={<FileText className="w-4 h-4" />}
            onClick={handleGenerate}
            loading={loading}
            disabled={!asOfDate || dateIncomplete}
          >
            Download PDF
          </Button>
        </div>
      </div>
    </Modal>
  );
}
