import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { Map as MapLibreMap, MapSourceDataEvent, StyleSpecification } from 'maplibre-gl';
import type { MapPicture } from './mapPreferences';
import { readMapPicturePreference, saveMapPicturePreference } from './mapPreferences';
import { applyDisplayedPicture, createBlankMapStyle, createPictureTileWatch, GOOGLE_PICTURE_SOURCE_ID, isMapboxTileError, MAPBOX_PICTURE_SOURCE_ID, mapboxTileTemplate, nextMapPicture, pictureProvider, removeGoogleRaster, USDA_PICTURE_LAYER_ID, USDA_PICTURE_SOURCE_ID, type PictureProvider } from './mapPicture';
import { feedbackHref } from './mapCredits';
import { getGoogleTileViewport, getGoogleTileSession, GoogleTileRequestError, type GoogleTileRaster, type GoogleTileSession } from './googleTileSession';

const FALLBACK_WINDOW_MS = 10_000;
const VIEWPORT_SETTLE_MS = 200;
const USDA_UNAVAILABLE_NOTICE = 'USDA aerial unavailable — field outlines remain visible';
const PROVIDER_NAMES = { google: 'Google', usda: 'USDA', mapbox: 'Mapbox' };
const OTHER_MAPBOX_PICTURES = ['roads', 'terrain'] as const;

function pictureSourceId(picture: Exclude<MapPicture, 'google'>): string {
  if (picture === 'usda') return USDA_PICTURE_SOURCE_ID;
  return picture === 'satellite' ? MAPBOX_PICTURE_SOURCE_ID : `${MAPBOX_PICTURE_SOURCE_ID}-${picture}`;
}

function createPictureStyle(token: string | undefined, picture: MapPicture): StyleSpecification {
  const startsOnOtherMapbox = picture === 'roads' || picture === 'terrain';
  const style = createBlankMapStyle(token, startsOnOtherMapbox ? 'usda' : picture);
  const satellite = style.sources[MAPBOX_PICTURE_SOURCE_ID];
  if (!token || satellite?.type !== 'raster') return style;

  // Each style keeps its own tile cache and source ID, even if an old request finishes after a switch.
  for (const other of OTHER_MAPBOX_PICTURES) {
    const source = pictureSourceId(other);
    style.sources[source] = { ...satellite, tiles: [mapboxTileTemplate(other, token)] };
    style.layers.splice(1, 0, { id: `${source}-layer`, type: 'raster', source, layout: { visibility: picture === other ? 'visible' : 'none' } });
  }
  const usda = style.layers.find((layer) => layer.id === USDA_PICTURE_LAYER_ID);
  if (startsOnOtherMapbox && usda?.type === 'raster') usda.layout = { visibility: 'none' };
  return style;
}

const PICTURE_DEADLINE_MS = 12_000;

function hasRenderableTiles(map: MapLibreMap | null, sourceId: string): boolean {
  // The renderer can already show cached tiles while other requests hang. isSourceLoaded counts failed tiles too.
  // tileManagers is internal to maplibre-gl (pinned in package.json) but typed, so a rename on upgrade fails the type-check.
  return (map?.style?.tileManagers?.[sourceId]?.getRenderableIds().length ?? 0) > 0;
}

function applyExtraMapboxPictures(map: MapLibreMap, picture: MapPicture | null) {
  for (const other of OTHER_MAPBOX_PICTURES) {
    const layer = `${pictureSourceId(other)}-layer`;
    if (map.getLayer(layer)) map.setLayoutProperty(layer, 'visibility', picture === other ? 'visible' : 'none');
  }
}

function listenForMapFeedback(map: MapLibreMap): () => void {
  const container = map.getContainer();
  const selector = 'a.crx-mapbox-feedback';
  const events = ['pointerdown', 'mousedown', 'click', 'contextmenu', 'focusin', 'keydown'];
  const update = (link: HTMLAnchorElement | null) => {
    if (!link) return;
    const center = map.getCenter();
    link.href = feedbackHref(center.lng, center.lat, map.getZoom());
  };
  const onInput = (event: Event) => update((event.target as Element | null)?.closest?.<HTMLAnchorElement>(selector) ?? null);
  const onMoveEnd = () => update(container.querySelector(selector));
  // Native menus may take the address before click/contextmenu. Refresh it on pointerdown or keydown.
  for (const event of events) container.addEventListener(event, onInput, true);
  map.on('moveend', onMoveEnd);
  onMoveEnd();
  return () => {
    for (const event of events) container.removeEventListener(event, onInput, true);
    map.off('moveend', onMoveEnd);
  };
}

