// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  applyDisplayedPicture,
  createBlankMapStyle,
  createPictureTileWatch,
  GOOGLE_PICTURE_SOURCE_ID,
  isMapboxTileError,
  MAPBOX_PICTURE_LAYER_ID,
  MAPBOX_PICTURE_SOURCE_ID,
  mapboxTileTemplate,
  USDA_PICTURE_LAYER_ID,
  USDA_PICTURE_SOURCE_ID,
  USDA_TILE_TEMPLATE,
} from './mapPicture';

describe('local map picture style', () => {
  it('keeps a Google picture with cached tiles and times out a new picture that never paints', () => {
    vi.useFakeTimers();
    const map = {
      getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
      on: vi.fn<(event: string, listener: (data: { sourceId: string; tile: { state: string } }) => void) => void>(),
      off: vi.fn(),
    };
    const watcher = createPictureTileWatch();
    const fail = vi.fn();
    const ready = vi.fn();
    try {
      watcher.start(map as never, 'google', undefined, fail, ready);
      map.on.mock.calls[0][1]({ sourceId: GOOGLE_PICTURE_SOURCE_ID, tile: { state: 'loaded' } });
      watcher.start(map as never, 'google', undefined, fail, ready);
      expect(map.on).toHaveBeenCalledTimes(2);
      watcher.start(map as never, 'usda', undefined, fail, ready);
      watcher.start(map as never, 'google', undefined, fail, ready);
      vi.advanceTimersByTime(6_000);
      expect(ready).toHaveBeenCalledOnce();
      expect(fail).not.toHaveBeenCalled();
      const loading = map.on.mock.calls.filter(([event]) => event === 'sourcedataloading').at(-1)?.[1];
      loading?.({ sourceId: GOOGLE_PICTURE_SOURCE_ID, tile: { state: 'loading' } });
      vi.advanceTimersByTime(6_000);
      expect(fail).toHaveBeenCalledExactlyOnceWith('google');
      watcher.start({ ...map } as never, 'google', undefined, fail, ready);
      vi.advanceTimersByTime(6_000);
      expect(fail).toHaveBeenCalledTimes(2);
    } finally {
      watcher.stop();
      vi.useRealTimers();
    }
  });

  it('starts with a local blank style and native provider tile sizes', () => {
    const style = createBlankMapStyle('pk.test-not-a-real-token', 'satellite');
    expect(style.version).toBe(8);
    expect(style.glyphs).toBeUndefined();
    expect(style.sources?.[MAPBOX_PICTURE_SOURCE_ID]).toMatchObject({
      type: 'raster',
      tileSize: 512,
      tiles: [expect.stringMatching(/satellite-streets-v12\/tiles\/512/)],
    });
    expect(style.sources?.[USDA_PICTURE_SOURCE_ID]).toMatchObject({
      type: 'raster',
      tileSize: 256,
      maxzoom: 16,
      tiles: [USDA_TILE_TEMPLATE],
    });
    expect(style.layers?.map((layer) => layer.id)).toEqual([
      'crx-map-background', MAPBOX_PICTURE_LAYER_ID, USDA_PICTURE_LAYER_ID,
    ]);
  });

  it('uses USDA without creating a Mapbox source when the token is missing', () => {
    const style = createBlankMapStyle(undefined, 'usda');
    expect(style.sources?.[MAPBOX_PICTURE_SOURCE_ID]).toBeUndefined();
    expect(style.sources?.[USDA_PICTURE_SOURCE_ID]).toBeDefined();
    expect(style.layers?.at(-1)).toMatchObject({
      id: USDA_PICTURE_LAYER_ID,
      layout: { visibility: 'visible' },
    });
  });

  it('uses the required Mapbox style mapping and token query', () => {
    expect(mapboxTileTemplate('roads', 'pk.test-not-a-real-token')).toBe(
      'https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/512/{z}/{x}/{y}@2x?access_token=pk.test-not-a-real-token',
    );
    expect(mapboxTileTemplate('terrain', 'test')).toContain('/outdoors-v12/');
  });

  it('changes picture visibility without replacing the map or sources', () => {
    const map = {
      isStyleLoaded: vi.fn(() => true),
      getLayer: vi.fn((id: string) => id),
      getSource: vi.fn(() => ({
        tiles: [mapboxTileTemplate('satellite', 'test')],
        setTiles: vi.fn(),
      })),
      setLayoutProperty: vi.fn(),
    };
    applyDisplayedPicture(map as never, 'usda', 'test');
    expect(map.setLayoutProperty).toHaveBeenCalledWith('crx-google-picture-layer', 'visibility', 'none');
    expect(map.setLayoutProperty).toHaveBeenCalledWith(MAPBOX_PICTURE_LAYER_ID, 'visibility', 'none');
    expect(map.setLayoutProperty).toHaveBeenCalledWith(USDA_PICTURE_LAYER_ID, 'visibility', 'visible');
  });

  it('replaces only the Google raster and keeps its coverage limit below drawing overlays', () => {
    const map = {
      getLayer: vi.fn((id: string) => id),
      getSource: vi.fn(() => ({ serialize: () => ({ maxzoom: 22 }), tileSize: 256 })),
      removeLayer: vi.fn(), removeSource: vi.fn(), addLayer: vi.fn(), addSource: vi.fn(), setLayoutProperty: vi.fn(),
    };
    const raster = { maxZoom: 17, credit: 'Synthetic credit', session: { generation: 1, tileSize: 256, expiresAt: 0, token: 'synthetic' } };
    applyDisplayedPicture(map as never, 'google', 'test', raster);
    expect(map.removeLayer).toHaveBeenCalledExactlyOnceWith('crx-google-picture-layer');
    expect(map.removeSource).toHaveBeenCalledExactlyOnceWith(GOOGLE_PICTURE_SOURCE_ID);
    expect(map.addSource).toHaveBeenCalledExactlyOnceWith(GOOGLE_PICTURE_SOURCE_ID, expect.objectContaining({ maxzoom: 17, tileSize: 256 }));
    expect(map.addLayer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: GOOGLE_PICTURE_SOURCE_ID }), USDA_PICTURE_LAYER_ID);
  });

  it('applies visibility while source tiles are still loading when picture layers exist', () => {
    const mapboxSource = {
      tiles: [mapboxTileTemplate('satellite', 'test')],
      setTiles: vi.fn(),
    };
    const map = {
      isStyleLoaded: vi.fn(() => false),
      getLayer: vi.fn((id: string) => id === MAPBOX_PICTURE_LAYER_ID || id === USDA_PICTURE_LAYER_ID ? { id } : undefined),
      getSource: vi.fn(() => mapboxSource),
      setLayoutProperty: vi.fn(),
    };
    applyDisplayedPicture(map as never, 'usda', undefined);
    expect(map.setLayoutProperty).toHaveBeenNthCalledWith(1, MAPBOX_PICTURE_LAYER_ID, 'visibility', 'none');
    expect(map.setLayoutProperty).toHaveBeenNthCalledWith(2, USDA_PICTURE_LAYER_ID, 'visibility', 'visible');
  });

  it('shows a Mapbox picture on a source that has not loaded its tile list yet', () => {
    const mapboxSource = { tiles: undefined, setTiles: vi.fn() };
    const map = {
      getLayer: vi.fn((id: string) => id === MAPBOX_PICTURE_LAYER_ID || id === USDA_PICTURE_LAYER_ID ? { id } : undefined),
      getSource: vi.fn(() => mapboxSource),
      setLayoutProperty: vi.fn(),
    };
    expect(() => applyDisplayedPicture(map as never, 'roads', 'test')).not.toThrow();
    expect(mapboxSource.setTiles).toHaveBeenCalledWith([mapboxTileTemplate('roads', 'test')]);
    expect(map.setLayoutProperty).toHaveBeenCalledWith(MAPBOX_PICTURE_LAYER_ID, 'visibility', 'visible');
  });
});

describe('Mapbox picture error classification', () => {
  it('counts HTTP and network errors only for the Mapbox picture source', () => {
    expect(isMapboxTileError({ sourceId: MAPBOX_PICTURE_SOURCE_ID, error: { status: 401 } })).toBe(true);
    expect(isMapboxTileError({ sourceId: MAPBOX_PICTURE_SOURCE_ID, error: { status: 503 } })).toBe(true);
    expect(isMapboxTileError({ sourceId: USDA_PICTURE_SOURCE_ID, error: { status: 401 } })).toBe(false);
    expect(isMapboxTileError({ sourceId: MAPBOX_PICTURE_SOURCE_ID, error: new Error('network') })).toBe(true);
    expect(isMapboxTileError({ sourceId: MAPBOX_PICTURE_SOURCE_ID, error: { status: 0 } })).toBe(true);
    expect(isMapboxTileError({ sourceId: MAPBOX_PICTURE_SOURCE_ID, error: { status: 304 } })).toBe(false);
  });
});
