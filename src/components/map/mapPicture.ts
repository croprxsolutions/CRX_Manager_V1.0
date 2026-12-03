import type { Map as MapLibreMap, MapSourceDataEvent, RasterTileSource, StyleSpecification } from 'maplibre-gl';
import type { MapPicture } from './mapPreferences';
import { googleTileTemplate, type GoogleTileRaster } from './googleTileSession';

export const MAPBOX_PICTURE_SOURCE_ID = 'crx-mapbox-picture';
export const MAPBOX_PICTURE_LAYER_ID = 'crx-mapbox-picture-layer';
export const USDA_PICTURE_SOURCE_ID = 'crx-usda-picture';
export const USDA_PICTURE_LAYER_ID = 'crx-usda-picture-layer';
export const GOOGLE_PICTURE_SOURCE_ID = 'crx-google-picture';
const GOOGLE_PICTURE_LAYER_ID = 'crx-google-picture-layer';
const GOOGLE_FIRST_TILE_TIMEOUT_MS = 6_000;

export const USDA_TILE_TEMPLATE =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';

export type MapboxPicture = Exclude<MapPicture, 'usda' | 'google'>;
export type PictureProvider = 'google' | 'usda' | 'mapbox';

const FALLBACK_ORDER: Record<PictureProvider, readonly PictureProvider[]> = {
  google: ['google', 'usda', 'mapbox'],
  usda: ['usda', 'mapbox', 'google'],
  mapbox: ['mapbox', 'usda', 'google'],
};

export function pictureProvider(picture: MapPicture): PictureProvider {
  return picture === 'google' || picture === 'usda' ? picture : 'mapbox';
}

export function nextMapPicture(
  choice: MapPicture, failed: ReadonlySet<PictureProvider>, mapboxAvailable: boolean, googleAvailable: boolean,
): MapPicture | null {
  const requestedProvider = pictureProvider(choice);
  const next = FALLBACK_ORDER[requestedProvider].find((provider) => !failed.has(provider)
    && (provider !== 'mapbox' || mapboxAvailable)
    && (provider !== 'google' || googleAvailable));
  return next === 'mapbox' ? requestedProvider === 'mapbox' ? choice : 'satellite' : next ?? null;
}

export function createPictureTileWatch() {
  let map: MapLibreMap | undefined;
  let pending: { key: string; cleanup: () => void } | undefined;
  let readyKey: string | undefined;
  let displayedKey: string | undefined;
  const stop = () => {
    pending?.cleanup();
    pending = undefined;
  };
  return {
    stop,
    reset() {
      stop();
      readyKey = undefined;
      displayedKey = undefined;
    },
    start(current: MapLibreMap, picture: MapPicture | null, raster: GoogleTileRaster | undefined, fail: (provider: PictureProvider) => void, ready: (provider: PictureProvider) => void) {
      if (map !== current) {
        stop();
        readyKey = undefined;
        displayedKey = undefined;
        map = current;
      }
      const key = picture === 'google' ? `${picture}:${raster?.session.generation ?? ''}:${raster?.maxZoom ?? ''}` : undefined;
      const unchanged = key === displayedKey;
      displayedKey = key;
      if (key === pending?.key || (unchanged && key === readyKey)) return;
      stop();
      if (!key) return;
      const sourceId = GOOGLE_PICTURE_SOURCE_ID;
      const confirmPicture = () => {
        readyKey = key;
        stop();
        ready('google');
      };
      const onTile = (event: MapSourceDataEvent) => {
        if (event.sourceId === sourceId && event.tile?.state === 'loaded') confirmPicture();
      };
      // Tile success events, unlike source-idle events, exclude all-error sources.
      const startDeadline = () => setTimeout(() => {
        stop();
        const canvas = current.getCanvas();
        if (document.visibilityState === 'visible' && canvas.clientWidth && canvas.clientHeight) fail('google');
      }, GOOGLE_FIRST_TILE_TIMEOUT_MS);
      let deadline = key === readyKey ? undefined : startDeadline();
      const onTileLoading = (event: MapSourceDataEvent) => {
        if (event.sourceId === sourceId && event.tile && !deadline) {
          readyKey = undefined;
          deadline = startDeadline();
        }
      };
      pending = { key, cleanup: () => {
        clearTimeout(deadline);
        current.off('sourcedata', onTile);
        current.off('sourcedataloading', onTileLoading);
      } };
      current.on('sourcedata', onTile);
      current.on('sourcedataloading', onTileLoading);
    },
  };
}

const MAPBOX_STYLES: Record<MapboxPicture, string> = {
  satellite: 'satellite-streets-v12',
  roads: 'streets-v12',
  terrain: 'outdoors-v12',
};

export function mapboxTileTemplate(picture: MapboxPicture, token: string): string {
  return `https://api.mapbox.com/styles/v1/mapbox/${MAPBOX_STYLES[picture]}/tiles/512/{z}/{x}/{y}@2x?access_token=${token}`;
}