function unavailablePicture(from: PictureProvider, to: MapPicture | null): string {
  const provider = PROVIDER_NAMES[from];
  return to ? `${provider} picture unavailable — showing ${PROVIDER_NAMES[pictureProvider(to)]}`
    : `${provider} picture unavailable — field outlines remain visible`;
}

function missingPictureNotice(requested: MapPicture, googleAvailable: boolean, mapboxAvailable: boolean) {
  const provider = pictureProvider(requested);
  if (provider === 'google' && !googleAvailable) return unavailablePicture('google', 'usda');
  if (provider === 'mapbox' && !mapboxAvailable) return unavailablePicture('mapbox', 'usda');
  return null;
}

interface UseMapPictureOptions {
  token?: string;
  googleToken?: string;
  baseLayer?: MapPicture;
  printMode?: boolean;
}

interface MapPictureErrorEvent {
  target?: MapLibreMap;
  sourceId?: string;
  error?: { status?: number | null; statusCode?: number; url?: string };
}

interface UseMapPictureResult {
  mapStyle: StyleSpecification;
  displayedPicture: MapPicture | null;
  mapboxAvailable: boolean;
  googleAvailable: boolean;
  googleCredit: string | null;
  notice: string | null;
  onMapLoad: (map: MapLibreMap) => void;
  onError: (event: MapPictureErrorEvent) => void;
  selectPicture: (picture: MapPicture) => void;
  retryGoogle?: () => void;
}

/** Adds an error now; true once 3 fall inside the rolling window. Mutates the list in place. */
function recordRecentError(times: number[]): boolean {
  const now = Date.now();
  const recent = times.filter((at) => now - at <= FALLBACK_WINDOW_MS);
  recent.push(now);
  times.splice(0, times.length, ...recent);
  return recent.length >= 3;
}

function readGoogleViewport(map: MapLibreMap, key: string, session: GoogleTileSession, signal: AbortSignal, timeoutMs?: number) {
  const box = map.getBounds();
  const zoom = Math.round(map.getZoom() + Math.log2(512 / session.tileSize));
  return getGoogleTileViewport(key, session, Math.min(22, Math.max(0, zoom)), {
    north: box.getNorth(), south: box.getSouth(), east: box.getEast(), west: box.getWest(),
  }, { signal, timeoutMs });
}

function isActiveMapboxError(event: MapPictureErrorEvent, picture: MapPicture | null, tileSeen: boolean) {
  if (!picture || picture === 'usda' || picture === 'google' || event.sourceId !== pictureSourceId(picture)) return false;
  const status = event.error?.status ?? event.error?.statusCode;
  // Once the picture on screen has delivered a tile, a network error without a status is patchy signal.
  if (tileSeen && (status == null || status === 0)) return false;
  return isMapboxTileError({ sourceId: MAPBOX_PICTURE_SOURCE_ID, error: event.error });
}

function isUsdaRequestFailure(error: MapPictureErrorEvent['error']): boolean {
  // MapLibre reports transport errors as status 0 and suppresses aborted tile loads.
  const status = error?.status ?? error?.statusCode;
  return status === 0 || (status !== undefined && status >= 400 && status < 600);
}

function listenForViewportUpdates(map: MapLibreMap, update: () => void): () => void {
  // react-map-gl suppresses moveend when it commits camera props.
  map.on('moveend', update);
  map.on('resize', update);
  const stopFeedback = listenForMapFeedback(map);
  return () => {
    map.off('moveend', update);
    map.off('resize', update);
    stopFeedback();
  };
}

