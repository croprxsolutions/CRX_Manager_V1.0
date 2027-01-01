import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ApplicatorSheetData } from '../lib/applicatorSheetData';

const { readReportFarms } = vi.hoisted(() => ({ readReportFarms: vi.fn() }));
vi.mock('../lib/reportFarms', () => ({ readReportFarms, farmPartOfSheet: (sheet: { job_number: string }, farm: { id: string }) => `${sheet.job_number} for ${farm.id}` }));

import { useReportFarmChoice } from './useReportFarmChoice';

const sheet = (job_number: string) => ({ job_number, fields: [1, 2, 3].map((id) => ({ field_id: String(id), field_name: `Field ${id}` })) } as ApplicatorSheetData);
let choose: ReturnType<typeof useReportFarmChoice>['choose'];
function Page() {
  const report = useReportFarmChoice();
  useEffect(() => { choose = report.choose; }, [report.choose]);
  return report.dialog;
}

beforeEach(() => {
  readReportFarms.mockReset().mockResolvedValue({ shared: true, farms: [
    { id: 'a', name: 'Smith', account_number: '1001' }, { id: 'b', name: 'Smith', account_number: '1002' }, { id: 'c', name: 'Jones', account_number: null },
    { id: 'd', name: 'Hill', account_number: null, fieldIds: new Set(['1', '3']) }, { id: 'e', name: 'Hill', account_number: null, fieldIds: new Set(['2']) },
  ] });
});

it('asks about one report at a time, tells farms of one name apart, and answers each report with its own farm', async () => {
  render(<Page />);
  const answers: unknown[] = [];
  await act(async () => {
    void choose(sheet('J1')).then((answer) => answers.push(answer));
    void choose(sheet('J2')).then((answer) => answers.push(answer));
  });
  expect(screen.getByText(/^Job J1 covers/)).toBeInTheDocument();
  for (const name of ['Jones', 'Hill: Field 1, Field 3', 'Hill: Field 2']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Smith (1002)' })); });
  expect(answers).toEqual(['J1 for b']);
  expect(screen.getByText(/^Job J2 covers/)).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })); });
  expect(answers).toEqual(['J1 for b', null]);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('answers every waiting report with nothing when the page is left', async () => {
  const { unmount } = render(<Page />);
  const answers: unknown[] = [];
  await act(async () => {
    void choose(sheet('J1')).then((answer) => answers.push(answer));
    void choose(sheet('J2')).then((answer) => answers.push(answer));
  });
  await act(async () => { unmount(); });
  expect(answers).toEqual([null, null]);
});

it('does not ask about a job of one farm, and passes a failed read on', async () => {
  render(<Page />);
  const one = sheet('J3');
  readReportFarms.mockResolvedValueOnce({ shared: false, farms: [] });
  await act(async () => { expect(await choose(one)).toBe(one); });
  readReportFarms.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { await expect(choose(one)).rejects.toThrow('offline'); });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
