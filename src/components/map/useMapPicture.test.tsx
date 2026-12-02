import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_PICTURE_STORAGE_KEY } from './mapPreferences';
import { GOOGLE_PICTURE_SOURCE_ID, MAPBOX_PICTURE_LAYER_ID, MAPBOX_PICTURE_SOURCE_ID, mapboxTileTemplate, nextMapPicture, pictureProvider, USDA_PICTURE_LAYER_ID, USDA_PICTURE_SOURCE_ID, type PictureProvider } from './mapPicture';
import { GoogleTileRequestError } from './googleTileSession';
import { useMapPicture } from './useMapPicture';

function fakeMap(token: string) {
  const container = document.createElement('div');
  const sourceData: Array<(data: unknown) => void> = [];
  const sourceLoading: Array<(data: unknown) => void> = [];
  const source = {
    tiles: [mapboxTileTemplate('satellite', token)],
    setTiles: vi.fn((tiles: string[]) => { source.tiles = tiles; }),
  };
  const renderableTiles = vi.fn<() => string[]>(() => []);
  return {
    source,
    container,
    renderableTiles,
    // The map reporting one loaded Mapbox picture tile.
    deliverTile: (sourceId = MAPBOX_PICTURE_SOURCE_ID, key = 'mapbox-tile') => sourceData.forEach((handler) => handler({ sourceId, tile: { state: 'loaded', tileID: { key } } })),
    loadMapboxTile: () => sourceLoading.forEach((handler) => handler({ sourceId: MAPBOX_PICTURE_SOURCE_ID, tile: { state: 'loading' } })),
    deliverUsdaTile: (state = 'loaded', key = 'usda-tile') => sourceData.forEach((handler) => handler({ sourceId: USDA_PICTURE_SOURCE_ID, tile: { state, tileID: { key } } })),
    loadUsdaTile: () => sourceLoading.forEach((handler) => handler({ sourceId: USDA_PICTURE_SOURCE_ID, tile: { state: 'loading' } })),
    map: {
      style: { tileManagers: { [MAPBOX_PICTURE_SOURCE_ID]: { getRenderableIds: renderableTiles } } },
      getLayer: vi.fn((id: string) => id),
      getSource: vi.fn(() => source),
      isStyleLoaded: vi.fn(() => true),
      isSourceLoaded: vi.fn(() => false),
      on: vi.fn((event: string, handler: (data: { sourceId: string; tile: { state: string } }) => void) => {
        if (event === 'sourcedata') sourceData.push(handler as (data: unknown) => void);
        if (event === 'sourcedataloading') sourceLoading.push(handler as (data: unknown) => void);
      }),
      off: vi.fn((event: string, handler: (data: unknown) => void) => {
        const listeners = event === 'sourcedata' ? sourceData : event === 'sourcedataloading' ? sourceLoading : [];
        const index = listeners.indexOf(handler);
        if (index >= 0) listeners.splice(index, 1);
      }),
      setLayoutProperty: vi.fn(),
      once: vi.fn(),
      getContainer: vi.fn(() => container),
      getCenter: vi.fn(() => ({ lng: -89.5, lat: 40.25 })),
      getZoom: vi.fn(() => 14),
    },
  };
}

