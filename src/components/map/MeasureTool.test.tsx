import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import MeasureTool from './MeasureTool';

const { map, mapRef } = vi.hoisted(() => {
  const map = { on: vi.fn(), off: vi.fn() };
  return { map, mapRef: { getMap: () => map } };
});

vi.mock('react-map-gl/maplibre', () => ({
  useMap: () => ({ current: mapRef }),
  Source: ({ children }: { children: ReactNode }) => children,
  Layer: () => null,
}));

it('reports east-west, north-south and diagonal distances at 40°N in feet', () => {
  const onActiveChange = vi.fn();
  render(<MeasureTool disabled={false} onActiveChange={onActiveChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'Measure distance' }));
  expect(onActiveChange).toHaveBeenCalledExactlyOnceWith(true);
  expect(screen.getByRole('status')).toHaveTextContent('Tap two points to measure');
  expect(map.on).toHaveBeenCalledExactlyOnceWith('click', expect.any(Function));
  const [, listener] = map.on.mock.calls[0];
  const tap = (lng: number, lat: number) => act(() => listener({ lngLat: { lng, lat } }));

  // At 40°N, 0.001° spans about 365 ft north-south but only about 280 ft east-west,
  // so a swapped longitude/latitude or a missing latitude correction fails.
  tap(-89, 40);
  expect(screen.getByRole('status')).toHaveTextContent('Tap the second point');
  tap(-88.999, 40);
  expect(screen.getByRole('status')).toHaveTextContent('Distance: 279 ft');

  tap(-88.999, 40);
  expect(screen.getByRole('status')).toHaveTextContent('Tap the second point');
  tap(-88.999, 40.001);
  expect(screen.getByRole('status')).toHaveTextContent('Distance: 365 ft');

  tap(-88.999, 40.001);
  tap(-89, 40);
  expect(screen.getByRole('status')).toHaveTextContent('Distance: 460 ft');

  fireEvent.click(screen.getByRole('button', { name: 'Done measuring' }));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(map.off).toHaveBeenCalledExactlyOnceWith('click', listener);
});
