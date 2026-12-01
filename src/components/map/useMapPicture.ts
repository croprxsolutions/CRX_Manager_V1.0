import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { Map as MapLibreMap, RasterTileSource, StyleSpecification } from 'maplibre-gl';
import type { MapPicture } from './mapPreferences';
import { readMapPicturePreference, saveMapPicturePreference } from './mapPreferences';
import { applyDisplayedPicture, createBlankMapStyle, createPictureTileWatch, GOOGLE_PICTURE_SOURCE_ID, isMapboxTileError, MAPBOX_PICTURE_SOURCE_ID, mapboxTileTemplate, nextMapPicture, pictureProvider, removeGoogleRaster, USDA_PICTURE_LAYER_ID, USDA_PICTURE_SOURCE_ID, type MapboxPicture, type PictureProvider } from './mapPicture';
import { feedbackHref } from './mapCredits';
import { getGoogleTileViewport, getGoogleTileSession, GoogleTileRequestError, type GoogleTileRaster, type GoogleTileSession } from './googleTileSession';

const FALLBACK_WINDOW_MS = 10_000;
const VIEWPORT_SETTLE_MS = 200;
const USDA_UNAVAILABLE_NOTICE = 'USDA aerial unavailable — field outlines remain visible';
const PROVIDER_NAMES = { google: 'Google', usda: 'USDA', mapbox: 'Mapbox' };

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
  if (!isMapboxTileError(event) || !picture || picture === 'usda' || picture === 'google') return false;
  const status = event.error?.status ?? event.error?.statusCode;
  // Once the picture on screen has delivered a tile, a network error without a status is patchy signal.
  if (tileSeen && (status == null || status === 0)) return false;
  const url = event.error?.url;
  // Ignore an error from a Mapbox style the user already left.
  return !url || url.startsWith(mapboxTileTemplate(picture, '').split('/tiles/')[0] + '/');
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
  return () => {
    map.off('moveend', update);
    map.off('resize', update);
  };
}

function listenForPictureEvents(map: MapLibreMap, settled: MutableRefObject<(event: { sourceId?: string; tile?: unknown }) => void>) {
  map.on('sourcedata', (event) => settled.current(event));
  // "Improve this map" gets the position when it is pressed; a move listener here broke corner
  // drags. mousedown covers middle-click and the right-click menu; click, contextmenu and focusin cover the keyboard.
  const setFeedbackHref = (event: Event) => {
    const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a.crx-mapbox-feedback');
    if (!link) return;
    const center = map.getCenter();
    link.href = feedbackHref(center.lng, center.lat, map.getZoom());
  };
  map.getContainer().addEventListener('mousedown', setFeedbackHref);
  map.getContainer().addEventListener('click', setFeedbackHref);
  // The keyboard context menu fires contextmenu with no mouse position; Tab focus does not bubble, so use focusin.
  map.getContainer().addEventListener('contextmenu', setFeedbackHref);
  map.getContainer().addEventListener('focusin', setFeedbackHref);
}

interface TileWaitContext {
  displayedRef: MutableRefObject<MapPicture | null>;
  mapRef: MutableRefObject<MapLibreMap | null>;
  failPicture: (provider: PictureProvider) => void;
  googleIntent: MutableRefObject<boolean>;
  mapboxToken: string | undefined;
  choice: MutableRefObject<MapPicture>;
  failedProviders: MutableRefObject<Set<PictureProvider>>;
  mapboxAvailable: boolean;
  googleAvailable: boolean;
}

