import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_PICTURE_STORAGE_KEY } from './mapPreferences';
import { MAPBOX_PICTURE_LAYER_ID, mapboxTileTemplate, USDA_PICTURE_LAYER_ID } from './mapPicture';
import { useMapPicture } from './useMapPicture';

function fakeMap(token: string) {
  const container = document.createElement('div');
  const sourceData: Array<(data: unknown) => void> = [];
  const source = {
    tiles: [mapboxTileTemplate('satellite', token)],
    setTiles: vi.fn(),
  };
  return {
    source,
    container,
    // The map reporting one loaded Mapbox picture tile.
    deliverTile: () => sourceData.forEach((handler) => handler({ sourceId: 'crx-mapbox-picture', tile: {} })),
    map: {
      getLayer: vi.fn((id: string) => id),
      getSource: vi.fn(() => source),
      isStyleLoaded: vi.fn(() => true),
      isSourceLoaded: vi.fn(() => false),
      setLayoutProperty: vi.fn(),
      once: vi.fn(),
      on: vi.fn((event: string, handler: (data: unknown) => void) => {
        if (event === 'sourcedata') sourceData.push(handler);
      }),
      getContainer: vi.fn(() => container),
      getCenter: vi.fn(() => ({ lng: -89.5, lat: 40.25 })),
      getZoom: vi.fn(() => 14),
    },
  };
}

