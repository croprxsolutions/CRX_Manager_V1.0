import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { MapPictureContext } from './MapPictureContext';

let AddressSearch: typeof import('./AddressSearch').default;
const fetchAddress = vi.fn<typeof fetch>();
const searchInput = () => screen.getByRole('textbox', { name: 'Search address or coordinates' });

function typeQuery(value: string) {
  fireEvent.change(searchInput(), { target: { value } });
}

function advanceSearch(ms = 300) {
  return act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

function googleSuggestion(label: string) {
  return Response.json({ suggestions: [{ placePrediction: { placeId: label, text: { text: label } } }] });
}

function renderSearch() {
  const onSelect = vi.fn();
  render(<MapPictureContext.Provider value="google">
    <AddressSearch onSelect={onSelect} />
  </MapPictureContext.Provider>);
  return onSelect;
}

beforeAll(async () => {
  vi.stubEnv('VITE_GOOGLE_PLACES_KEY', 'test-google-key');
  vi.stubEnv('VITE_MAPBOX_TOKEN', 'test-mapbox-token');
  // Mapbox captures its token when the provider module is evaluated.
  ({ default: AddressSearch } = await import('./AddressSearch'));
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchAddress);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchAddress.mockReset();
});

afterAll(() => { vi.unstubAllEnvs(); });

it('waits 300 ms after the latest edit and sends only the trimmed query', async () => {
  fetchAddress.mockResolvedValueOnce(googleSuggestion('New address'));
  renderSearch();
  typeQuery('Old query');
  await advanceSearch(299);
  typeQuery('  New query  ');
  await advanceSearch(299);
  expect(fetchAddress).not.toHaveBeenCalled();

  await advanceSearch(1);
  expect(fetchAddress).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetchAddress.mock.calls[0][1]?.body))).toMatchObject({ input: 'New query' });
  expect(screen.getByRole('button', { name: 'New address' })).toBeInTheDocument();
});

it('keeps the newer results when an older request replies after being aborted', async () => {
  let replyToOldQuery!: (response: Response) => void;
  fetchAddress.mockReturnValueOnce(new Promise<Response>((resolve) => { replyToOldQuery = resolve; }));
  fetchAddress.mockResolvedValueOnce(googleSuggestion('New address'));
  renderSearch();
  typeQuery('Old query');
  await advanceSearch();
  expect(fetchAddress).toHaveBeenCalledTimes(1);

  const oldSignal = fetchAddress.mock.calls[0][1]?.signal;
  expect(oldSignal?.aborted).toBe(false);
  typeQuery('New query');
  expect(oldSignal?.aborted).toBe(true);
  await advanceSearch();
  expect(screen.getByRole('button', { name: 'New address' })).toBeInTheDocument();

  await act(async () => { replyToOldQuery(googleSuggestion('Old address')); });
  expect(searchInput()).toHaveValue('New query');
  expect(screen.getByRole('button', { name: 'New address' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Old address' })).not.toBeInTheDocument();
});

it('tries Mapbox after Google autocomplete fails and offers its usable result', async () => {
  fetchAddress.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  fetchAddress.mockResolvedValueOnce(Response.json({ features: [
    { place_name: 'Fallback address', center: [-89.5, 40.25] },
    { place_name: 'Outside coordinate bounds', center: [-89.5, 100] },
  ] }));
  const onSelect = renderSearch();
  typeQuery('Maple Road');
  await advanceSearch();

  expect(fetchAddress).toHaveBeenCalledTimes(2);
  expect(fetchAddress.mock.calls[0][0]).toBe('https://places.googleapis.com/v1/places:autocomplete');
  const fallbackUrl = new URL(String(fetchAddress.mock.calls[1][0]));
  expect(fallbackUrl.origin).toBe('https://api.mapbox.com');
  expect(fallbackUrl.pathname).toBe('/geocoding/v5/mapbox.places/Maple%20Road.json');
  expect(screen.getByRole('link', { name: '© Mapbox' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Outside coordinate bounds' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Fallback address' }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(-89.5, 40.25);
});

it('shows a retry notice after both providers fail', async () => {
  fetchAddress.mockRejectedValueOnce(new Error('Google unavailable'));
  fetchAddress.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  const onSelect = renderSearch();
  typeQuery('Maple Road');
  await advanceSearch();

  expect(fetchAddress).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('status')).toHaveTextContent('Search failed. Try again.');
  expect(onSelect).not.toHaveBeenCalled();
});

it('clears existing results and avoids a provider request when the query becomes empty', async () => {
  fetchAddress.mockResolvedValueOnce(googleSuggestion('Old address'));
  renderSearch();
  typeQuery('Old query');
  await advanceSearch();
  expect(screen.getByRole('button', { name: 'Old address' })).toBeInTheDocument();

  typeQuery('');
  expect(searchInput()).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'Old address' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Clear address or coordinates' })).not.toBeInTheDocument();
  await advanceSearch();
  expect(fetchAddress).toHaveBeenCalledTimes(1);
});
