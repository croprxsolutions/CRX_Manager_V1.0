import { render, screen } from '@testing-library/react';
import { forwardRef, useContext } from 'react';
import type { MapProps, MapRef } from 'react-map-gl/maplibre';
import { expect, it, vi } from 'vitest';
import MapContainer from './MapContainer';
import { MapContainerContext } from './MapContainerContext';

const { removeMap } = vi.hoisted(() => ({ removeMap: vi.fn() }));

vi.mock('./maplibreSetup', () => ({}));
vi.mock('./useMapPicture', () => {
  const picture = {
    mapStyle: { version: 8, sources: {}, layers: [] },
    displayedPicture: null,
    googleAvailable: false,
    notice: null,
    onMapLoad: vi.fn(),
    onError: vi.fn(),
  };
  return { useMapPicture: () => picture };
});

vi.mock('react-map-gl/maplibre', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-map-gl/maplibre')>();
  const Map = actual.default;

  class MapWithoutWebGL {
    constructor(private readonly options: { center: [number, number]; zoom: number }) {}

    on() {}
    getCenter() { return { lng: this.options.center[0], lat: this.options.center[1] }; }
    getZoom() { return this.options.zoom; }
    getBearing() { return 0; }
    getPitch() { return 0; }
    getPadding() { return { left: 0, right: 0, top: 0, bottom: 0 }; }
    isMoving() { return false; }
    remove = removeMap;
  }

  // Keep react-map-gl's real mounting and cleanup. Substitute only its WebGL renderer.
  const mapLib = { Map: MapWithoutWebGL } as unknown as MapProps['mapLib'];
  const MapWithRendererStub = forwardRef<MapRef, MapProps>((props, ref) => (
    <Map {...props} ref={ref} mapLib={mapLib} />
  ));

  return { ...actual, default: MapWithRendererStub };
});

function MapReady() {
  return useContext(MapContainerContext) ? <span>Map ready</span> : null;
}

it('removes a mounted MapLibre map exactly once when the container unmounts', async () => {
  const { unmount } = render(<MapContainer interactive={false}><MapReady /></MapContainer>);
  expect(await screen.findByText('Map ready')).toBeInTheDocument();
  expect(removeMap).not.toHaveBeenCalled();

  unmount();

  expect(removeMap).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Map ready')).not.toBeInTheDocument();
});