describe('useMapPicture', () => {
  it('falls back on network failures without a status', () => {
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
    act(() => { for (let i = 0; i < 3; i++) result.current.onError({ sourceId: 'crx-mapbox-picture', error: {} }); });
    expect(result.current.displayedPicture).toBe('usda');
  });

  it('keeps Satellite through patchy-signal errors once a tile has arrived', () => {
    const { map, deliverTile } = fakeMap('pk.test');
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
    act(() => result.current.onMapLoad(map as never));
    act(() => deliverTile());
    act(() => { for (let i = 0; i < 3; i++) result.current.onError({ sourceId: 'crx-mapbox-picture', error: { status: 0 } }); });
    expect(result.current.displayedPicture).toBe('satellite');
    act(() => { for (let i = 0; i < 3; i++) result.current.onError({ sourceId: 'crx-mapbox-picture', error: { status: 401 } }); });
    expect(result.current.displayedPicture).toBe('usda');
  });

  it('waits while the tab is hidden instead of falling back', () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
      act(() => vi.advanceTimersByTime(60_000));
      expect(result.current.displayedPicture).toBe('satellite');
      act(() => vi.advanceTimersByTime(11_000));
      hidden.mockReturnValue(false);
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      act(() => vi.advanceTimersByTime(11_000));
      expect(result.current.displayedPicture).toBe('satellite');
      act(() => vi.advanceTimersByTime(1_000));
      expect(result.current.displayedPicture).toBe('usda');
    } finally { hidden.mockRestore(); vi.useRealTimers(); }
  });

  it('falls back when the initial map never loads', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
      act(() => vi.advanceTimersByTime(12_000));
      expect(result.current.displayedPicture).toBe('usda');
    } finally { vi.useRealTimers(); }
  });

  it('keeps Mapbox once the map has loaded, and gives the feedback link the position at click time', () => {
    vi.useFakeTimers();
    try {
      const { map, container, deliverTile } = fakeMap('pk.test');
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
      act(() => result.current.onMapLoad(map as never));
      act(() => deliverTile());
      act(() => vi.advanceTimersByTime(60_000));
      expect(result.current.displayedPicture).toBe('satellite');
      container.innerHTML = '<a class="crx-mapbox-feedback" href="https://apps.mapbox.com/feedback/">Improve this map</a>';
      const link = container.querySelector('a')!;
      link.addEventListener('click', (event) => event.preventDefault());
      link.click();
      expect(link.href).toBe('https://apps.mapbox.com/feedback/#/-89.5/40.25/14');
      map.getCenter.mockReturnValue({ lng: -90, lat: 41 });
      link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 1 }));
      expect(link.href).toBe('https://apps.mapbox.com/feedback/#/-90/41/14');
    } finally { vi.useRealTimers(); }
  });

  it('falls back when a Mapbox picture chosen after load never settles', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test', baseLayer: 'usda' }));
      act(() => result.current.onMapLoad(fakeMap('pk.test').map as never));
      act(() => result.current.selectPicture('roads'));
      act(() => vi.advanceTimersByTime(11_000));
      expect(result.current.displayedPicture).toBe('roads');
      act(() => vi.advanceTimersByTime(1_000));
      expect(result.current.displayedPicture).toBe('usda');
      expect(result.current.notice).toBe('Mapbox picture unavailable — showing USDA');
    } finally { vi.useRealTimers(); }
  });

  it('keeps a Mapbox picture whose tiles came back from cache with no new tile event', () => {
    vi.useFakeTimers();
    try {
      const { map, deliverTile } = fakeMap('pk.test');
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
      act(() => result.current.onMapLoad(map as never));
      act(() => deliverTile());
      act(() => result.current.selectPicture('usda'));
      map.isSourceLoaded.mockReturnValue(true);
      act(() => result.current.selectPicture('satellite'));
      act(() => vi.advanceTimersByTime(60_000));
      expect(result.current.displayedPicture).toBe('satellite');
      expect(result.current.notice).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('falls back when every Mapbox tile failed fast, even though the source reports loaded', () => {
    vi.useFakeTimers();
    try {
      const { map } = fakeMap('pk.test');
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
      act(() => result.current.onMapLoad(map as never));
      // MapLibre counts errored tiles as finished, so isSourceLoaded is true with no tile shown.
      map.isSourceLoaded.mockReturnValue(true);
      act(() => {
        result.current.onError({ sourceId: 'crx-mapbox-picture', error: { status: 401 } });
        result.current.onError({ sourceId: 'crx-mapbox-picture', error: { status: 401 } });
      });
      act(() => vi.advanceTimersByTime(12_000));
      expect(result.current.displayedPicture).toBe('usda');
      expect(result.current.notice).toBe('Mapbox picture unavailable — showing USDA');
    } finally { vi.useRealTimers(); }
  });

  it('falls back from USDA to Mapbox once and does not loop', () => {
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test', baseLayer: 'usda' }));
    const fail = (sourceId: string) => { for (let i = 0; i < 3; i++) result.current.onError({ sourceId, error: { status: 503 } }); };
    act(() => fail('crx-usda-picture'));
    expect(result.current.displayedPicture).toBe('satellite');
    expect(result.current.notice).toBe('USDA aerial unavailable — showing Mapbox');
    act(() => fail('crx-mapbox-picture'));
    expect(result.current.notice).toBe('USDA aerial unavailable — field outlines remain visible');
    expect(result.current.displayedPicture).toBe('usda');
  });
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('shows USDA without changing the saved choice when no Mapbox token exists', () => {
    window.localStorage.setItem(MAP_PICTURE_STORAGE_KEY, 'roads');
    const { result } = renderHook(() => useMapPicture({ token: '' }));

    expect(result.current.displayedPicture).toBe('usda');
    expect(result.current.notice).toBe('Mapbox picture unavailable — showing USDA');
    expect(result.current.mapboxAvailable).toBe(false);
    act(() => result.current.selectPicture('roads'));
    expect(window.localStorage.getItem(MAP_PICTURE_STORAGE_KEY)).toBe('roads');
    expect(result.current.displayedPicture).toBe('usda');
  });

  it('falls back after three Mapbox HTTP errors without saving the fallback', () => {
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    const { map } = fakeMap(token);
    act(() => result.current.onMapLoad(map as never));
    const mapboxError = { sourceId: 'crx-mapbox-picture', error: { status: 401 } };

    act(() => {
      result.current.onError(mapboxError);
      result.current.onError(mapboxError);
      result.current.onError(mapboxError);
    });

    expect(result.current.displayedPicture).toBe('usda');
    expect(result.current.notice).toBe('Mapbox picture unavailable — showing USDA');
    expect(window.localStorage.getItem(MAP_PICTURE_STORAGE_KEY)).toBeNull();
    expect(map.setLayoutProperty).toHaveBeenLastCalledWith(USDA_PICTURE_LAYER_ID, 'visibility', 'visible');
    expect(map.setLayoutProperty).toHaveBeenCalledWith(MAPBOX_PICTURE_LAYER_ID, 'visibility', 'none');
  });

  it('falls back on Mapbox errors that arrive before the map load event', () => {
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    const mapboxError = { sourceId: 'crx-mapbox-picture', error: { status: 401 } };
    act(() => {
      result.current.onError(mapboxError);
      result.current.onError(mapboxError);
      result.current.onError(mapboxError);
    });
    expect(result.current.displayedPicture).toBe('usda');
  });

  it('still falls back when Mapbox starts failing long after load', () => {
    vi.useFakeTimers();
    try {
      const token = 'pk.test-not-a-real-token';
      const { result } = renderHook(() => useMapPicture({ token }));
      const { map, deliverTile } = fakeMap(token);
      act(() => result.current.onMapLoad(map as never));
      act(() => deliverTile());
      vi.advanceTimersByTime(60_000);
      const mapboxError = { sourceId: 'crx-mapbox-picture', error: { status: 503 } };
      act(() => {
        result.current.onError(mapboxError);
        result.current.onError(mapboxError);
        result.current.onError(mapboxError);
      });
      expect(result.current.displayedPicture).toBe('usda');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores late errors from the picture that is no longer shown', () => {
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    act(() => result.current.onMapLoad(fakeMap(token).map as never));
    act(() => result.current.onError({ sourceId: 'crx-usda-picture', error: { status: 404 } }));
    expect(result.current.notice).toBeNull();

    act(() => result.current.selectPicture('usda'));
    const mapboxError = { sourceId: 'crx-mapbox-picture', error: { status: 401 } };
    act(() => {
      result.current.onError(mapboxError);
      result.current.onError(mapboxError);
      result.current.onError(mapboxError);
    });
    expect(result.current.notice).toBeNull();
    expect(result.current.displayedPicture).toBe('usda');
  });

  it('shows the USDA notice only after 3 USDA tile errors', () => {
    const { result } = renderHook(() => useMapPicture({ token: '', baseLayer: 'usda' }));
    const usdaError = { sourceId: 'crx-usda-picture', error: { status: 503 } };
    act(() => result.current.onError(usdaError));
    expect(result.current.notice).toBeNull();
    act(() => {
      result.current.onError(usdaError);
      result.current.onError(usdaError);
    });
    expect(result.current.notice).not.toBeNull();
  });

  it('ignores Mapbox errors arriving in the same tick as a switch to USDA', () => {
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    act(() => result.current.onMapLoad(fakeMap(token).map as never));
    const mapboxError = { sourceId: 'crx-mapbox-picture', error: { status: 401 } };
    act(() => {
      result.current.selectPicture('usda');
      result.current.onError(mapboxError);
      result.current.onError(mapboxError);
      result.current.onError(mapboxError);
    });
    expect(result.current.notice).toBeNull();
  });

  it('ignores late errors from a Mapbox style the user switched away from', () => {
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    act(() => result.current.onMapLoad(fakeMap(token).map as never));
    act(() => result.current.selectPicture('roads'));
    const oldStyleError = {
      sourceId: 'crx-mapbox-picture',
      error: { status: 503, url: 'https://api.mapbox.com/styles/v1/mapbox/satellite-streets-v12/tiles/512/1/1/1@2x' },
    };
    act(() => {
      result.current.onError(oldStyleError);
      result.current.onError(oldStyleError);
      result.current.onError(oldStyleError);
    });
    expect(result.current.displayedPicture).toBe('roads');
  });

  it('applies a picture chosen before the style is ready once the style arrives', () => {
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    const { map } = fakeMap(token);
    let styleReady = false;
    let onStyle: (() => void) | undefined;
    map.getLayer = vi.fn((id: string) => (styleReady ? id : undefined)) as never;
    const mapWithOnce = { ...map, once: vi.fn((_event: string, callback: () => void) => { onStyle = callback; }) };
    act(() => result.current.onMapLoad(mapWithOnce as never));
    act(() => result.current.selectPicture('usda'));
    expect(map.setLayoutProperty).not.toHaveBeenCalled();

    styleReady = true;
    act(() => onStyle?.());
    expect(map.setLayoutProperty).toHaveBeenCalledWith(USDA_PICTURE_LAYER_ID, 'visibility', 'visible');
  });

  it('saves an explicit picture choice and swaps Mapbox styles in the same source', () => {
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    const { map, source } = fakeMap(token);
    act(() => result.current.onMapLoad(map as never));
    act(() => result.current.selectPicture('roads'));

    expect(window.localStorage.getItem(MAP_PICTURE_STORAGE_KEY)).toBe('roads');
    expect(source.setTiles).toHaveBeenCalledWith([mapboxTileTemplate('roads', token)]);
    expect(result.current.displayedPicture).toBe('roads');
  });
});
