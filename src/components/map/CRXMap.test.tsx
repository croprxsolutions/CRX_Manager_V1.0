import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CRXMap from './CRXMap';

const { jumpTo, once, onMapLoad, picture, styleLoaded } = vi.hoisted(() => ({
  jumpTo: vi.fn(), once: vi.fn(), onMapLoad: vi.fn(), picture: { value: {} as Record<string, unknown> }, styleLoaded: { value: true },
}));
vi.mock('./maplibreSetup', () => ({}));
vi.mock('./useMapPicture', () => ({
  useMapPicture: () => ({ displayedPicture: null, onMapLoad, ...picture.value }),
}));
vi.mock('react-map-gl/maplibre', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  const map = { getMap: () => ({ jumpTo, once, off: vi.fn(), getStyle: () => (styleLoaded.value ? {} : undefined), isStyleLoaded: () => false }) };
  const MockMap = forwardRef<typeof map, { longitude: number; latitude: number; zoom: number }>(
    ({ longitude, latitude, zoom }, ref) => {
      useImperativeHandle(ref, () => map, []);
      return <div data-testid="camera">{longitude},{latitude},{zoom}</div>;
    },
  );
  return { default: MockMap, NavigationControl: () => null };
});

describe('CRXMap camera', () => {
  it('retains the view when the initial center changes and moves for an explicit search target', () => {
    const { rerender } = render(<CRXMap center={[-89, 40]} zoom={15} />);
    expect(screen.getByTestId('camera')).toHaveTextContent('-89,40,15');

    rerender(<CRXMap center={[-93, 43]} />);
    expect(screen.getByTestId('camera')).toHaveTextContent('-89,40,15');
    expect(jumpTo).not.toHaveBeenCalled();

    const searchTarget: { center: [number, number]; zoom: number } = { center: [-92, 41], zoom: 16 };
    rerender(<CRXMap center={[-93, 43]} cameraTarget={searchTarget} />);
    expect(jumpTo).toHaveBeenCalledExactlyOnceWith(searchTarget, { crxSearchMove: true });

    rerender(<CRXMap center={[-94, 44]} cameraTarget={searchTarget} />);
    expect(jumpTo).toHaveBeenCalledTimes(1);
  });
});

describe('CRXMap loading spinner after a picture fallback', () => {
  const fellBack = { mapboxAvailable: true, displayedPicture: 'usda', notice: 'Mapbox picture unavailable — showing USDA' };

  it('clears once the fallback shows and the map style is loaded', () => {
    picture.value = fellBack;
    styleLoaded.value = true;
    render(<CRXMap center={[-89, 40]} />);
    expect(screen.queryByText('Loading map...')).toBeNull();
  });

  it('clears even when a tile is still hanging (isStyleLoaded stays false)', () => {
    picture.value = fellBack;
    styleLoaded.value = true;
    render(<CRXMap center={[-89, 40]} />);
    expect(screen.queryByText('Loading map...')).toBeNull();
  });

  it('reports the map usable after the fallback even with no load event (#2655 Add marker)', () => {
    picture.value = fellBack;
    styleLoaded.value = true;
    const onReadyChange = vi.fn();
    render(<CRXMap center={[-89, 40]} onReadyChange={onReadyChange} />);
    expect(onReadyChange).toHaveBeenLastCalledWith(true);
  });

  it('keeps the spinner when the map itself has not loaded', () => {
    picture.value = fellBack;
    styleLoaded.value = false;
    const onReadyChange = vi.fn();
    render(<CRXMap center={[-89, 40]} onReadyChange={onReadyChange} />);
    expect(onReadyChange).not.toHaveBeenCalledWith(true);
    expect(screen.getByText('Loading map...')).toBeInTheDocument();
  });

  it('clears when the style arrives after the fallback', () => {
    picture.value = fellBack;
    styleLoaded.value = false;
    render(<CRXMap center={[-89, 40]} />);
    const handler = once.mock.calls.at(-1)?.[1] as () => void;
    act(() => handler());
    expect(screen.queryByText('Loading map...')).toBeNull();
  });
});
