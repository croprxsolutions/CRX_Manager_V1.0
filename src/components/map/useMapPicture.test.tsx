import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_PICTURE_STORAGE_KEY } from './mapPreferences';
import { GOOGLE_PICTURE_SOURCE_ID, MAPBOX_PICTURE_LAYER_ID, MAPBOX_PICTURE_SOURCE_ID, mapboxTileTemplate, nextMapPicture, pictureProvider, USDA_PICTURE_LAYER_ID, USDA_PICTURE_SOURCE_ID, type PictureProvider } from './mapPicture';
import { GoogleTileRequestError } from './googleTileSession';
import { useMapPicture } from './useMapPicture';

function fakeMap(token: string) {
  const source = {
    tiles: [mapboxTileTemplate('satellite', token)],
    setTiles: vi.fn(),
  };
  return {
    source,
    map: {
      getLayer: vi.fn((id: string) => id),
      getSource: vi.fn(() => source),
      isStyleLoaded: vi.fn(() => true),
      on: vi.fn<(name: string, listener: (event: { sourceId: string; tile: { state: string } }) => void) => void>(),
      off: vi.fn(),
      setLayoutProperty: vi.fn(),
    },
  };
}

describe('useMapPicture', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([0, 503])('uses opaque Google imagery and falls back after USDA request errors (%i)', async (usdaStatus) => {
    const token = 'synthetic-mapbox';
    const fetchMock = vi.fn((url: URL, _init?: RequestInit) => Promise.resolve(url.pathname.endsWith('createSession')
      ? Response.json({ session: 'opaque-for-google', expiry: String(Math.floor(Date.now() / 1000) + 600), tileWidth: 256, tileHeight: 256 })
      : Response.json({ copyright: 'Viewport credit', maxZoomRects: [{ north: 90, south: -90, east: 180, west: -180, maxZoom: 19 }] })));
    vi.stubGlobal('fetch', fetchMock);
    const { map, source } = fakeMap(token);
    const positionedMap = {
      ...map,
      getLayer: vi.fn((id: string) => id === 'crx-google-picture-layer' ? undefined : id),
      getSource: vi.fn((id: string) => id === MAPBOX_PICTURE_SOURCE_ID ? source : undefined),
      getBounds: () => ({ getNorth: () => 43, getSouth: () => 42, getEast: () => -92, getWest: () => -93 }),
      getZoom: vi.fn(() => 11),
      addSource: vi.fn<(id: string, options: { tiles: string[] }) => void>(),
      removeSource: vi.fn(),
      addLayer: vi.fn(),
      setStyle: vi.fn(),
    };
    const { result } = renderHook(() => useMapPicture({ token, googleToken: `synthetic-google-picture-${usdaStatus}` }));
    const style = result.current.mapStyle;
    act(() => result.current.onMapLoad(positionedMap as never));
    await waitFor(() => expect(result.current.displayedPicture).toBe('google'));
    expect(window.localStorage.getItem(MAP_PICTURE_STORAGE_KEY)).toBeNull();
    expect(result.current.googleCredit).toBe('Viewport credit');
    expect((fetchMock.mock.calls[1][0] as URL).searchParams.get('zoom')).toBe('12');
    positionedMap.getZoom.mockReturnValue(16);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const settledCamera = positionedMap.on.mock.calls.find(([event]) => event === 'moveend')?.[1];
    expect(settledCamera).toBeDefined();
    act(() => settledCamera?.({ sourceId: '', tile: { state: 'loaded' } }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url.searchParams.get('zoom') === '17')).toHaveLength(2));
    expect(result.current.displayedPicture).toBe('google');
    positionedMap.getZoom.mockReturnValue(17);
    fetchMock.mockRejectedValueOnce(new TypeError('Synthetic connection loss'));
    act(() => settledCamera?.({ sourceId: '', tile: { state: 'loaded' } }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url.searchParams.get('zoom') === '18')).toHaveLength(2));
    expect(result.current.displayedPicture).toBe('google');
    fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new TypeError('Synthetic request cancelled')), { once: true });
    }));
    const move = () => settledCamera?.({ sourceId: '', tile: { state: 'loaded' } });
    positionedMap.getZoom.mockReturnValue(18);
    act(move);
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.searchParams.get('zoom') === '19')).toBe(true));
    const staleSignal = fetchMock.mock.lastCall?.[1]?.signal;
    const resize = positionedMap.on.mock.calls.find(([event]) => event === 'resize')?.[1];
    positionedMap.getZoom.mockReturnValue(19);
    act(() => {
      for (let index = 0; index < 5; index++) resize?.({ sourceId: '', tile: { state: 'loaded' } });
    });
    expect(staleSignal?.aborted).toBe(true);
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url.searchParams.get('zoom') === '20')).toHaveLength(1));
    expect(result.current.displayedPicture).toBe('google');
    expect(positionedMap.addLayer).toHaveBeenCalledWith(expect.objectContaining({ source: GOOGLE_PICTURE_SOURCE_ID }), USDA_PICTURE_LAYER_ID);
    const [id, { tiles }] = positionedMap.addSource.mock.calls[0];
    expect(id).toBe(GOOGLE_PICTURE_SOURCE_ID);
    const match = /^crx-google-tile:\/\/imagery\/(\d+)\/\{z\}\/\{x\}\/\{y\}$/.exec(tiles[0]);
    expect(match).not.toBeNull();
    const event = { sourceId: GOOGLE_PICTURE_SOURCE_ID, error: new GoogleTileRequestError(429, false, Number(match?.[1])) };
    act(() => {
      result.current.onError(event);
      result.current.onError(event);
      result.current.onError(event);
    });
    expect(result.current.displayedPicture).toBe('usda');
    expect(result.current.googleCredit).toBeNull();
    expect(window.localStorage.getItem(MAP_PICTURE_STORAGE_KEY)).toBeNull();
    expect(result.current.mapStyle).toBe(style);
    expect(positionedMap.setStyle).not.toHaveBeenCalled();
    act(() => {
      for (let index = 0; index < 3; index++) result.current.onError({ sourceId: USDA_PICTURE_SOURCE_ID });
    });
    expect(result.current.displayedPicture).toBe('usda');
    act(() => {
      for (let index = 0; index < 3; index++) result.current.onError({ sourceId: USDA_PICTURE_SOURCE_ID, error: { status: usdaStatus } });
    });
    expect(result.current.displayedPicture).toBe('satellite');
    act(() => {
      for (let index = 0; index < 3; index++) result.current.onError({ sourceId: MAPBOX_PICTURE_SOURCE_ID, error: { status: 503 } });
    });
    expect(result.current.displayedPicture).toBeNull();
    expect(positionedMap.setLayoutProperty).toHaveBeenCalledWith(USDA_PICTURE_LAYER_ID, 'visibility', 'none');
    expect(positionedMap.setLayoutProperty).toHaveBeenCalledWith(MAPBOX_PICTURE_LAYER_ID, 'visibility', 'none');
    expect(result.current.mapStyle).toBe(style);
    expect(window.localStorage.getItem(MAP_PICTURE_STORAGE_KEY)).toBeNull();

    expect(result.current.retryGoogle).toBeDefined();
    act(() => result.current.retryGoogle?.());
    await waitFor(() => expect(result.current.displayedPicture).toBe('google'));
    expect(fetchMock.mock.calls.filter(([url]) => url.pathname.endsWith('createSession'))).toHaveLength(1);
    expect(result.current.retryGoogle).toBeUndefined();
    expect(result.current.mapStyle).toBe(style);

    act(() => { for (let index = 0; index < 3; index++) result.current.onError(event); });
    expect(result.current.displayedPicture).toBe('usda');
    act(() => result.current.selectPicture('satellite'));
    positionedMap.getSource.mockReturnValueOnce(source);
    act(() => result.current.selectPicture('google'));
    expect(positionedMap.removeSource).toHaveBeenCalledWith(GOOGLE_PICTURE_SOURCE_ID);
    await waitFor(() => expect(result.current.displayedPicture).toBe('google'));
    expect(fetchMock.mock.calls.filter(([url]) => url.pathname.endsWith('createSession'))).toHaveLength(1);
  });

  it('keeps the browser preference when Google is configured', () => {
    window.localStorage.setItem(MAP_PICTURE_STORAGE_KEY, 'roads');
    const { result } = renderHook(() => useMapPicture({ token: 'synthetic-mapbox', googleToken: 'synthetic-google' }));
    expect(result.current.displayedPicture).toBe('roads');
  });

  it('announces that saved Google imagery is unavailable and keeps the approved USDA fallback order', () => {
    window.localStorage.setItem(MAP_PICTURE_STORAGE_KEY, 'google');
    const { result } = renderHook(() => useMapPicture({ token: 'synthetic-mapbox' }));
    expect(result.current.displayedPicture).toBe('usda');
    expect(result.current.notice).toBe('Google picture unavailable — showing USDA');
    expect(window.localStorage.getItem(MAP_PICTURE_STORAGE_KEY)).toBe('google');
  });

  it.each([
    ['google', ['google', 'usda', 'satellite']],
    ['usda', ['usda', 'satellite', 'google']],
    ['roads', ['roads', 'usda', 'google']],
  ] as const)('attempts each provider once from %s', (choice, order) => {
    const failed = new Set<PictureProvider>();
    for (const picture of order) {
      expect(nextMapPicture(choice, failed, true, true)).toBe(picture);
      failed.add(pictureProvider(picture));
    }
    expect(nextMapPicture(choice, failed, true, true)).toBeNull();
  });

  it.each(['satellite', 'usda'] as const)('keeps a slow first %s picture selected until a provider reports errors', (baseLayer) => {
    vi.useFakeTimers();
    const token = 'synthetic-slow-picture';
    const { map } = fakeMap(token);
    const { result } = renderHook(() => useMapPicture({ token, baseLayer }));
    const style = result.current.mapStyle;
    act(() => result.current.onMapLoad(map as never));
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.displayedPicture).toBe(baseLayer);
    expect(result.current.notice).toBeNull();
    expect(result.current.mapStyle).toBe(style);
  });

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
      const { map } = fakeMap(token);
      act(() => result.current.onMapLoad(map as never));
      act(() => vi.advanceTimersByTime(60_000));
      expect(result.current.displayedPicture).toBe('satellite');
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

  it('keeps the current USDA picture and shows a notice after 3 errors without Google', () => {
    const { result } = renderHook(() => useMapPicture({ token: 'synthetic-mapbox', baseLayer: 'usda' }));
    const usdaError = { sourceId: 'crx-usda-picture', error: { status: 503 } };
    act(() => result.current.onError(usdaError));
    expect(result.current.notice).toBeNull();
    act(() => {
      result.current.onError(usdaError);
      result.current.onError(usdaError);
    });
    expect(result.current.notice).toBe('USDA aerial unavailable — field outlines remain visible');
    expect(result.current.displayedPicture).toBe('usda');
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