function useMapboxTileWait(displayedPicture: MapPicture | null, context: TileWaitContext) {
  const { displayedRef, mapRef, failPicture, googleIntent, mapboxToken, choice, failedProviders, mapboxAvailable, googleAvailable } = context;
  // Once the Mapbox picture on screen has delivered a tile, a no-status error is patchy signal, not a dead host.
  const mapboxTileSeenRef = useRef(false);
  // The last Mapbox picture that delivered a tile; returning to it may reuse cached tiles with no new event.
  const lastTiledPictureRef = useRef<MapPicture | null>(null);
  // Same for USDA, which has one picture and one source.
  const usdaTiledRef = useRef(false);
  // Ends the wait for the picture now on screen; a map created later wires it on first sight.
  const pictureSettledRef = useRef<(event: { sourceId?: string; tile?: unknown }) => void>(() => {});
  // Any real Mapbox error means the picture can no longer be trusted from cache.
  const mapboxError = useCallback((fallBack: boolean) => {
    lastTiledPictureRef.current = null;
    if (fallBack) failPicture('mapbox');
  }, [failPicture]);
  // Each Mapbox or USDA picture must deliver a tile within 12 s, at first load or after a switch;
  // tiles that hang without an error then fall back instead of staying blank. Panning does not
  // count against it: any arriving tile of that picture ends the wait. A hidden tab loads no
  // tiles, so the wait keeps restarting while hidden and starts a full 12 s again when shown.
  useEffect(() => {
    mapboxTileSeenRef.current = false;
    const provider = displayedPicture ? pictureProvider(displayedPicture) : null;
    if (!displayedPicture || (provider !== 'mapbox' && provider !== 'usda')) return;
    const isUsda = provider === 'usda';
    const sourceId = isUsda ? USDA_PICTURE_SOURCE_ID : MAPBOX_PICTURE_SOURCE_ID;
    let timer: ReturnType<typeof setTimeout>;
    let tileSeen = false;
    const wait = () => {
      timer = setTimeout(() => {
        const map = mapRef.current;
        // Tiles reused from cache (e.g. Satellite -> USDA -> Satellite) send no new tile event. Only trust
        // that for a picture that already delivered a tile: MapLibre also counts failed tiles as loaded.
        const wasTiled = isUsda ? usdaTiledRef.current : lastTiledPictureRef.current === displayedPicture;
        const cached = wasTiled && !!map?.getSource(sourceId) && map.isSourceLoaded(sourceId);
        // A pending Google switch keeps the wait alive, so the picture still falls back if that switch is abandoned.
        if (document.hidden || googleIntent.current) wait();
        else if (displayedRef.current !== displayedPicture || cached) return;
        else if (!isUsda) mapboxError(true);
        // USDA only falls back when something else is left to show; otherwise a slow USDA stays up.
        else if (nextMapPicture(choice.current, new Set([...failedProviders.current, 'usda']), mapboxAvailable, googleAvailable)) failPicture('usda');
      }, 12_000);
    };
    wait();
    const onVisible = () => {
      if (document.hidden || tileSeen) return;
      clearTimeout(timer);
      wait();
    };
    document.addEventListener('visibilitychange', onVisible);
    pictureSettledRef.current = (event) => {
      if (event.sourceId !== sourceId || !event.tile) return;
      // A late tile of the Mapbox picture just left must not count for this one: the source still
      // carries the old picture's address until the switch is applied.
      // shortcut: a tile event has no URL, so an old-picture tile arriving after setTiles still counts; MapLibre aborts those requests on setTiles, upgrade if it is seen.
      const current = mapRef.current?.getSource<RasterTileSource>(sourceId)?.tiles?.[0];
      if (!isUsda && mapboxToken && current && current !== mapboxTileTemplate(displayedPicture as MapboxPicture, mapboxToken)) return;
      tileSeen = true;
      if (isUsda) usdaTiledRef.current = true;
      else {
        mapboxTileSeenRef.current = true;
        lastTiledPictureRef.current = displayedPicture;
      }
      clearTimeout(timer);
    };
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      pictureSettledRef.current = () => {};
    };
  }, [displayedPicture, displayedRef, failPicture, googleIntent, mapRef, mapboxError, mapboxToken, choice, failedProviders, mapboxAvailable, googleAvailable]);
  return { mapboxError, mapboxTileSeenRef, pictureSettledRef, usdaTiledRef };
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
  const [mapStyle] = useState(() => createBlankMapStyle(mapboxToken, initialPicture));
  const [google, setGoogle] = useState<GoogleTileRaster | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  // The handlers read the picture on screen now, so a late error from a hidden source is ignored.
  const displayedRef = useRef<MapPicture | null>(initialPicture);
  const mapboxErrorsRef = useRef<number[]>([]);
  const usdaErrorsRef = useRef<number[]>([]);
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
  const { mapboxError, mapboxTileSeenRef, pictureSettledRef, usdaTiledRef } = useMapboxTileWait(displayedPicture, { displayedRef, mapRef, failPicture, googleIntent, mapboxToken, choice, failedProviders, mapboxAvailable, googleAvailable });

  const pictureReady = useCallback((provider: PictureProvider) => { if (provider === 'google') renewedGoogle.current = false; }, []);

  const applyPicture = useCallback((map: MapLibreMap, picture: MapPicture | null, raster?: GoogleTileRaster) => {
    watch.start(map, picture, raster, failPicture, pictureReady);
    applyDisplayedPicture(map, picture, mapboxToken, raster);
  }, [failPicture, mapboxToken, pictureReady, watch]);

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
    if (mapRef.current !== map) listenForPictureEvents(map, pictureSettledRef);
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
  }, [applyPicture, pictureSettledRef, showGoogle, updateViewport]);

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
    if (event.sourceId === GOOGLE_PICTURE_SOURCE_ID) return onGoogleTileError(event.error);
    if (event.sourceId === 'crx-usda-picture') {
      if (displayedRef.current !== 'usda' || ((googleAvailable || mapboxAvailable) && !isUsdaRequestFailure(event.error))) return;
      // A past USDA success must not hide a later hang: cached tiles can no longer be trusted.
      usdaTiledRef.current = false;
      if (recordRecentError(usdaErrorsRef.current)) {
        if (googleAvailable || mapboxAvailable) failPicture('usda');
        else setNotice(USDA_UNAVAILABLE_NOTICE);
      }
      return;
    }
    // Any 3 Mapbox errors inside a rolling 10 s window, before or after load, while Mapbox is shown.
    if (isActiveMapboxError(event, displayedRef.current, mapboxTileSeenRef.current)) mapboxError(recordRecentError(mapboxErrorsRef.current));
  }, [failPicture, googleAvailable, mapboxAvailable, mapboxError, mapboxTileSeenRef, onGoogleTileError, usdaTiledRef]);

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
    mapboxErrorsRef.current = [];
    usdaErrorsRef.current = [];
    if (picture === 'google') {
      setNotice('Loading Google picture…');
      if (mapRef.current?.getLayer(USDA_PICTURE_LAYER_ID)) void showGoogle();
      return;
    }
    displayedRef.current = picture;
    setDisplayedPicture(picture);
    setNotice(null);
  }, [googleAvailable, mapboxAvailable, printMode, showGoogle, stopWatching, watch]);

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
