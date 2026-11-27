import type { KeyboardEvent } from 'react';

export type ServiceOption = { key: string; id: string; outsideVendorId: string | null; label: string };
type ReportTab = 'acres' | 'blend';

type ReportScreenControlsProps = {
  tab: ReportTab;
  seasonInput: string;
  serviceKey: string;
  serviceChoices: ServiceOption[];
  fromDate: string;
  toDate: string;
  dateError: string | null;
  onSeasonChange: (value: string) => void;
  onServiceChange: (value: string) => void;
  onFromDateChange: (value: string) => void;
  onToDateChange: (value: string) => void;
  onSelectTab: (nextTab: ReportTab) => void;
};

export default function FieldSeasonReportControls(props: ReportScreenControlsProps) {
  const { tab, seasonInput, serviceKey, serviceChoices, fromDate, toDate, dateError } = props;
  const { onSeasonChange, onServiceChange, onFromDateChange, onToDateChange, onSelectTab } = props;

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const nextIndex = (index + 1) % 2;
    const target = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[nextIndex];
    target?.focus();
    onSelectTab(nextIndex === 0 ? 'acres' : 'blend');
  }

  return (
    <div className="field-report-screen-controls space-y-4">
      <div role="tablist" aria-label="Field reports" className="flex gap-2 border-b border-gray-200">
        <button type="button" id="field-season-report-tab-acres" role="tab" aria-controls="field-season-report-panel" aria-selected={tab === 'acres'} tabIndex={tab === 'acres' ? 0 : -1} onClick={() => onSelectTab('acres')} onKeyDown={(event) => handleTabKeyDown(event, 0)} className={`min-h-11 border-b-2 px-4 font-semibold ${tab === 'acres' ? 'border-crx-green text-crx-green' : 'border-transparent text-secondary hover:text-nav-dark'}`}>
          Season acres
        </button>
        <button type="button" id="field-season-report-tab-blend" role="tab" aria-controls="field-season-report-panel" aria-selected={tab === 'blend'} tabIndex={tab === 'blend' ? 0 : -1} onClick={() => onSelectTab('blend')} onKeyDown={(event) => handleTabKeyDown(event, 1)} className={`min-h-11 border-b-2 px-4 font-semibold ${tab === 'blend' ? 'border-crx-green text-crx-green' : 'border-transparent text-secondary hover:text-nav-dark'}`}>
          Blend
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-gray-200 bg-white p-4">
        <label className="flex flex-col gap-1 text-sm font-medium text-nav-dark">
          Season
          <input type="text" inputMode="numeric" value={seasonInput} onChange={(event) => onSeasonChange(event.target.value)} className="h-10 w-32 rounded-lg border border-gray-300 px-3" />
        </label>
        {tab === 'acres' ? (
          <label className="flex flex-col gap-1 text-sm font-medium text-nav-dark">
            Application service
            <select value={serviceKey} onChange={(event) => onServiceChange(event.target.value)} className="h-10 min-w-52 rounded-lg border border-gray-300 bg-white px-3">
              <option value="">All services</option>
              {serviceChoices.map((service) => <option key={service.key} value={service.key}>{service.label}</option>)}
            </select>
          </label>
        ) : (
          <>
            <label className="flex flex-col gap-1 text-sm font-medium text-nav-dark">
              From
              <input type="date" value={fromDate} max={toDate || undefined} onChange={(event) => onFromDateChange(event.target.value)} aria-invalid={dateError ? true : undefined} className="h-10 rounded-lg border border-gray-300 px-3" />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium text-nav-dark">
              To
              <input type="date" value={toDate} min={fromDate || undefined} onChange={(event) => onToDateChange(event.target.value)} aria-invalid={dateError ? true : undefined} className="h-10 rounded-lg border border-gray-300 px-3" />
            </label>
            {dateError && <p role="alert" className="text-sm text-red-700">{dateError}</p>}
          </>
        )}
      </div>
    </div>
  );
}
