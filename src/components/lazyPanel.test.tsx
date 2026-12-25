import { Suspense } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { lazyPanel } from './lazyPanel';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

it('keeps the rest of the page and what was typed when the part cannot load', async () => {
  const Map = lazyPanel<{ jobId: string }>(() =>
    Promise.reject(new TypeError('Failed to fetch dynamically imported module: https://example.test/assets/Map-old.js')), 'job-map');
  const page = (showMap: boolean) => (
    <div>
      <input aria-label="Notes" />
      {showMap && <Suspense fallback="Loading map…"><Map jobId="job-1" /></Suspense>}
    </div>
  );
  const { rerender } = render(page(false));
  fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'north end first' } });
  rerender(page(true));

  expect(await screen.findByRole('heading', { name: 'Reload to open this part' })).toBeInTheDocument();
  expect(screen.getByLabelText('Notes')).toHaveValue('north end first');
  expect(screen.getByRole('alert')).toHaveAttribute('id', 'job-map');
});

it('passes props through when the part loads', async () => {
  const Map = lazyPanel<{ jobId: string }>(() => Promise.resolve({ default: ({ jobId }) => <p>Map for {jobId}</p> }));
  render(<Suspense fallback="Loading map…"><Map jobId="job-1" /></Suspense>);
  expect(await screen.findByText('Map for job-1')).toBeInTheDocument();
});