describe('useMapPicture', () => {
  afterEach(() => vi.useRealTimers());

  it('falls back quickly on Mapbox network failures without a status', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
    act(() => { for (let i = 0; i < 3; i++) result.current.onError({ sourceId: 'crx-mapbox-picture', error: {} }); });
    expect(result.current.displayedPicture).toBe('usda');
  });

  it('falls back at the deadline when a pan leaves no renderable Mapbox tiles', () => {
    vi.useFakeTimers();
    const { map, renderableTiles, loadMapboxTile, deliverTile } = fakeMap('pk.test');
    renderableTiles.mockReturnValue(['old view tile']);
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
    act(() => result.current.onMapLoad(map as never));
    act(() => vi.advanceTimersByTime(12_000));
    expect(result.current.displayedPicture).toBe('satellite');

    renderableTiles.mockReturnValue([]);
    act(() => loadMapboxTile());
    act(() => vi.advanceTimersByTime(6_000));
    act(() => deliverTile(MAPBOX_PICTURE_SOURCE_ID, 'old view tile'));
    act(() => vi.advanceTimersByTime(5_999));
    expect(result.current.displayedPicture).toBe('satellite');
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.displayedPicture).toBe('usda');
    expect(result.current.notice).toBe('Mapbox picture unavailable — showing USDA');
  });

  it('restarts the Mapbox deadline on every new tile request', () => {
    vi.useFakeTimers();
    const { map, loadMapboxTile } = fakeMap('pk.test');
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
    act(() => result.current.onMapLoad(map as never));
    act(() => vi.advanceTimersByTime(6_000));
    act(() => loadMapboxTile());
    act(() => vi.advanceTimersByTime(6_000));
    act(() => loadMapboxTile());
    act(() => vi.advanceTimersByTime(11_999));
    expect(result.current.displayedPicture).toBe('satellite');
    act(() => vi.advanceTimersByTime(1));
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

  it('ignores a late tile from the Mapbox picture just left', () => {
    vi.useFakeTimers();
    try {
      const { map, deliverTile } = fakeMap('pk.test');
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
      act(() => result.current.onMapLoad(map as never));
      act(() => result.current.selectPicture('roads'));
      act(() => deliverTile());
      act(() => vi.advanceTimersByTime(12_000));
      expect(result.current.displayedPicture).toBe('usda');
    } finally { vi.useRealTimers(); }
  });

  it('gives a replacement map a full wait and ignores success from the old map', () => {
    vi.useFakeTimers();
    const first = fakeMap('pk.test');
    const replacement = fakeMap('pk.test');
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
    act(() => result.current.onMapLoad(first.map as never));
    act(() => vi.advanceTimersByTime(11_000));
    act(() => result.current.onMapLoad(replacement.map as never));
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current.displayedPicture).toBe('satellite');
    act(() => first.deliverTile());
    act(() => vi.advanceTimersByTime(10_999));
    expect(result.current.displayedPicture).toBe('satellite');
    act(() => result.current.onMapLoad(replacement.map as never)); // normal load event on the same map
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.displayedPicture).toBe('usda');
  });

  it('counts Mapbox errors only from the attached map', () => {
    vi.useFakeTimers();
    const first = fakeMap('pk.test');
    const replacement = fakeMap('pk.test');
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
    const firstMapError = { target: first.map as never, sourceId: MAPBOX_PICTURE_SOURCE_ID, error: { status: 503 } };

    act(() => {
      for (let i = 0; i < 3; i++) result.current.onError(firstMapError);
    });
    expect(result.current.displayedPicture).toBe('satellite');

    act(() => result.current.onMapLoad(first.map as never));
    act(() => result.current.onMapLoad(replacement.map as never));
    const replacementError = { ...firstMapError, target: replacement.map as never };
    act(() => {
      for (let i = 0; i < 3; i++) result.current.onError(firstMapError);
      result.current.onError(replacementError);
      result.current.onError(replacementError);
    });
    expect(result.current.displayedPicture).toBe('satellite');

    act(() => result.current.onError(replacementError));
    expect(result.current.displayedPicture).toBe('usda');
  });

  it('does not treat an unfinished USDA tile as a picture', () => {
    vi.useFakeTimers();
    const { map, deliverUsdaTile } = fakeMap('pk.test');
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test', baseLayer: 'usda' }));
    act(() => result.current.onMapLoad(map as never));
    act(() => deliverUsdaTile('loading'));
    act(() => vi.advanceTimersByTime(12_000));
    expect(result.current.displayedPicture).toBe('satellite');
  });

  it('falls back from USDA to Mapbox when USDA tiles hang without an error', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test', baseLayer: 'usda' }));
      act(() => vi.advanceTimersByTime(11_000));
      expect(result.current.displayedPicture).toBe('usda');
      act(() => vi.advanceTimersByTime(1_000));
      expect(result.current.displayedPicture).toBe('satellite');
      expect(result.current.notice).toBe('USDA picture unavailable — showing Mapbox');
    } finally { vi.useRealTimers(); }
  });

  it('gives new USDA requests a full wait when earlier imagery is no longer visible', () => {
    vi.useFakeTimers();
    const { map, deliverUsdaTile, loadUsdaTile } = fakeMap('pk.test');
    const usdaRenderable = vi.fn<() => string[]>(() => ['usda-tile']);
    Object.assign(map.style.tileManagers, { [USDA_PICTURE_SOURCE_ID]: { getRenderableIds: usdaRenderable } });
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test', baseLayer: 'usda' }));
    act(() => result.current.onMapLoad(map as never));
    act(() => deliverUsdaTile());
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.displayedPicture).toBe('usda');
    usdaRenderable.mockReturnValue([]);
    act(() => loadUsdaTile());
    act(() => vi.advanceTimersByTime(11_999));
    expect(result.current.displayedPicture).toBe('usda');
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.displayedPicture).toBe('satellite');
  });

  it('after a pan, keeps USDA when the new view shows tiles at the deadline', () => {
    vi.useFakeTimers();
    const { map, deliverUsdaTile, loadUsdaTile } = fakeMap('pk.test');
    const usdaRenderable = vi.fn<() => string[]>(() => []);
    Object.assign(map.style.tileManagers, { [USDA_PICTURE_SOURCE_ID]: { getRenderableIds: usdaRenderable } });
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test', baseLayer: 'usda' }));
    act(() => result.current.onMapLoad(map as never));
    act(() => loadUsdaTile());
    act(() => deliverUsdaTile('loaded', 'new view tile'));
    usdaRenderable.mockReturnValue(['new view tile']);
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.displayedPicture).toBe('usda');
  });

  it('after a pan, a late tile from the old view does not stop the fallback', () => {
    vi.useFakeTimers();
    const { map, deliverUsdaTile, loadUsdaTile } = fakeMap('pk.test');
    const usdaRenderable = vi.fn<() => string[]>(() => []);
    Object.assign(map.style.tileManagers, { [USDA_PICTURE_SOURCE_ID]: { getRenderableIds: usdaRenderable } });
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test', baseLayer: 'usda' }));
    act(() => result.current.onMapLoad(map as never));
    act(() => loadUsdaTile());
    act(() => deliverUsdaTile('loaded', 'old view tile')); // finished, but no longer on screen
    act(() => vi.advanceTimersByTime(12_000));
    expect(result.current.displayedPicture).toBe('satellite');
  });

  it('each new USDA tile request restarts the 12 s wait', () => {
    vi.useFakeTimers();
    const { map, loadUsdaTile } = fakeMap('pk.test');
    const usdaRenderable = vi.fn<() => string[]>(() => []);
    Object.assign(map.style.tileManagers, { [USDA_PICTURE_SOURCE_ID]: { getRenderableIds: usdaRenderable } });
    const { result } = renderHook(() => useMapPicture({ token: 'pk.test', baseLayer: 'usda' }));
    act(() => result.current.onMapLoad(map as never));
    act(() => vi.advanceTimersByTime(6_000));
    act(() => loadUsdaTile());
    act(() => vi.advanceTimersByTime(11_999));
    expect(result.current.displayedPicture).toBe('usda');
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.displayedPicture).toBe('satellite');
  });

  it('keeps USDA when it delivers a tile, or when nothing else is left to show', () => {
    vi.useFakeTimers();
    try {
      const { map, deliverUsdaTile } = fakeMap('pk.test');
      Object.assign(map.style.tileManagers, { [USDA_PICTURE_SOURCE_ID]: { getRenderableIds: () => ['usda-tile'] } });
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test', baseLayer: 'usda' }));
      act(() => result.current.onMapLoad(map as never));
      act(() => deliverUsdaTile());
      act(() => vi.advanceTimersByTime(60_000));
      expect(result.current.displayedPicture).toBe('usda');
    } finally { vi.useRealTimers(); }
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useMapPicture({}));
      act(() => vi.advanceTimersByTime(60_000));
      expect(result.current.displayedPicture).toBe('usda');
    } finally { vi.useRealTimers(); }
  });

  it('does not let a past USDA success hide a later USDA hang after a USDA error', () => {
    vi.useFakeTimers();
    try {
      const { map, deliverUsdaTile, deliverTile } = fakeMap('pk.test');
      map.isSourceLoaded.mockReturnValue(true);
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test', baseLayer: 'usda' }));
      act(() => result.current.onMapLoad(map as never));
      act(() => deliverUsdaTile());
      act(() => { for (let i = 0; i < 2; i++) result.current.onError({ sourceId: 'crx-usda-picture', error: { status: 503 } }); });
      act(() => result.current.selectPicture('satellite'));
      act(() => deliverTile());
      act(() => result.current.selectPicture('usda'));
      act(() => vi.advanceTimersByTime(12_000));
      expect(result.current.displayedPicture).toBe('satellite');
    } finally { vi.useRealTimers(); }
  });

  it('falls back when the initial map never loads', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
      act(() => vi.advanceTimersByTime(12_000));
      expect(result.current.displayedPicture).toBe('usda');
    } finally { vi.useRealTimers(); }
  });

  it('lets an in-progress Google switch finish when the old Mapbox picture times out', async () => {
    vi.useFakeTimers();
    const token = 'synthetic-mapbox';
    window.localStorage.setItem(MAP_PICTURE_STORAGE_KEY, 'satellite');
    const fetchMock = vi.fn((url: URL, _init?: RequestInit) => url.pathname.endsWith('createSession')
      ? Promise.resolve(Response.json({ session: 'pending-switch', expiry: String(Math.floor(Date.now() / 1000) + 600), tileWidth: 256, tileHeight: 256 }))
      : new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const { map } = fakeMap(token);
    const positionedMap = {
      ...map,
      getBounds: () => ({ getNorth: () => 43, getSouth: () => 42, getEast: () => -92, getWest: () => -93 }),
    };
    const { result } = renderHook(() => useMapPicture({ token, googleToken: 'synthetic-pending-switch' }));
    act(() => result.current.onMapLoad(positionedMap as never));
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    await act(async () => result.current.selectPicture('google'));
    const initialViewport = fetchMock.mock.calls.find(([url]) => url.pathname.endsWith('/viewport'))?.[1]?.signal;
    expect(initialViewport?.aborted).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(initialViewport?.aborted).toBe(false);
    expect(result.current.notice).toBe('Loading Google picture…');
    // Abandoning the Google switch still leaves the hung Mapbox picture a fallback.
    await act(async () => result.current.selectPicture('satellite'));
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(result.current.displayedPicture).toBe('usda');
  });

  it('keeps Mapbox once the map has loaded, and gives the feedback link the position at click time', () => {
    vi.useFakeTimers();
    try {
      const { map, container, renderableTiles } = fakeMap('pk.test');
      renderableTiles.mockReturnValue(['visible tile']);
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
      act(() => result.current.onMapLoad(map as never));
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
      // Keyboard context menu and Tab focus carry no mouse click, so they refresh the link too.
      map.getCenter.mockReturnValue({ lng: -91, lat: 42 });
      link.dispatchEvent(new Event('contextmenu', { bubbles: true }));
      expect(link.href).toBe('https://apps.mapbox.com/feedback/#/-91/42/14');
      map.getCenter.mockReturnValue({ lng: -92, lat: 43 });
      link.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      expect(link.href).toBe('https://apps.mapbox.com/feedback/#/-92/43/14');
      map.getCenter.mockReturnValue({ lng: -93, lat: 44 });
      link.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
      expect(link.href).toBe('https://apps.mapbox.com/feedback/#/-93/44/14');
      map.getCenter.mockReturnValue({ lng: -94, lat: 45 });
      link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(link.href).toBe('https://apps.mapbox.com/feedback/#/-94/45/14');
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
      const { map, deliverTile, renderableTiles } = fakeMap('pk.test');
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
      act(() => result.current.onMapLoad(map as never));
      act(() => deliverTile());
      act(() => result.current.selectPicture('usda'));
      // The cached tile is already visible while adjacent tiles are still pending.
      renderableTiles.mockReturnValue(['cached tile']);
      act(() => result.current.selectPicture('satellite'));
      act(() => vi.advanceTimersByTime(60_000));
      expect(result.current.displayedPicture).toBe('satellite');
      expect(result.current.notice).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it.each([1, 3])('keeps renderable cached Mapbox tiles after %i tile errors', (errorCount) => {
    vi.useFakeTimers();
    try {
      const { map, deliverTile, renderableTiles } = fakeMap('pk.test');
      const { result } = renderHook(() => useMapPicture({ token: 'pk.test' }));
      act(() => result.current.onMapLoad(map as never));
      act(() => deliverTile());
      act(() => result.current.selectPicture('usda'));
      renderableTiles.mockReturnValue(['cached tile']);
      act(() => result.current.selectPicture('satellite'));
      act(() => {
        for (let i = 0; i < errorCount; i++) result.current.onError({ sourceId: MAPBOX_PICTURE_SOURCE_ID, error: { status: 401 } });
      });
      act(() => vi.advanceTimersByTime(12_000));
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
    expect(result.current.notice).toBe('USDA picture unavailable — showing Mapbox');
    act(() => fail('crx-mapbox-picture'));
    expect(result.current.notice).toBe('Mapbox picture unavailable — field outlines remain visible');
    expect(result.current.displayedPicture).toBeNull();
  });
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

  it('falls back from a first USDA picture that never delivers a tile, keeping the map style', () => {
    vi.useFakeTimers();
    const token = 'synthetic-slow-picture';
    const { map } = fakeMap(token);
    const { result } = renderHook(() => useMapPicture({ token, baseLayer: 'usda' }));
    const style = result.current.mapStyle;
    act(() => result.current.onMapLoad(map as never));
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.displayedPicture).toBe('satellite');
    expect(result.current.notice).toBe('USDA picture unavailable — showing Mapbox');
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

  it('falls back before the deadline after three recent Mapbox HTTP errors with no renderable tiles', () => {
    vi.useFakeTimers();
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    const { map, loadMapboxTile } = fakeMap(token);
    act(() => result.current.onMapLoad(map as never));
    const mapboxError = { sourceId: MAPBOX_PICTURE_SOURCE_ID, error: { status: 401 } };

    act(() => result.current.onError(mapboxError));
    act(() => vi.advanceTimersByTime(10_001));
    act(() => {
      result.current.onError(mapboxError);
      result.current.onError(mapboxError);
      loadMapboxTile();
    });

    expect(result.current.displayedPicture).toBe('satellite');
    act(() => result.current.onError(mapboxError));
    expect(result.current.displayedPicture).toBe('usda');
    expect(result.current.notice).toBe('Mapbox picture unavailable — showing USDA');
    expect(window.localStorage.getItem(MAP_PICTURE_STORAGE_KEY)).toBeNull();
    expect(map.setLayoutProperty).toHaveBeenLastCalledWith(USDA_PICTURE_LAYER_ID, 'visibility', 'visible');
    expect(map.setLayoutProperty).toHaveBeenCalledWith(MAPBOX_PICTURE_LAYER_ID, 'visibility', 'none');
  });

  it.each([
    { tiles: [], expected: 'usda' },
    { tiles: ['visible tile'], expected: 'satellite' },
  ])('shows $expected after Mapbox errors on the attached map with tiles $tiles', ({ tiles, expected }) => {
    vi.useFakeTimers();
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    const { map, renderableTiles } = fakeMap(token);
    act(() => result.current.onMapLoad(map as never));
    renderableTiles.mockReturnValue(tiles);
    const mapboxError = { target: map as never, sourceId: MAPBOX_PICTURE_SOURCE_ID, error: { status: 401 } };
    act(() => {
      for (let i = 0; i < 3; i++) result.current.onError(mapboxError);
    });
    expect(result.current.displayedPicture).toBe(expected);
  });

  it('still falls back when Mapbox starts failing long after load and no tiles remain visible', () => {
    vi.useFakeTimers();
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    const { map, renderableTiles } = fakeMap(token);
    renderableTiles.mockReturnValue(['visible tile']);
    act(() => result.current.onMapLoad(map as never));
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.displayedPicture).toBe('satellite');

    renderableTiles.mockReturnValue([]);
    const mapboxError = { sourceId: MAPBOX_PICTURE_SOURCE_ID, error: { status: 503 } };
    act(() => {
      for (let i = 0; i < 3; i++) result.current.onError(mapboxError);
    });
    expect(result.current.displayedPicture).toBe('usda');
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

  it('keeps the current USDA picture and shows a notice after 3 errors without Google or Mapbox', () => {
    const { result } = renderHook(() => useMapPicture({ token: '', baseLayer: 'usda' }));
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

  it('saves an explicit choice and switches to the separate Roads source', () => {
    const token = 'pk.test-not-a-real-token';
    const { result } = renderHook(() => useMapPicture({ token }));
    const { map, source } = fakeMap(token);
    act(() => result.current.onMapLoad(map as never));
    act(() => result.current.selectPicture('roads'));

    expect(window.localStorage.getItem(MAP_PICTURE_STORAGE_KEY)).toBe('roads');
    const roads = `${MAPBOX_PICTURE_SOURCE_ID}-roads`;
    expect(result.current.mapStyle.sources[roads]).toMatchObject({ tiles: [mapboxTileTemplate('roads', token)] });
    expect(map.setLayoutProperty).toHaveBeenCalledWith(`${roads}-layer`, 'visibility', 'visible');
    expect(source.setTiles).not.toHaveBeenCalled();
    expect(result.current.displayedPicture).toBe('roads');
  });
});
