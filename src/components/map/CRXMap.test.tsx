import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CRXMap from './CRXMap';

const { jumpTo, onMapLoad } = vi.hoisted(() => ({ jumpTo: vi.fn(), onMapLoad: vi.fn() }));
vi.mock('./maplibreSetup', () => ({}));
vi.mock('./useMapPicture', () => ({
  useMapPicture: () => ({ displayedPicture: null, onMapLoad }),
}));
vi.mock('react-map-gl/maplibre', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  const map = { getMap: () => ({ jumpTo }) };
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
