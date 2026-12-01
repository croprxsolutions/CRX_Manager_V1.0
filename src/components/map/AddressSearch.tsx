import { useContext, useLayoutEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { MapPictureContext } from './MapPictureContext';
import { useAddressSearch } from './useAddressSearch';

interface AddressSearchProps {
  onSelect: (longitude: number, latitude: number) => void;
  onFocusChange?: (focused: boolean) => void;
}

const RESULTS_BUTTON = 'w-full text-left px-3 py-2 text-sm text-gray-700 hover:bg-gray-100 border-b last:border-b-0';

// Safari can blur the input without focusing the pressed button before the click.
const keepSearchFocused = (event: PointerEvent<HTMLButtonElement>) => { event.preventDefault(); };

function SearchResults({ search, focusInput }: { search: ReturnType<typeof useAddressSearch>; focusInput: () => void }) {
  const { state, chooseGoogle, chooseMapbox } = search;
  if (!state) return null;
  const panel = (children: ReactNode) => (
    <div className="mt-1 bg-white rounded-lg shadow-lg border max-h-48 overflow-y-auto">{children}</div>
  );
  if (state === 'failed') return panel(<p role="status" className="px-3 py-2 text-sm text-red-700">Search failed. Try again.</p>);
  if (state === 'invalid-coordinates') return panel(<p role="status" className="px-3 py-2 text-sm text-red-700">Enter latitude from −90 to 90 and longitude from −180 to 180.</p>);
  if (!state.matches.length) return panel(<p role="status" className="px-3 py-2 text-sm text-gray-600">No matches found</p>);
  if (state.provider === 'mapbox') return panel(<>{state.matches.map((result) => (
    <button key={`${result.label}-${result.center.join(',')}`} type="button" onPointerDown={keepSearchFocused} onClick={() => { focusInput(); chooseMapbox(result); }} className={RESULTS_BUTTON}>
      {result.label}
    </button>
  ))}<a className="block px-3 py-1.5 text-xs text-gray-700 underline" href="https://www.mapbox.com/about/maps/" target="_blank" rel="noopener noreferrer">© Mapbox</a></>);
  return panel(<>
    {state.matches.map((result) => (
      <button key={result.placeId} type="button" onPointerDown={keepSearchFocused} onClick={() => { focusInput(); chooseGoogle(result); }} className={RESULTS_BUTTON}>
        {result.label}
      </button>
    ))}
    <img src="/google-maps-attribution.svg" alt="Google Maps" className="m-2.5 h-[18px] w-auto" />
  </>);
}

function AddressSearchInput({ onSelect, onFocusChange, googleKey }: AddressSearchProps & { googleKey?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const search = useAddressSearch(googleKey, (lng, lat) => {
    input.current?.blur();
    onFocusChange?.(false);
    onSelect(lng, lat);
  });
  const focusInput = () => input.current?.focus({ preventScroll: true });
  useLayoutEffect(() => () => onFocusChange?.(false), [onFocusChange]);
  return (
    <div
      className="absolute top-4 left-14 z-10 w-64 sm:w-80 max-[480px]:top-2.5 max-[480px]:right-14 max-[480px]:w-auto max-[480px]:max-w-48"
      onFocus={() => onFocusChange?.(true)}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        search.abandon();
        onFocusChange?.(false);
      }}
    >
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
        <input
          ref={input}
          type="text"
          value={search.query}
          aria-label="Search address or coordinates"
          onChange={(e) => search.change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); search.submit(); }
            if (e.key === 'Escape') search.abandon();
          }}
          placeholder="Search address or coordinates..."
          className="w-full pl-9 pr-8 py-2 bg-white rounded-lg shadow-md border-0 text-sm focus:ring-2 focus:ring-crx-green focus:outline-none"
        />
        {search.query && (
          <button
            type="button"
            aria-label="Clear address or coordinates"
            onPointerDown={keepSearchFocused}
            onClick={() => { focusInput(); search.clear(); }}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
      <SearchResults search={search} focusInput={focusInput} />
      {search.credits.length > 0 && (
        <ul aria-label="Place data credits" className="mt-1 bg-white px-2 py-1 text-xs text-gray-800">
          {search.credits.map(({ name, url }) => (
            <li key={`${name}-${url}`}>
              {url ? <a className="underline" href={url} target="_blank" rel="noopener noreferrer">{name}</a> : name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function AddressSearch(props: AddressSearchProps) {
  const picture = useContext(MapPictureContext);
  const googleKey = picture === 'google' ? import.meta.env.VITE_GOOGLE_PLACES_KEY : undefined;
  return <AddressSearchInput {...props} googleKey={googleKey} />;
}
