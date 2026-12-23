import { useState } from 'react';
import Dropdown from '../components/ui/Dropdown';
import PageHeader from '../components/ui/PageHeader';
import Tabs from '../components/ui/Tabs';
import FieldBlendReport from '../components/reports/FieldBlendReport';
import FieldSeasonAcresReport from '../components/reports/FieldSeasonAcresReport';
import { computeSeason } from '../utils/season';

/** Next season (jobs are booked ahead) back through the last four. */
const seasonChoices = () => Array.from({ length: 6 }, (_, i) => String(computeSeason() + 1 - i));

export default function FieldSeasonReports() {
  const [tab, setTab] = useState('acres');
  const [season, setSeason] = useState(() => computeSeason());
  const seasonPicker = (
    <div className="w-full sm:w-36">
      <Dropdown label="Season" noHelperRow value={String(season)} onChange={(v) => setSeason(Number(v))}
        options={seasonChoices().map((value) => ({ value, label: value }))} />
    </div>
  );
  return (
    <div className="space-y-5">
      <PageHeader large title="Season" accent="Reports" subtitle="Acres sprayed by service and grower, and what went into each field load" />
      <Tabs ariaLabel="Field reports" activeKey={tab} onChange={setTab} tabs={[
        { key: 'acres', label: 'Season acres', content: <FieldSeasonAcresReport season={season} seasonPicker={seasonPicker} /> },
        { key: 'blend', label: 'Blend report', content: <FieldBlendReport season={season} seasonPicker={seasonPicker} /> },
      ]} />
    </div>
  );
}
