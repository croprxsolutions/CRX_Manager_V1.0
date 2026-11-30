import { useCallback, useEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl';
import type { MapPicture } from './mapPreferences';
import { readMapPicturePreference, saveMapPicturePreference } from './mapPreferences';
import { applyDisplayedPicture, createBlankMapStyle, createPictureTileWatch, GOOGLE_PICTURE_SOURCE_ID, isMapboxHttpTileError, mapboxTileTemplate, nextMapPicture, pictureProvider, removeGoogleRaster, USDA_PICTURE_LAYER_ID, type PictureProvider } from './mapPicture';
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

function isActiveMapboxError(event: MapPictureErrorEvent, picture: MapPicture | null) {
  if (!isMapboxHttpTileError(event) || !picture || picture === 'usda' || picture === 'google') return false;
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

  const pictureReady = useCallback((provider: PictureProvider) => {
    if (provider === 'google') renewedGoogle.current = false;
  }, []);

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
  }, [applyPicture, showGoogle, updateViewport]);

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
      if (displayedRef.current !== 'usda' || (googleAvailable && !isUsdaRequestFailure(event.error))) return;
      if (recordRecentError(usdaErrorsRef.current)) {
        if (googleAvailable) failPicture('usda');
        else setNotice(USDA_UNAVAILABLE_NOTICE);
      }
      return;
    }
    // Any 3 Mapbox errors inside a rolling 10 s window, before or after load, while Mapbox is shown.
    if (isActiveMapboxError(event, displayedRef.current) && recordRecentError(mapboxErrorsRef.current)) failPicture('mapbox');
  }, [failPicture, googleAvailable, onGoogleTileError]);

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
