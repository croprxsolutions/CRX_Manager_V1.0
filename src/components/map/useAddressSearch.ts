import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { parseAddressCoordinates, searchMapboxAddresses, type MapboxAddressResult } from './addressSearchProviders';
import { autocompleteGooglePlaces, locateGooglePlace, type GooglePlacePrediction } from './googlePlaces';

const SEARCH_BUDGET_MS = 6_000;
const GOOGLE_ATTEMPT_MS = 2_500;
const SEARCH_DEBOUNCE_MS = 300;

type SearchResults = { provider: 'google'; matches: GooglePlacePrediction[] } | { provider: 'mapbox'; matches: MapboxAddressResult[] };
type SearchState = SearchResults | 'failed' | 'invalid-coordinates' | null;
type PlaceCredits = Awaited<ReturnType<typeof locateGooglePlace>>['attributions'];

async function withinSearchBudget<T>(signal: AbortSignal, duration: number, work: (signal: AbortSignal) => Promise<T>) {
  if (signal.aborted) throw new Error('Search cancelled');
  const request = new AbortController();
  const cancel = () => request.abort();
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, duration);
  try {
    return await work(request.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

async function googleOrMapbox<T>(
  request: AbortController, text: string, google?: (signal: AbortSignal) => Promise<T>,
): Promise<T | Extract<SearchResults, { provider: 'mapbox' }>> {
  return withinSearchBudget(request.signal, SEARCH_BUDGET_MS, async (signal) => {
    if (google) {
      try { return await withinSearchBudget(signal, GOOGLE_ATTEMPT_MS, google); }
      catch { if (signal.aborted) throw new Error('Search cancelled'); }
    }
    return { provider: 'mapbox', matches: await searchMapboxAddresses(text, signal) };
  });
}

export function useAddressSearch(googleKey: string | undefined, onSelect: (lng: number, lat: number) => void) {
  const [query, setQuery] = useState('');
  const [state, setState] = useState<SearchState>(null);
  const [credits, setCredits] = useState<PlaceCredits>([]);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<AbortController | undefined>(undefined);
  const session = useRef<string | undefined>(undefined);

  const stopRequest = useCallback(() => {
    clearTimeout(debounce.current);
    debounce.current = undefined;
    pending.current?.abort();
    pending.current = undefined;
  }, []);

  const abandon = useCallback(() => {
    stopRequest();
    session.current = undefined;
    setState(null);
  }, [stopRequest]);

  useLayoutEffect(() => stopRequest, [stopRequest]);

  function clear() {
    abandon();
    setQuery('');
    setCredits([]);
  }

  function run<T>(work: (request: AbortController) => Promise<T>, accept: (result: T) => void) {
    const request = new AbortController();
    pending.current = request;
    void work(request).then((result) => {
      if (!request.signal.aborted) accept(result);
    }).catch(() => {
      if (!request.signal.aborted) setState('failed');
    }).finally(() => {
      if (pending.current === request) pending.current = undefined;
    });
  }

  function change(value: string) {
    stopRequest();
    setQuery(value);
    setState(null);
    setCredits([]);
    const text = value.trim();
    if (text.length < 3 || parseAddressCoordinates(text) !== undefined) {
      session.current = undefined;
      return;
    }
    const google = googleKey ? async (signal: AbortSignal) => {
      const token = session.current ??= crypto.randomUUID();
      const matches = await autocompleteGooglePlaces(googleKey, text, token, signal);
      return { provider: 'google' as const, matches };
    } : undefined;
    debounce.current = setTimeout(() => {
      debounce.current = undefined;
      run((request) => googleOrMapbox(request, text, google), setState);
    }, SEARCH_DEBOUNCE_MS);
  }

  function chooseMapbox(result: MapboxAddressResult) {
    abandon();
    setQuery(result.label);
    setCredits([{ name: '© Mapbox', url: 'https://www.mapbox.com/about/maps/' }]);
    onSelect(...result.center);
  }

  function chooseGoogle(result: GooglePlacePrediction) {
    const token = session.current;
    if (!googleKey || !token) return;
    abandon();
    run((request) => googleOrMapbox(request, query.trim(), (signal) =>
      locateGooglePlace(googleKey, result.placeId, token, signal)), (response) => {
      if ('provider' in response) {
        setState(response);
      } else {
        setQuery('');
        setCredits(response.attributions);
        onSelect(response.lng, response.lat);
      }
    });
  }

  function submit() {
    const center = parseAddressCoordinates(query.trim());
    if (center === null) { setState('invalid-coordinates'); return; }
    if (center) { abandon(); onSelect(...center); return; }
    if (!debounce.current && !pending.current && (!state || state === 'failed')) { change(query); return; }
    if (!state || typeof state === 'string' || !state.matches.length) return;
    if (state.provider === 'google') chooseGoogle(state.matches[0]);
    else chooseMapbox(state.matches[0]);
  }

  const restartForProvider = useEffectEvent(() => {
    const wasSearching = debounce.current !== undefined || pending.current !== undefined || (state !== null && typeof state === 'object');
    abandon();
    if (wasSearching) change(query);
    else if (!query) setCredits([]);
  });
  useLayoutEffect(() => { restartForProvider(); }, [googleKey]);

  return { query, state, credits, change, clear, abandon, submit, chooseMapbox, chooseGoogle };
}
