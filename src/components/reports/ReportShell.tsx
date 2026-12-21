/**
 * ReportShell — reusable wrapper for all report pages.
 * Provides date range pickers, season presets, CSV/PDF export buttons.
 *
 * Sprint 9: Reporting Engine
 */
import { useState, type ReactNode } from 'react';
import { Download, FileText } from 'lucide-react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import { computeSeason, seasonStartDate, seasonEndDate } from '../../utils/season';
import { addDaysToDate, todayInBusinessTz } from '../../lib/dateUtils';

// Crop season = October 1 to September 30
function getPresetDates(preset: string): { start: string; end: string } {
  switch (preset) {
    case 'this_season': {
      const s = computeSeason();
      return { start: seasonStartDate(s), end: seasonEndDate(s) };
    }
    case 'last_season': {
      const s = computeSeason() - 1;
      return { start: seasonStartDate(s), end: seasonEndDate(s) };
    }
    case 'ytd': {
      // Season runs Oct 1 to Sep 30 — YTD starts from current season's Oct 1
      const s = computeSeason();
      return { start: seasonStartDate(s), end: todayInBusinessTz() };
    }
    // One read of today, so a click at midnight cannot mix two dates.
    case 'last30': {
      const today = todayInBusinessTz();
      // Inclusive of today, like Sales Reports: today and the 29 days before (#4196).
      return { start: addDaysToDate(today, -29), end: today };
    }
    case 'last90': {
      const today = todayInBusinessTz();
      return { start: addDaysToDate(today, -89), end: today };
    }
    default:
      return { start: '', end: '' };
  }
}

export interface ReportShellProps {
  onDateChange: (start: string, end: string) => void;
  onExportCSV?: () => void;
  onExportPDF?: () => void;
  showDateRange?: boolean;
  showAllTime?: boolean;
  extraControls?: ReactNode;
  children: ReactNode;
}

export default function ReportShell({
  onDateChange,
  onExportCSV,
  onExportPDF,
  showDateRange = true,
  showAllTime = true,
  extraControls,
  children,
}: ReportShellProps) {
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const applyPreset = (key: string) => {
    if (key === 'all') {
      setStartDate('');
      setEndDate('');
      onDateChange('', '');
    } else {
      const { start, end } = getPresetDates(key);
      setStartDate(start);
      setEndDate(end);
      onDateChange(start, end);
    }
  };

  const handleStartChange = (v: string) => {
    setStartDate(v);
    onDateChange(v, endDate);
  };

  const handleEndChange = (v: string) => {
    setEndDate(v);
    onDateChange(startDate, v);
  };

  const presets = [
    { key: 'all', label: 'All Time' },
    { key: 'this_season', label: 'This Season' },
    { key: 'last_season', label: 'Last Season' },
    { key: 'ytd', label: 'YTD' },
    { key: 'last30', label: 'Last 30d' },
    { key: 'last90', label: 'Last 90d' },
  ];

  return (
    <div className="space-y-4">
      {showDateRange && (
        <Card>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">Start Date</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => handleStartChange(e.target.value)}
                aria-label="Report start date"
                className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">End Date</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => handleEndChange(e.target.value)}
                aria-label="Report end date"
                className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              />
            </div>
            <div className="flex gap-1.5">
              {presets.filter((p) => showAllTime || p.key !== 'all').map((p) => (
                <button
                  key={p.key}
                  onClick={() => applyPreset(p.key)}
                  className="px-3 py-2 text-xs font-medium rounded-lg border border-gray-200 hover:bg-crx-green-tint hover:border-crx-green hover:text-crx-green transition-colors"
                >
                  {p.label}
                </button>
              ))}
            </div>
            {extraControls}
            <div className="ml-auto flex gap-2">
              {onExportCSV && (
                <Button variant="secondary" size="sm" icon={<Download className="w-4 h-4" />} showChevron={false} onClick={onExportCSV}>
                  CSV
                </Button>
              )}
              {onExportPDF && (
                <Button variant="secondary" size="sm" icon={<FileText className="w-4 h-4" />} showChevron={false} onClick={onExportPDF}>
                  PDF
                </Button>
              )}
            </div>
          </div>
        </Card>
      )}
      {children}
    </div>
  );
}
