import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AddressSearch from './AddressSearch';
import { MapPictureContext } from './MapPictureContext';
import { searchMapboxAddresses } from './addressSearchProviders';

vi.mock('./addressSearchProviders', async (importOriginal) => ({
  ...await importOriginal<typeof import('./addressSearchProviders')>(),
  searchMapboxAddresses: vi.fn(),
}));

const placeId = 'Synthetic/Place-' + 'x'.repeat(260);
const suggestions = () => Response.json({ suggestions: [{ placePrediction: { placeId, text: { text: 'Synthetic landmark' } } }] });
const mapboxResult = { label: 'Synthetic Mapbox match', center: [-93, 42] as [number, number] };
const input = () => screen.getByRole('textbox', { name: 'Search address or coordinates' });
const type = (value: string) => fireEvent.change(input(), { target: { value } });

describe('AddressSearch', () => {
  let request: ReturnType<typeof vi.fn<(url: string, options: RequestInit) => Promise<Response>>>;

  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_PLACES_KEY', 'synthetic-place-key');
    request = vi.fn();
    vi.stubGlobal('fetch', request);
    vi.mocked(searchMapboxAddresses).mockResolvedValue([mapboxResult]);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('uses one US autocomplete session and sends one matching details request before moving the map', async () => {
    request.mockResolvedValueOnce(suggestions()).mockResolvedValueOnce(Response.json({
      id: placeId, location: { longitude: -93.5, latitude: 42.5 }, attributions: [{ provider: 'Synthetic data source' }],
    }));
    const selected = vi.fn();
    const focusChanged = vi.fn();
    render(<>
      <MapPictureContext.Provider value="google"><AddressSearch onSelect={selected} onFocusChange={focusChanged} /></MapPictureContext.Provider>
      <button type="button">Outside search</button>
    </>);
    type('Synthetic query');
    const suggestion = await screen.findByRole('button', { name: 'Synthetic landmark' });
    act(() => input().focus());
    const press = createEvent.pointerDown(suggestion, { cancelable: true, pointerType: 'touch' });
    fireEvent(suggestion, press);
    expect(press.defaultPrevented).toBe(true);
    fireEvent.click(suggestion);
    await waitFor(() => expect(selected).toHaveBeenCalledExactlyOnceWith(-93.5, 42.5));
    expect(input()).not.toHaveFocus();
    expect(focusChanged).toHaveBeenLastCalledWith(false);
    const [[autocompleteUrl, autocomplete], [detailsUrl, details]] = request.mock.calls;
    const body = JSON.parse(String(autocomplete.body));
    expect(autocompleteUrl).toBe('https://places.googleapis.com/v1/places:autocomplete');
    expect(body).toMatchObject({ input: 'Synthetic query', includedRegionCodes: ['us'], sessionToken: expect.any(String) });
    expect(new URL(detailsUrl).pathname).toBe(`/v1/places/${encodeURIComponent(placeId)}`);
    expect(new URL(detailsUrl).searchParams.get('sessionToken')).toBe(body.sessionToken);
    expect(new Headers(details.headers).get('X-Goog-FieldMask')).toBe('id,location,attributions');
    expect(screen.getByText('Synthetic data source')).toBeInTheDocument();
    expect(input()).toHaveValue('');
    expect(searchMapboxAddresses).not.toHaveBeenCalled();
  });

  it('releases search focus when a keyboard pick removes the focused result', async () => {
    const onFocusChange = vi.fn();
    const onSelect = vi.fn();
    render(<AddressSearch onSelect={onSelect} onFocusChange={onFocusChange} />);
    type('Synthetic keyboard query');
    const result = await screen.findByRole('button', { name: mapboxResult.label });
    act(() => result.focus());
    expect(result).toHaveFocus();
    expect(onFocusChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(result, { detail: 0 });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(...mapboxResult.center);
    expect(onFocusChange).toHaveBeenLastCalledWith(false);
  });

  it('keeps a keyboard Google pick inside search until its details resolve', async () => {
    let resolveDetails: (response: Response) => void = () => undefined;
    request.mockResolvedValueOnce(suggestions()).mockReturnValueOnce(new Promise<Response>((resolve) => { resolveDetails = resolve; }));
    const onSelect = vi.fn();
    render(<MapPictureContext.Provider value="google"><AddressSearch onSelect={onSelect} /></MapPictureContext.Provider>);
    type('Synthetic keyboard query');
    const result = await screen.findByRole('button', { name: 'Synthetic landmark' });
    act(() => result.focus());
    fireEvent.click(result, { detail: 0 });
    expect(input()).toHaveFocus();
    expect(request.mock.calls[1][1].signal?.aborted).toBe(false);
    resolveDetails(Response.json({ id: placeId, location: { longitude: -93.5, latitude: 42.5 } }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith(-93.5, 42.5));
    expect(input()).not.toHaveFocus();
  });

  it('shows explicit Mapbox choices for the original query after failed Google details', async () => {
    request.mockResolvedValueOnce(suggestions()).mockResolvedValueOnce(Response.json({}, { status: 429 }));
    const selected = vi.fn();
    render(<MapPictureContext.Provider value="google"><AddressSearch onSelect={selected} /></MapPictureContext.Provider>);
    type('Synthetic query');
    fireEvent.click(await screen.findByRole('button', { name: 'Synthetic landmark' }));
    const fallback = await screen.findByRole('button', { name: mapboxResult.label });
    expect(screen.getByRole('link', { name: '© Mapbox' })).toHaveAttribute('href', 'https://www.mapbox.com/about/maps/');
    expect(searchMapboxAddresses).toHaveBeenCalledExactlyOnceWith('Synthetic query', expect.any(AbortSignal));
    expect(selected).not.toHaveBeenCalled();
    fireEvent.click(fallback);
    expect(selected).toHaveBeenCalledExactlyOnceWith(-93, 42);
  });

  it('uses Mapbox on USDA, suppresses stale Google results and does not geocode typed coordinates', async () => {
    let resolve: (result: Response) => void = () => undefined;
    request.mockReturnValueOnce(new Promise((complete) => { resolve = complete; }));
    const selected = vi.fn();
    const view = render(<MapPictureContext.Provider value="google"><AddressSearch onSelect={selected} /></MapPictureContext.Provider>);
    type('Earlier Google query');
    const originalInput = input();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    view.rerender(<MapPictureContext.Provider value="usda"><AddressSearch onSelect={selected} /></MapPictureContext.Provider>);
    expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(input()).toBe(originalInput);
    expect(input()).toHaveValue('Earlier Google query');
    resolve(suggestions());
    type('42.5, -93.5');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(selected).toHaveBeenCalledExactlyOnceWith(-93.5, 42.5);
    type('91, -93');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(screen.getByRole('status')).toHaveTextContent('Enter latitude');
    expect(searchMapboxAddresses).not.toHaveBeenCalled();
    type('New Mapbox query');
    expect(await screen.findByRole('button', { name: mapboxResult.label })).toBeInTheDocument();
    expect(screen.queryByText('Synthetic landmark')).not.toBeInTheDocument();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('shows an empty Google result without calling Mapbox', async () => {
    request.mockResolvedValueOnce(Response.json({}));
    render(<MapPictureContext.Provider value="google"><AddressSearch onSelect={vi.fn()} /></MapPictureContext.Provider>);
    type('Unknown landmark');
    expect(await screen.findByRole('status')).toHaveTextContent('No matches found');
    expect(searchMapboxAddresses).not.toHaveBeenCalled();
  });

  it('restarts a pending search for the next picture and keeps its selected Mapbox credit visible', async () => {
    request.mockReturnValueOnce(new Promise<Response>(() => {}));
    const selected = vi.fn();
    const view = render(<MapPictureContext.Provider value="google"><AddressSearch onSelect={selected} /></MapPictureContext.Provider>);
    type('Same search across pictures');
    await waitFor(() => expect(request).toHaveBeenCalledOnce());
    view.rerender(<MapPictureContext.Provider value="usda"><AddressSearch onSelect={selected} /></MapPictureContext.Provider>);
    expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: mapboxResult.label }));
    expect(input()).toHaveValue(mapboxResult.label);
    expect(screen.getByRole('link', { name: '© Mapbox' })).toBeInTheDocument();
    view.rerender(<MapPictureContext.Provider value="google"><AddressSearch onSelect={selected} /></MapPictureContext.Provider>);
    expect(input()).toHaveValue(mapboxResult.label);
    expect(screen.getByRole('link', { name: '© Mapbox' })).toBeInTheDocument();
  });

  it('restarts an explicitly submitted query in a fresh session after blur', async () => {
    request.mockResolvedValueOnce(suggestions()).mockResolvedValueOnce(suggestions());
    render(<>
      <MapPictureContext.Provider value="google"><AddressSearch onSelect={vi.fn()} /></MapPictureContext.Provider>
      <button type="button">Outside search</button>
    </>);
    act(() => input().focus());
    type('Synthetic query');
    await screen.findByRole('button', { name: 'Synthetic landmark' });
    act(() => screen.getByRole('button', { name: 'Outside search' }).focus());
    expect(screen.queryByRole('button', { name: 'Synthetic landmark' })).toBeNull();
    act(() => input().focus());
    fireEvent.keyDown(input(), { key: 'Enter' });
    await screen.findByRole('button', { name: 'Synthetic landmark' });
    expect(request).toHaveBeenCalledTimes(2);
    const [first, second] = request.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(first.sessionToken).not.toBe(second.sessionToken);
  });
});
