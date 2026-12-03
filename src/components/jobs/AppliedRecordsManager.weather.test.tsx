import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CapturedWeather } from '../../lib/weatherCapture';
import AppliedRecordsManager from './AppliedRecordsManager';

const { fetchWeather, toast } = vi.hoisted(() => ({ fetchWeather: vi.fn(), toast: vi.fn() }));

vi.mock('../../lib/weatherCapture', () => ({ fetchWeatherForDateTime: fetchWeather }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('./GroundCrewsManager', () => ({ default: () => null }));
vi.mock('../../lib/db', () => ({
  supabase: {
    from: (table: string) => {
      const rows = table === 'job_applied_records' ? [
        { id: 'first', application_date: '2026-12-01', start_weather_time: '10:00:00', notes: 'First pass', applied_acres: 10 },
        { id: 'second', application_date: '2026-12-01', start_weather_time: '10:00:00', notes: 'Second pass', applied_acres: 10 },
      ] : [];
      const reply = Promise.resolve({ data: rows, error: null });
      const query = { select: () => query, eq: () => query, order: () => query, then: reply.then.bind(reply) };
      return query;
    },
  },
}));

const readings = { temperature_f: 72, wind_speed_mph: 4, wind_direction: 'N', humidity_pct: 35 };

function weatherReply() {
  let finish!: (value: CapturedWeather | null) => void;
  fetchWeather.mockReturnValueOnce(new Promise<CapturedWeather | null>((resolve) => { finish = resolve; }));
  return (value: CapturedWeather | null) => act(async () => finish(value));
}

function startLookup() {
  fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Get Weather' })[0]);
}

async function editRecord(index = 0) {
  fireEvent.click((await screen.findAllByRole('button', { name: 'Edit entry' }))[index]);
}

describe('Applied Records weather lookup', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    await act(async () => {
      render(<AppliedRecordsManager jobId="job-1" applicators={[]} vehicles={[]} jobVehicleId={null}
        jobFields={[]} totalAcres={40} fieldCentroid={{ lat: 40, lng: -89 }} canEdit performedBy={null} />);
    });
  });

  it.each([0, 1])('ignores the old form reply when opening record %s with the same date and time', async (index) => {
    await editRecord();
    const finish = weatherReply();
    startLookup();
    expect(fetchWeather).toHaveBeenCalledWith(40, -89, '2026-12-01', '10:00');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await editRecord(index);
    await finish(readings);

    expect(screen.getByLabelText('Start temperature')).toHaveValue(null);
    expect(toast).not.toHaveBeenCalled();
  });

  it.each([
    [/Application Date/, '2026-12-02'],
    [/Start weather time/, '11:00'],
  ])('ignores the reply after changing %s and still accepts a fresh lookup', async (label, value) => {
    await editRecord();
    const finish = weatherReply();
    startLookup();
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    await finish(readings);

    expect(screen.getByLabelText('Start temperature')).toHaveValue(null);
    expect(toast).not.toHaveBeenCalled();

    const finishFresh = weatherReply();
    startLookup();
    await finishFresh(readings);
    expect(screen.getByLabelText('Start temperature')).toHaveValue(72);
    expect(toast).toHaveBeenCalledWith('success', expect.stringContaining('Weather filled'));
  });

  it('keeps a manually entered reading when the same weather set replies late', async () => {
    await editRecord();
    const finish = weatherReply();
    startLookup();
    const temperature = screen.getByLabelText('Start temperature');
    fireEvent.change(temperature, { target: { value: '81' } });
    await finish(readings);

    expect(temperature).toHaveValue(81);
    expect(toast).not.toHaveBeenCalled();
  });
});
