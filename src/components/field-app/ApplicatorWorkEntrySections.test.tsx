import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LoadSegmentsSection } from './ApplicatorWorkEntrySections';

it.each([
  ['ready', [{ value: 'load-1', label: 'Load 1' }], 'Pick the tank'],
  ['ready', [], 'No loads available'],
  ['failed', [], 'Load choices unavailable'],
] as const)('the empty tank box tells the crew what is there: %s, %j', (loadsState, options, text) => {
  render(<LoadSegmentsSection segments={[{ choiceKey: '', acres: '' }]} loadOptions={[...options]} loadsState={loadsState} onRetryLoads={vi.fn()} onSegmentChange={vi.fn()} />);
  expect(screen.getByText(text)).toBeInTheDocument();
});
