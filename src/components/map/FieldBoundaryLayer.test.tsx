import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import FieldBoundaryLayer from './FieldBoundaryLayer';

const { map } = vi.hoisted(() => {
  const canvas = { style: { cursor: '' } };
  return {
    map: {
      on: vi.fn(),
      off: vi.fn(),
      getCanvas: () => canvas,
      getContainer: () => ({ clientWidth: 0, clientHeight: 0 }),
      queryRenderedFeatures: vi.fn(),
    },
  };
});

vi.mock('react-map-gl/maplibre', () => ({
  useMap: () => ({ current: map }),
  Source: ({ id, data, children }: { id: string; data: unknown; children: ReactNode }) => (
    <div data-testid={id} data-geojson={JSON.stringify(data)}>{children}</div>
  ),
  Layer: ({ id, type }: { id: string; type: string }) => <div data-testid={id} data-layer-type={type} />,
  Marker: ({ children }: { children: ReactNode }) => children,
}));

const westRing = [[-90, 40], [-89.99, 40], [-89.99, 40.01], [-90, 40.01], [-90, 40]];
const eastRing = [[-89, 40], [-88.99, 40], [-88.99, 40.01], [-89, 40.01], [-89, 40]];
const polygon = { type: 'Polygon', coordinates: [westRing] };
const multipolygon = { type: 'MultiPolygon', coordinates: [[westRing], [eastRing]] };
const fillLayer = 'field-boundaries-fill';
const outlineLayer = 'field-boundaries-outline';

function field(id: string, boundary_geojson: string | null) {
  return { id, field_name: id, boundary_geojson, crop_type: null, total_acres: 10 };
}

function boundaryData() {
  return JSON.parse(screen.getByTestId('field-boundaries').getAttribute('data-geojson') ?? 'null');
}

function emitMapEvent(event: string, point = { x: 20, y: 40 }) {
  const listener = map.on.mock.calls.find(([name, layer]) => name === event && layer === fillLayer)?.[2];
  expect(listener).toBeTypeOf('function');
  act(() => listener({ point }));
}

afterEach(() => {
  vi.resetAllMocks();
  map.getCanvas().style.cursor = '';
});

it('passes Polygon and MultiPolygon boundaries to one fill layer and one outline layer', () => {
  render(<FieldBoundaryLayer fields={[
    field('single', JSON.stringify(polygon)),
    field('split', JSON.stringify(multipolygon)),
  ]} />);

  expect(boundaryData()).toMatchObject({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { id: 'single' }, geometry: polygon },
      { type: 'Feature', properties: { id: 'split' }, geometry: multipolygon },
    ],
  });
  expect(screen.getByTestId(fillLayer)).toHaveAttribute('data-layer-type', 'fill');
  expect(screen.getByTestId(outlineLayer)).toHaveAttribute('data-layer-type', 'line');
});

it('skips missing boundaries and malformed JSON while keeping valid boundaries', () => {
  render(<FieldBoundaryLayer fields={[
    field('missing', null), field('broken-json', '{'), field('valid', JSON.stringify(polygon)),
  ]} />);

  expect(boundaryData().features).toMatchObject([{ properties: { id: 'valid' }, geometry: polygon }]);
});

it('skips a Polygon with no rings', () => {
  render(<FieldBoundaryLayer fields={[
    field('empty-polygon', '{"type":"Polygon","coordinates":[]}'),
    field('empty-ring', '{"type":"Polygon","coordinates":[[]]}'),
    field('empty-multipolygon', '{"type":"MultiPolygon","coordinates":[[[]]]}'),
  ]} />);

  expect(boundaryData().features).toEqual([]);
});

it('skips a stored JSON null even when boundary labels are enabled', () => {
  render(<FieldBoundaryLayer fields={[field('encoded-null', 'null')]} />);

  expect(boundaryData().features).toEqual([]);
});

it('sends the clicked and hovered field IDs and clears hover on mouse leave', () => {
  const onFieldClick = vi.fn();
  const onFieldHover = vi.fn();
  const { unmount } = render(<FieldBoundaryLayer
    fields={[field('west', JSON.stringify(polygon)), field('east', JSON.stringify(multipolygon))]}
    onFieldClick={onFieldClick}
    onFieldHover={onFieldHover}
  />);
  map.queryRenderedFeatures
    .mockReturnValueOnce([{ properties: { id: 'west' } }])
    .mockReturnValueOnce([{ properties: { id: 'east' } }]);

  emitMapEvent('click', { x: 20, y: 40 });
  emitMapEvent('mousemove', { x: 80, y: 40 });
  expect(onFieldClick).toHaveBeenCalledExactlyOnceWith('west');
  expect(onFieldHover).toHaveBeenCalledExactlyOnceWith('east');
  expect(map.queryRenderedFeatures.mock.calls).toEqual([
    [{ x: 20, y: 40 }, { layers: [fillLayer] }],
    [{ x: 80, y: 40 }, { layers: [fillLayer] }],
  ]);
  expect(map.getCanvas().style.cursor).toBe('pointer');

  emitMapEvent('mouseleave');
  expect(onFieldHover.mock.calls).toEqual([['east'], [null]]);
  expect(map.getCanvas().style.cursor).toBe('');

  unmount();
  expect(map.off.mock.calls).toEqual(map.on.mock.calls);
});

it('updates the source and keeps a single source, fill and outline on rerender', () => {
  const { rerender } = render(<FieldBoundaryLayer fields={[field('old', JSON.stringify(polygon))]} />);
  const source = screen.getByTestId('field-boundaries');
  const fill = screen.getByTestId(fillLayer);
  const outline = screen.getByTestId(outlineLayer);

  rerender(<FieldBoundaryLayer fields={[field('new', JSON.stringify(multipolygon))]} />);

  expect(screen.getAllByTestId('field-boundaries')).toHaveLength(1);
  expect(screen.getByTestId('field-boundaries')).toBe(source);
  expect(screen.getAllByTestId(fillLayer)).toHaveLength(1);
  expect(screen.getByTestId(fillLayer)).toBe(fill);
  expect(screen.getAllByTestId(outlineLayer)).toHaveLength(1);
  expect(screen.getByTestId(outlineLayer)).toBe(outline);
  expect(boundaryData().features).toMatchObject([{ properties: { id: 'new' }, geometry: multipolygon }]);
});
