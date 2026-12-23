import { useState } from 'react';
import Dropdown from '../components/ui/Dropdown';
import PageHeader from '../components/ui/PageHeader';
import FieldBlendReport, { type BlendDates } from '../components/reports/FieldBlendReport';
import { computeSeason } from '../utils/season';

/** Before the first CRX spray job, so no season with records ever drops off the list. */
const FIRST_SEASON = 2023;
/** Next season (jobs are booked ahead) back to the first. */
const seasonChoices = () => Array.from({ length: computeSeason() + 2 - FIRST_SEASON }, (_, i) => String(computeSeason() + 1 - i));

export default function FieldSeasonReports() {
  const [season, setSeason] = useState(() => computeSeason());
  const [dates, setDates] = useState<BlendDates>({ from: null, to: null });
  const seasonPicker = (
    <div className="w-full sm:w-36">
      <Dropdown label="Season" noHelperRow value={String(season)} onChange={(v) => setSeason(Number(v))}
        options={seasonChoices().map((value) => ({ value, label: value }))} />
    </div>
  );
  return (
    <div className="space-y-5">
      <PageHeader large title="Season" accent="Reports" subtitle="What went into each field load, and whose product it was. From and To go by the day a load was mixed or entered, not the day it was sprayed." />
      <FieldBlendReport season={season} seasonPicker={seasonPicker} dates={dates} onDates={setDates} />
    </div>
  );
}