export function createBlankMapStyle(token: string | undefined, displayedPicture: MapPicture): StyleSpecification {
  const sources: StyleSpecification['sources'] = {
    [USDA_PICTURE_SOURCE_ID]: {
      type: 'raster',
      tiles: [USDA_TILE_TEMPLATE],
      tileSize: 256,
      minzoom: 0,
      maxzoom: 16,
    },
  };
  const layers: StyleSpecification['layers'] = [
    {
      id: 'crx-map-background',
      type: 'background',
      paint: { 'background-color': '#e9e9e9' },
    },
  ];

  if (token) {
    sources[MAPBOX_PICTURE_SOURCE_ID] = {
      type: 'raster',
      tiles: [mapboxTileTemplate(displayedPicture === 'usda' || displayedPicture === 'google' ? 'satellite' : displayedPicture, token)],
      tileSize: 512,
      minzoom: 0,
      maxzoom: 22,
    };
    layers.push({
      id: MAPBOX_PICTURE_LAYER_ID,
      type: 'raster',
      source: MAPBOX_PICTURE_SOURCE_ID,
      layout: { visibility: displayedPicture === 'usda' ? 'none' : 'visible' },
    });
  }

  layers.push({
    id: USDA_PICTURE_LAYER_ID,
    type: 'raster',
    source: USDA_PICTURE_SOURCE_ID,
    layout: { visibility: displayedPicture === 'usda' ? 'visible' : 'none' },
  });

  return { version: 8, sources, layers };
}

function applyGoogleRaster(map: MapLibreMap, { session, maxZoom }: GoogleTileRaster): void {
  const tiles = [googleTileTemplate(session)];
  const source = map.getSource<RasterTileSource>(GOOGLE_PICTURE_SOURCE_ID);
  if (source) {
    if (source.serialize().maxzoom === maxZoom && source.tileSize === session.tileSize) {
      if (source.tiles?.[0] !== tiles[0]) source.setTiles(tiles);
      return;
    }
    removeGoogleRaster(map);
  }
  map.addSource(GOOGLE_PICTURE_SOURCE_ID, { type: 'raster', tiles, tileSize: session.tileSize, maxzoom: maxZoom });
  map.addLayer({ id: GOOGLE_PICTURE_LAYER_ID, type: 'raster', source: GOOGLE_PICTURE_SOURCE_ID }, USDA_PICTURE_LAYER_ID);
}

export function removeGoogleRaster(map: MapLibreMap): void {
  if (map.getLayer(GOOGLE_PICTURE_LAYER_ID)) map.removeLayer(GOOGLE_PICTURE_LAYER_ID);
  if (map.getSource(GOOGLE_PICTURE_SOURCE_ID)) map.removeSource(GOOGLE_PICTURE_SOURCE_ID);
}

function applyMapboxRaster(map: MapLibreMap, picture: MapboxPicture, token: string): boolean {
  const source = map.getSource<RasterTileSource>(MAPBOX_PICTURE_SOURCE_ID);
  if (!source) return false;
  const tile = mapboxTileTemplate(picture, token);
  // The source can exist before its initial TileJSON has populated the tiles field.
  if (source.tiles?.[0] !== tile) source.setTiles([tile]);
  return true;
}

function setRasterVisibility(map: MapLibreMap, layer: string, visible: boolean): void {
  if (map.getLayer(layer)) map.setLayoutProperty(layer, 'visibility', visible ? 'visible' : 'none');
}

export function applyDisplayedPicture(
  map: MapLibreMap,
  picture: MapPicture | null,
  token: string | undefined,
  google?: GoogleTileRaster,
): void {
  if (!map.getLayer(USDA_PICTURE_LAYER_ID)) return;
  const showGoogle = picture === 'google';
  const showUsda = picture === 'usda';
  const showMapbox = !!picture && !showGoogle && !showUsda && !!token;
  if (showGoogle) {
    if (!google) return;
    applyGoogleRaster(map, google);
  }
  if (showMapbox && !applyMapboxRaster(map, picture, token)) return;
  setRasterVisibility(map, GOOGLE_PICTURE_LAYER_ID, showGoogle);
  setRasterVisibility(map, MAPBOX_PICTURE_LAYER_ID, showMapbox);
  setRasterVisibility(map, USDA_PICTURE_LAYER_ID, showUsda);
}

/** A Mapbox picture tile failed: an HTTP 4xx/5xx, or a network error (no status or 0: DNS, refused, dropped). */
export function isMapboxTileError(event: {
  sourceId?: string;
  error?: unknown;
}): boolean {
  if (event.sourceId !== MAPBOX_PICTURE_SOURCE_ID) return false;
  if (!event.error || typeof event.error !== 'object') return false;
  const error = event.error as { status?: unknown; statusCode?: unknown };
  const status = error.status ?? error.statusCode;
  return status == null || status === 0 || (typeof status === 'number' && status >= 400 && status < 600);
}