interface TileWaitContext {
  displayedRef: MutableRefObject<MapPicture | null>;
  mapRef: MutableRefObject<MapLibreMap | null>;
  pictureMap: MapLibreMap | null;
  failPicture: (provider: PictureProvider) => void;
  googleIntent: MutableRefObject<boolean>;
  choice: MutableRefObject<MapPicture>;
  failedProviders: MutableRefObject<Set<PictureProvider>>;
  mapboxAvailable: boolean;
  googleAvailable: boolean;
  setNotice: (notice: string) => void;
}

function useRasterTileMonitor(displayedPicture: MapPicture | null, context: TileWaitContext) {
  const { displayedRef, mapRef, pictureMap, failPicture, googleIntent, choice, failedProviders, mapboxAvailable, googleAvailable, setNotice } = context;
  const mapboxErrors = useRef<number[]>([]);
  const usdaErrors = useRef<number[]>([]);
  const resetRasterErrors = useCallback(() => {
    mapboxErrors.current = [];
    usdaErrors.current = [];
  }, []);
  // Once the Mapbox picture on screen has delivered a tile, a no-status error is patchy signal, not a dead host.
  const mapboxTileSeenRef = useRef(false);
  // Since the wait last settled: did a Mapbox error arrive, and has a fresh Mapbox tile loaded?
  const mapboxErrored = useRef(false);
  const mapboxFreshTile = useRef(false);
  const mapboxError = useCallback((fallBack: boolean) => {
    mapboxErrored.current = true;
    if (fallBack) failPicture('mapbox');
  }, [failPicture]);
  // Each Mapbox or USDA picture must show a tile within 12 s, at first load or after a switch;
  // tiles that hang without an error then fall back instead of staying blank. The picture is
  // judged only at the deadline (is any tile on screen now?), and every new tile request restarts
  // the clock, so a pan into an area that never loads still falls back. A finished tile never ends
  // the wait early, because it may belong to a view already panned away. A hidden tab loads no
  // tiles, so the wait keeps restarting while hidden and starts a full 12 s again when shown.
  useEffect(() => {
    mapboxTileSeenRef.current = false;
    mapboxErrored.current = false;
    mapboxFreshTile.current = false;
    if (!displayedPicture || displayedPicture === 'google') return;
    const isUsda = displayedPicture === 'usda';
    const sourceId = pictureSourceId(displayedPicture);
    let timer: ReturnType<typeof setTimeout>;
    let settled = false;
    const isCurrent = () => mapRef.current === pictureMap && displayedRef.current === displayedPicture;
    // After a Mapbox error, cached tiles alone may hide a dead host; they count once a fresh tile has loaded
    // in the same wait (before or after the error). Repeated errors still fall back through recordRecentError.
    const pictureShown = () => hasRenderableTiles(pictureMap, sourceId)
      && (isUsda || mapboxFreshTile.current || !mapboxErrored.current);
    const settle = () => {
      settled = true;
      mapboxErrored.current = false;
      mapboxFreshTile.current = false;
      clearTimeout(timer);
    };
    const wait = () => {
      timer = setTimeout(() => {
        if (!isCurrent()) return;
        // A pending Google switch keeps the wait alive, so the picture still falls back if that switch is abandoned.
        if (document.hidden || googleIntent.current) wait();
        else if (pictureShown()) settle();
        else if (!isUsda) mapboxError(true);
        // USDA only falls back when something else is left to show; otherwise a slow USDA stays up.
        else if (nextMapPicture(choice.current, new Set([...failedProviders.current, 'usda']), mapboxAvailable, googleAvailable)) failPicture('usda');
      }, PICTURE_DEADLINE_MS);
    };
    wait();
    const onVisible = () => {
      if (document.hidden || settled) return;
      clearTimeout(timer);
      wait();
    };
    document.addEventListener('visibilitychange', onVisible);
    const onMapboxTile = (event: MapSourceDataEvent) => {
      if (!isCurrent() || event.sourceId !== sourceId || event.tile?.state !== 'loaded') return;
      mapboxTileSeenRef.current = true;
      mapboxFreshTile.current = true;
    };
    const onTileLoading = (event: MapSourceDataEvent) => {
      if (!isCurrent() || event.sourceId !== sourceId || !event.tile) return;
      settled = false;
      clearTimeout(timer);
      wait();
    };
    const stop = () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      pictureMap?.off('remove', stop);
      pictureMap?.off('sourcedataloading', onTileLoading);
      if (!isUsda) pictureMap?.off('sourcedata', onMapboxTile);
    };
    pictureMap?.on('remove', stop);
    pictureMap?.on('sourcedataloading', onTileLoading);
    if (!isUsda) pictureMap?.on('sourcedata', onMapboxTile);
    return stop;
  }, [displayedPicture, displayedRef, failPicture, googleIntent, mapRef, mapboxError, pictureMap, choice, failedProviders, mapboxAvailable, googleAvailable]);
  const onRasterError = useCallback((event: MapPictureErrorEvent) => {
    const picture = displayedRef.current;
    if (event.sourceId === USDA_PICTURE_SOURCE_ID) {
      if (picture !== 'usda' || ((googleAvailable || mapboxAvailable) && !isUsdaRequestFailure(event.error))) return;
      if (recordRecentError(usdaErrors.current)) {
        if (googleAvailable || mapboxAvailable) failPicture('usda'); else setNotice(USDA_UNAVAILABLE_NOTICE);
      }
      return;
    }
    const tileSeen = mapboxTileSeenRef.current || (picture && picture !== 'google' && hasRenderableTiles(mapRef.current, pictureSourceId(picture)));
    if (isActiveMapboxError(event, picture, !!tileSeen)) mapboxError(recordRecentError(mapboxErrors.current));
  }, [displayedRef, failPicture, googleAvailable, mapboxAvailable, mapboxError, mapRef, setNotice]);
  return { onRasterError, resetRasterErrors };
}

