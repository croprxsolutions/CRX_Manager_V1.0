import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import LocateMe from './LocateMe';
import { accuracyRing } from './mapMeasure';

type Handler = (event: Record<string, unknown>) => void;
const handlers = new Map<string, Set<Handler>>();
const map = {
  on: vi.fn((name: string, fn: Handler) => { if (!handlers.has(name)) handlers.set(name, new Set()); handlers.get(name)!.add(fn); }),
  off: vi.fn((name: string, fn: Handler) => { handlers.get(name)?.delete(fn); }),
  easeTo: vi.fn(),
  getCenter: vi.fn(() => ({ lng: 0, lat: 0 })),
  project: vi.fn((point: [number, number] | { lng: number; lat: number }) => {
    const [lng, lat] = Array.isArray(point) ? point : [point.lng, point.lat];
    return { x: lng * 1000, y: lat * 1000 };
  }),
};
const fire = (name: string, event: Record<string, unknown> = {}) => handlers.get(name)?.forEach((fn) => fn(event));

vi.mock('react-map-gl/maplibre', () => ({
  useMap: () => ({ current: { getMap: () => map } }),
  Source: ({ children }: { children: React.ReactNode }) => <div data-testid="follow-source">{children}</div>,
  Layer: () => null,
}));

let success: PositionCallback | null = null;
let failure: PositionErrorCallback | null = null;
const geolocation = {
  watchPosition: vi.fn((ok: PositionCallback, err: PositionErrorCallback) => { success = ok; failure = err; return 7; }),
  clearWatch: vi.fn(),
  getCurrentPosition: vi.fn(),
};
const position = (lng: number, lat: number, accuracy = 12) =>
  ({ coords: { longitude: lng, latitude: lat, accuracy }, timestamp: Date.now() }) as GeolocationPosition;
const follow = () => fireEvent.click(screen.getByRole('button', { name: /follow me|stop following/i }));

describe('LocateMe Follow me', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    success = null;
    failure = null;
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: geolocation });
  });
  afterEach(() => vi.restoreAllMocks());

  it('is not offered unless the screen opts in', () => {
    render(<LocateMe onLocate={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Locate me' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /follow me/i })).not.toBeInTheDocument();
  });

  it('is off by default and starts one fresh watch on tap', () => {
    render(<LocateMe onLocate={vi.fn()} showFollow />);
    expect(geolocation.watchPosition).not.toHaveBeenCalled();
    follow();
    expect(geolocation.watchPosition).toHaveBeenCalledWith(expect.any(Function), expect.any(Function),
      expect.objectContaining({ maximumAge: 0, enableHighAccuracy: true }));
    expect(screen.getByRole('button', { name: 'Stop following' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('recentres only beyond the small threshold and is not paused by camera moves it did not get from a person', () => {
    render(<LocateMe onLocate={vi.fn()} showFollow />);
    follow();
    act(() => success!(position(0.01, 0)));
    expect(map.easeTo).not.toHaveBeenCalled();
    expect(screen.getByText('Following you · ±12 m')).toBeInTheDocument();
    act(() => success!(position(0.1, 0)));
    expect(map.easeTo).toHaveBeenCalledWith({ center: [0.1, 0] });
    act(() => fire('movestart', {}));
    expect(geolocation.clearWatch).not.toHaveBeenCalled();
  });

  it('stops the watch on second tap, and on unmount', () => {
    const { unmount } = render(<LocateMe onLocate={vi.fn()} showFollow />);
    follow();
    follow();
    expect(geolocation.clearWatch).toHaveBeenCalledWith(7);
    follow();
    unmount();
    expect(geolocation.clearWatch).toHaveBeenCalledTimes(2);
  });

  it('pauses on a user pan and ignores a late fix', () => {
    render(<LocateMe onLocate={vi.fn()} showFollow />);
    follow();
    act(() => fire('movestart', { originalEvent: new MouseEvent('mousedown') }));
    expect(geolocation.clearWatch).toHaveBeenCalledWith(7);
    expect(screen.getByRole('button', { name: /paused, tap to resume/i })).toBeInTheDocument();
    act(() => success!(position(5, 5)));
    expect(map.easeTo).not.toHaveBeenCalled();
    expect(screen.queryByTestId('follow-source')).not.toBeInTheDocument();
  });

  it('pauses when a boundary is picked for editing, not when the selection clears', () => {
    render(<LocateMe onLocate={vi.fn()} showFollow />);
    follow();
    act(() => fire('draw.selectionchange', { features: [] }));
    act(() => fire('draw.modechange', { mode: 'simple_select' }));
    expect(geolocation.clearWatch).not.toHaveBeenCalled();
    act(() => fire('draw.modechange', { mode: 'direct_select' }));
    expect(geolocation.clearWatch).toHaveBeenCalledWith(7);
    follow();
    act(() => fire('draw.selectionchange', { features: [{ id: 'a' }] }));
    expect(geolocation.clearWatch).toHaveBeenCalledTimes(2);
  });

  it('pauses when another map task starts', () => {
    const { rerender } = render(<LocateMe onLocate={vi.fn()} showFollow />);
    follow();
    act(() => success!(position(0.2, 0)));
    rerender(<LocateMe onLocate={vi.fn()} showFollow paused />);
    expect(geolocation.clearWatch).toHaveBeenCalledWith(7);
    expect(screen.queryByTestId('follow-source')).not.toBeInTheDocument();
  });

  it.each([
    [1, 'Location is off for this site. Turn it on in your phone or browser settings.'],
    [2, "Couldn't find your location right now."],
    [3, 'Finding your location took too long. Try again.'],
  ])('error code %i turns Follow me off with a plain message', (code, message) => {
    render(<LocateMe onLocate={vi.fn()} showFollow />);
    follow();
    act(() => failure!({ code } as GeolocationPositionError));
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Follow me' })).toHaveAttribute('aria-pressed', 'false');
    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it('never writes the position to storage', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(<LocateMe onLocate={vi.fn()} showFollow />);
    follow();
    act(() => success!(position(0.3, 0.3)));
    expect(setItem).not.toHaveBeenCalled();
  });

  it('builds a closed accuracy ring of the right radius', () => {
    const ring = accuracyRing({ lng: -89, lat: 0, accuracy: 111.32 }, 4);
    expect(ring).toHaveLength(5);
    expect(ring[0]).toEqual(ring[4]);
    expect(ring[1][1]).toBeCloseTo(0.001, 6);
  });
});
