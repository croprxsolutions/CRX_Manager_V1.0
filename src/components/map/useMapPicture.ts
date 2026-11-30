import { useCallback, useEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl';
import type { MapPicture } from './mapPreferences';
import { readMapPicturePreference, saveMapPicturePreference } from './mapPreferences';
import { applyDisplayedPicture, createBlankMapStyle, isMapboxTileError, MAPBOX_PICTURE_SOURCE_ID, mapboxTileTemplate, USDA_PICTURE_LAYER_ID } from './mapPicture';
import { feedbackHref } from './mapCredits';

const MAPBOX_FALLBACK_NOTICE = 'Mapbox picture unavailable — showing USDA';
const USDA_FALLBACK_NOTICE = 'USDA aerial unavailable — showing Mapbox';
const USDA_UNAVAILABLE_NOTICE = 'USDA aerial unavailable — field outlines remain visible';
const FALLBACK_WINDOW_MS = 10_000;

interface UseMapPictureOptions {
  token?: string;
  baseLayer?: MapPicture;
  printMode?: boolean;
}

interface MapPictureErrorEvent {
  sourceId?: string;
  error?: { status?: number; statusCode?: number; url?: string };
}

interface UseMapPictureResult {
  mapStyle: StyleSpecification;
  displayedPicture: MapPicture;
  mapboxAvailable: boolean;
  notice: string | null;
  onMapLoad: (map: MapLibreMap) => void;
  onError: (event: MapPictureErrorEvent) => void;
  selectPicture: (picture: MapPicture) => void;
}

/** Adds an error now; true once 3 fall inside the rolling window. Mutates the list in place. */
function recordRecentError(times: number[]): boolean {
  const now = Date.now();
  const recent = times.filter((at) => now - at <= FALLBACK_WINDOW_MS);
  recent.push(now);
  times.splice(0, times.length, ...recent);
  return recent.length >= 3;
}

export function useMapPicture({ token, baseLayer = 'satellite', printMode = false }: UseMapPictureOptions): UseMapPictureResult {
  const mapboxToken = token || undefined;
  const mapboxAvailable = !!mapboxToken;
  const [savedChoice, setSavedChoice] = useState(() => readMapPicturePreference(baseLayer));
  const requestedPicture = printMode ? 'roads' : savedChoice;
  const initialPicture = mapboxAvailable ? requestedPicture : 'usda';
  const [displayedPicture, setDisplayedPicture] = useState<MapPicture>(initialPicture);
  const [notice, setNotice] = useState<string | null>(
    !mapboxAvailable && requestedPicture !== 'usda' ? MAPBOX_FALLBACK_NOTICE : null,
  );
  const [mapStyle] = useState(() => createBlankMapStyle(mapboxToken, initialPicture));
  const mapRef = useRef<MapLibreMap | null>(null);
  // The handlers read the picture on screen now, so a late error from a hidden source is ignored.
  const displayedRef = useRef<MapPicture>(initialPicture);
  const mapboxErrorsRef = useRef<number[]>([]);
  const usdaErrorsRef = useRef<number[]>([]);
  const mapboxFailedRef = useRef(false);
  const usdaFailedRef = useRef(false);
  // Once the Mapbox picture on screen has delivered a tile, a no-status error is patchy signal, not a dead host.
  const mapboxTileSeenRef = useRef(false);
  // The last Mapbox picture that delivered a tile; returning to it may reuse cached tiles with no new event.
  const lastTiledPictureRef = useRef<MapPicture | null>(null);
  // Ends the wait for the Mapbox picture now on screen; a map created later wires it on first sight.
  const pictureSettledRef = useRef<(event: { sourceId?: string; tile?: unknown }) => void>(() => {});
  const fallbackToUsda = useCallback(() => {
    mapboxFailedRef.current = true;
    lastTiledPictureRef.current = null;
    if (usdaFailedRef.current) {
      displayedRef.current = 'usda';
      setDisplayedPicture('usda');
      setNotice(USDA_UNAVAILABLE_NOTICE);
      return;
    }
    displayedRef.current = 'usda';
    setDisplayedPicture('usda');
    setNotice(MAPBOX_FALLBACK_NOTICE);
  }, []);

  // Called when the map is created and again on load. A choice made before the style is ready is
  // applied as soon as the style arrives, without waiting for picture tiles (which may hang).
  const onMapLoad = useCallback((map: MapLibreMap) => {
    const firstSight = mapRef.current !== map;
    mapRef.current = map;
    if (firstSight) {
      map.on('sourcedata', (event) => pictureSettledRef.current(event));
      // "Improve this map" gets the position when it is pressed; a move listener here broke corner
      // drags. mousedown covers middle-click and the right-click menu; click covers the keyboard.
      const setFeedbackHref = (event: Event) => {
        const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a.crx-mapbox-feedback');
        if (!link) return;
        const center = map.getCenter();
        link.href = feedbackHref(center.lng, center.lat, map.getZoom());
      };
      map.getContainer().addEventListener('mousedown', setFeedbackHref);
      map.getContainer().addEventListener('click', setFeedbackHref);
    }
    const apply = () => applyDisplayedPicture(map, displayedRef.current, mapboxToken);
    if (map.getLayer(USDA_PICTURE_LAYER_ID)) apply();
    else map.once('styledata', apply);
  }, [mapboxToken]);

  const onError = useCallback((event: MapPictureErrorEvent) => {
    if (event.sourceId === 'crx-usda-picture') {
      // Same 3-in-10 s rule as Mapbox, so one dropped tile does not leave a lasting notice.
      if (displayedRef.current === 'usda' && recordRecentError(usdaErrorsRef.current)) {
        usdaFailedRef.current = true;
        if (mapboxToken && !mapboxFailedRef.current) {
          const next = savedChoice === 'usda' ? 'satellite' : savedChoice;
          displayedRef.current = next;
          setDisplayedPicture(next);
          setNotice(USDA_FALLBACK_NOTICE);
        } else setNotice(USDA_UNAVAILABLE_NOTICE);
      }
      return;
    }
    if (!isMapboxTileError(event)) return;
    // Any 3 Mapbox errors inside a rolling 10 s window, before or after load, while Mapbox is shown.
    if (displayedRef.current === 'usda') return;
    const status = event.error?.status ?? event.error?.statusCode;
    if (mapboxTileSeenRef.current && (status == null || status === 0)) return;
    // A late error from a Mapbox style the user already switched away from does not count.
    const url = event.error?.url;
    if (url && !url.startsWith(mapboxTileTemplate(displayedRef.current, '').split('/tiles/')[0] + '/')) return;
    if (recordRecentError(mapboxErrorsRef.current)) {
      fallbackToUsda();
    }
  }, [fallbackToUsda, mapboxToken, savedChoice]);

  const selectPicture = useCallback((picture: MapPicture) => {
    if (printMode || (picture !== 'usda' && !mapboxAvailable)) return;
    setSavedChoice(picture);
    saveMapPicturePreference(picture);
    displayedRef.current = picture;
    setDisplayedPicture(picture);
    setNotice(null);
    mapboxErrorsRef.current = [];
    usdaErrorsRef.current = [];
    // A deliberate choice gives both pictures a fresh chance to fall back.
    mapboxFailedRef.current = false;
    usdaFailedRef.current = false;
  }, [mapboxAvailable, printMode]);

  useEffect(() => {
    displayedRef.current = displayedPicture;
    if (mapRef.current) applyDisplayedPicture(mapRef.current, displayedPicture, mapboxToken);
  }, [displayedPicture, mapboxToken]);

  // Each Mapbox picture must deliver a tile within 12 s, at first load or after a switch; tiles
  // that hang without an error then fall back to USDA instead of staying blank. Panning does not
  // count against it: any arriving Mapbox tile ends the wait. A hidden tab loads no tiles, so the
  // wait keeps restarting while hidden and starts a full 12 s again when the tab is shown.
  useEffect(() => {
    mapboxTileSeenRef.current = false;
    if (displayedPicture === 'usda') return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(() => {
        const map = mapRef.current;
        // Tiles reused from cache (e.g. Satellite -> USDA -> Satellite) send no new tile event. Only trust
        // that for a picture that already delivered a tile: MapLibre also counts failed tiles as loaded.
        const cached = lastTiledPictureRef.current === displayedPicture
          && !!map?.getSource(MAPBOX_PICTURE_SOURCE_ID) && map.isSourceLoaded(MAPBOX_PICTURE_SOURCE_ID);
        if (document.hidden) wait();
        else if (displayedRef.current === displayedPicture && !cached) fallbackToUsda();
      }, 12_000);
    };
    wait();
    const onVisible = () => {
      if (document.hidden || mapboxTileSeenRef.current) return;
      clearTimeout(timer);
      wait();
    };
    document.addEventListener('visibilitychange', onVisible);
    pictureSettledRef.current = (event) => {
      if (event.sourceId !== MAPBOX_PICTURE_SOURCE_ID || !event.tile) return;
      mapboxTileSeenRef.current = true;
      lastTiledPictureRef.current = displayedPicture;
      clearTimeout(timer);
    };
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      pictureSettledRef.current = () => {};
    };
  }, [displayedPicture, fallbackToUsda]);

  return {
    mapStyle,
    displayedPicture,
    mapboxAvailable,
    notice,
    onMapLoad,
    onError,
    selectPicture,
  };
}