export function useMapPicture({ token, googleToken, baseLayer = 'satellite', printMode = false }: UseMapPictureOptions): UseMapPictureResult {
  const mapboxToken = token || undefined;
  const mapboxAvailable = !!mapboxToken;
  const googleAvailable = !!googleToken && !printMode;
  const [savedChoice, setSavedChoice] = useState(() => readMapPicturePreference(googleAvailable ? 'google' : baseLayer));
  const requestedPicture = printMode ? 'roads' : savedChoice;
  const initialPicture = requestedPicture === 'google' || !mapboxAvailable ? 'usda' : requestedPicture;
  const [displayedPicture, setDisplayedPicture] = useState<MapPicture | null>(initialPicture);
  const [notice, setNotice] = useState<string | null>(
    missingPictureNotice(requestedPicture, googleAvailable, mapboxAvailable),
  );
  const [canRetryGoogle, setCanRetryGoogle] = useState(false);
  const [mapStyle] = useState(() => createPictureStyle(mapboxToken, initialPicture));
  const [google, setGoogle] = useState<GoogleTileRaster | null>(null);
  const [pictureMap, setPictureMap] = useState<MapLibreMap | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  // The handlers read the picture on screen now, so a late error from a hidden source is ignored.
  const displayedRef = useRef<MapPicture | null>(initialPicture);
  const choice = useRef(requestedPicture);
  const failedProviders = useRef(new Set<PictureProvider>());
  const failedGoogleRaster = useRef(false);
  const fallbackNotice = useRef<string | null>(null);
  const googleIntent = useRef(googleAvailable && requestedPicture === 'google');
  const googleRequest = useRef<AbortController | undefined>(undefined);
  const googleStarted = useRef(false);
  const googleRaster = useRef<GoogleTileRaster | undefined>(undefined);
  const googleErrors = useRef<number[]>([]);
  const renewedGoogle = useRef(false);
  const rejectedGoogle = useRef<number | undefined>(undefined);
  const viewportTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopViewportListeners = useRef<(() => void) | undefined>(undefined);
  const [watch] = useState(createPictureTileWatch);
  const stopWatching = watch.stop;

  const failPicture = useCallback((failed: PictureProvider) => {
    if (failedProviders.current.has(failed)) return;
    stopWatching();
    failedProviders.current.add(failed);
    if (failed === 'google') failedGoogleRaster.current = true;
    if (failed === 'google' && choice.current === 'google') setCanRetryGoogle(true);
    const next = nextMapPicture(choice.current, failedProviders.current, mapboxAvailable, googleAvailable);
    const loadsGoogle = next === 'google';
    googleIntent.current = loadsGoogle;
    googleStarted.current = false;
    clearTimeout(viewportTimer.current);
    googleRequest.current?.abort();
    displayedRef.current = loadsGoogle ? null : next;
    fallbackNotice.current = unavailablePicture(failed, next);
    setDisplayedPicture(displayedRef.current);
    setNotice(loadsGoogle ? `${PROVIDER_NAMES[failed]} picture unavailable — loading Google` : fallbackNotice.current);
  }, [googleAvailable, mapboxAvailable, stopWatching]);
  const { onRasterError, resetRasterErrors } = useRasterTileMonitor(displayedPicture, { displayedRef, mapRef, pictureMap, failPicture, googleIntent, choice, failedProviders, mapboxAvailable, googleAvailable, setNotice });

  const pictureReady = useCallback((provider: PictureProvider) => { if (provider === 'google') renewedGoogle.current = false; }, []);

  const applyPicture = useCallback((map: MapLibreMap, picture: MapPicture | null, raster?: GoogleTileRaster) => {
    watch.start(map, picture, raster, failPicture, pictureReady);
    if (mapboxAvailable) applyExtraMapboxPictures(map, picture);
    applyDisplayedPicture(map, picture, picture === 'satellite' ? mapboxToken : undefined, raster);
  }, [failPicture, mapboxAvailable, mapboxToken, pictureReady, watch]);

  const showGoogle = useCallback(async (rejected?: GoogleTileSession) => {
    const map = mapRef.current;
    if (!map || !googleToken || !googleIntent.current) return;
    googleStarted.current = true;
    googleRequest.current?.abort();
    const request = new AbortController();
    googleRequest.current = request;
    const isCurrent = () => googleIntent.current && !request.signal.aborted && mapRef.current === map;
    try {
      let session = await getGoogleTileSession(googleToken, rejected);
      if (!isCurrent()) return;
      const viewportFor = (current: GoogleTileSession) => readGoogleViewport(map, googleToken, current, request.signal);
      const viewport = await viewportFor(session).catch(async (error: unknown) => {
        if (!(error instanceof GoogleTileRequestError) || !isCurrent()) throw error;
        if (error.expired && !renewedGoogle.current) {
          renewedGoogle.current = true;
          session = await getGoogleTileSession(googleToken, session);
          return isCurrent() ? viewportFor(session) : null;
        }
        // Bound a dropped-connection retry. Fresh viewport credit is still required.
        if (displayedRef.current === 'google' && (error.status === null || error.status >= 500)) return readGoogleViewport(map, googleToken, session, request.signal, 1_000);
        throw error;
      });
      if (!isCurrent() || !viewport) return;
      const raster = { session, ...viewport };
      googleRaster.current = raster;
      displayedRef.current = 'google';
      setGoogle(raster);
      setDisplayedPicture('google');
      setNotice(fallbackNotice.current);
    } catch {
      if (isCurrent()) failPicture('google');
    }
  }, [failPicture, googleToken]);

  const updateViewport = useCallback(() => {
    if (!googleIntent.current || !googleStarted.current) return;
    googleRequest.current?.abort();
    clearTimeout(viewportTimer.current);
    viewportTimer.current = setTimeout(() => {
      if (googleIntent.current && googleStarted.current) void showGoogle();
    }, VIEWPORT_SETTLE_MS);
  }, [showGoogle]);

  // Called when the map is created and again on load. A choice made before the style is ready is
  // applied as soon as the style arrives, without waiting for picture tiles (which may hang).
  const onMapLoad = useCallback((map: MapLibreMap) => {
    if (mapRef.current !== map) {
      setPictureMap(map);
      resetRasterErrors();
    }
    if (mapRef.current !== map || !stopViewportListeners.current) {
      stopViewportListeners.current?.();
      stopViewportListeners.current = listenForViewportUpdates(map, updateViewport);
    }
    mapRef.current = map;
    const apply = () => {
      if (mapRef.current !== map) return;
      applyPicture(map, displayedRef.current, googleRaster.current);
      if (googleIntent.current && !googleStarted.current) void showGoogle();
    };
    if (map.getLayer(USDA_PICTURE_LAYER_ID)) apply();
    else map.once('styledata', apply);
  }, [applyPicture, resetRasterErrors, showGoogle, updateViewport]);

  const onGoogleTileError = useCallback((error: unknown) => {
    if (displayedRef.current !== 'google' || !googleIntent.current) return;
    if (!(error instanceof GoogleTileRequestError) || error.generation !== googleRaster.current?.session.generation) return;
    if (rejectedGoogle.current === error.generation) return;
    if (error.expired && !renewedGoogle.current) {
      renewedGoogle.current = true;
      rejectedGoogle.current = error.generation;
      stopWatching();
      void showGoogle(googleRaster.current?.session);
    } else if (recordRecentError(googleErrors.current)) failPicture('google');
  }, [failPicture, showGoogle, stopWatching]);

  const onError = useCallback((event: MapPictureErrorEvent) => {
    if (event.target && mapRef.current && event.target !== mapRef.current) return;
    if (event.sourceId === GOOGLE_PICTURE_SOURCE_ID) return onGoogleTileError(event.error);
    onRasterError(event);
  }, [onGoogleTileError, onRasterError]);

  const selectPicture = useCallback((picture: MapPicture) => {
    if (printMode || (picture === 'google' ? !googleAvailable : picture !== 'usda' && !mapboxAvailable)) return;
    if (picture === 'google' && failedGoogleRaster.current && mapRef.current) {
      // Drop this map's failed tile cache without invalidating the other maps' Google session.
      failedGoogleRaster.current = false;
      watch.reset();
      removeGoogleRaster(mapRef.current);
    }
    setSavedChoice(picture);
    saveMapPicturePreference(picture);
    stopWatching();
    choice.current = picture;
    failedProviders.current.clear();
    setCanRetryGoogle(false);
    fallbackNotice.current = null;
    clearTimeout(viewportTimer.current);
    googleRequest.current?.abort();
    googleIntent.current = picture === 'google';
    googleStarted.current = false;
    renewedGoogle.current = false;
    rejectedGoogle.current = undefined;
    googleErrors.current = [];
    resetRasterErrors();
    if (picture === 'google') {
      setNotice('Loading Google picture…');
      if (mapRef.current?.getLayer(USDA_PICTURE_LAYER_ID)) void showGoogle();
      return;
    }
    displayedRef.current = picture;
    setDisplayedPicture(picture);
    setNotice(null);
  }, [googleAvailable, mapboxAvailable, printMode, resetRasterErrors, showGoogle, stopWatching, watch]);

  useEffect(() => {
    const onResume = () => { if (document.visibilityState === 'visible') updateViewport(); };
    document.addEventListener('visibilitychange', onResume);
    return () => {
      document.removeEventListener('visibilitychange', onResume);
      stopViewportListeners.current?.();
      stopViewportListeners.current = undefined;
      clearTimeout(viewportTimer.current);
      stopWatching();
      googleRequest.current?.abort();
      googleStarted.current = false;
    };
  }, [updateViewport, stopWatching]);

  useEffect(() => {
    displayedRef.current = displayedPicture;
    const map = mapRef.current;
    if (!map?.getLayer(USDA_PICTURE_LAYER_ID)) return;
    applyPicture(map, displayedPicture, google ?? undefined);
    if (googleIntent.current && !googleStarted.current) void showGoogle();
  }, [applyPicture, displayedPicture, google, showGoogle]);

  return {
    mapStyle,
    displayedPicture,
    mapboxAvailable,
    googleAvailable,
    googleCredit: displayedPicture === 'google' ? google?.credit ?? null : null,
    notice,
    onMapLoad,
    onError,
    selectPicture,
    retryGoogle: canRetryGoogle ? () => selectPicture('google') : undefined,
  };
}
