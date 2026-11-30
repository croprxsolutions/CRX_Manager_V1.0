import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGoogleTileViewport, getGoogleTileSession, googleTileTemplate, loadGoogleTile, snapToTileGrid } from './googleTileSession';

const now = 1_800_000_000_000;
const bounds = { north: 43, south: 42, east: -92, west: -93 };
// The tile-grid box Google is told about for `bounds` at zoom 12.
const aligned = snapToTileGrid(bounds, 12);

function sessionReply(session: string, expiry = now + 600_000) {
  return Response.json({ session, expiry: String(expiry / 1000), tileWidth: 256, tileHeight: 256 });
}

describe('Google hybrid tile sessions', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(Date, 'now').mockReturnValue(now);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('makes one hybrid session request for concurrent maps, then reuses that session', async () => {
    fetchMock.mockResolvedValueOnce(sessionReply('shared'));
    const first = getGoogleTileSession('synthetic-shared');
    expect(getGoogleTileSession('synthetic-shared')).toBe(first);
    const session = await first;
    expect(await getGoogleTileSession('synthetic-shared')).toBe(session);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [request, init] = fetchMock.mock.calls[0];
    expect(String(request)).toBe('https://tile.googleapis.com/v1/createSession?key=synthetic-shared');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' });
    expect(JSON.parse(String(init?.body))).toEqual({
      mapType: 'satellite', layerTypes: ['layerRoadmap'], overlay: false, language: 'en-US', region: 'US',
    });
    expect(session).toMatchObject({ token: 'shared', expiresAt: now + 600_000, tileSize: 256 });
    expect(googleTileTemplate(session)).toBe(`crx-google-tile://imagery/${session.generation}/{z}/{x}/{y}`);
  });

  it('refreshes within the expiry buffer and ignores a late rejection of the old token', async () => {
    fetchMock.mockResolvedValueOnce(sessionReply('initial', now + 120_000)).mockResolvedValueOnce(sessionReply('fresh'));
    const initial = await getGoogleTileSession('synthetic-expiry');
    vi.mocked(Date.now).mockReturnValue(now + 60_000);
    const current = await getGoogleTileSession('synthetic-expiry');
    expect(current.token).toBe('fresh');
    expect(await getGoogleTileSession('synthetic-expiry', initial)).toBe(current);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('signals a superseded session to another map without making a stale tile request', async () => {
    fetchMock.mockResolvedValueOnce(sessionReply('old')).mockResolvedValueOnce(sessionReply('fresh'));
    const old = await getGoogleTileSession('synthetic-shared-recovery');
    const fresh = await getGoogleTileSession('synthetic-shared-recovery', old);
    await expect(loadGoogleTile(googleTileTemplate(old).replace('{z}/{x}/{y}', '2/1/1'), new AbortController().signal))
      .rejects.toMatchObject({ expired: true, generation: old.generation });
    expect(await getGoogleTileSession('synthetic-shared-recovery', old)).toBe(fresh);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('deduplicates explicit refresh when two callers reject the same current session', async () => {
    fetchMock.mockResolvedValueOnce(sessionReply('rejected')).mockResolvedValueOnce(sessionReply('renewed'));
    const old = await getGoogleTileSession('synthetic-rejected');
    const refresh = getGoogleTileSession('synthetic-rejected', old);
    expect(getGoogleTileSession('synthetic-rejected', old)).toBe(refresh);
    expect((await refresh).token).toBe('renewed');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('can recover after a rejected request and never carries the provider payload in the error', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { message: 'removed endpoint content' } }, { status: 403 }));
    fetchMock.mockResolvedValueOnce(sessionReply('recovered'));
    await expect(getGoogleTileSession('synthetic-denied')).rejects.toMatchObject({
      message: 'Google map imagery is unavailable', status: 403, expired: false,
    });
    expect((await getGoogleTileSession('synthetic-denied')).token).toBe('recovered');
  });

  it('refuses missing keys and unusable token metadata', async () => {
    await expect(getGoogleTileSession('')).rejects.toMatchObject({ status: null });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(sessionReply('expired', now - 1000));
    await expect(getGoogleTileSession('synthetic-invalid')).rejects.toMatchObject({ status: 200 });
  });

  const world = { north: 90, south: -90, west: -180, east: 180 };
  it('gets live credit for the supplied viewport and classifies an expired metadata session', async () => {
    const session = { generation: 1, token: 'viewport-session', expiresAt: now + 600_000, tileSize: 256 };
    fetchMock.mockResolvedValueOnce(Response.json({ copyright: 'Synthetic imagery credit', maxZoomRects: [{ ...world, maxZoom: 17 }] }));
    expect(await getGoogleTileViewport('synthetic-credit', session, 12, bounds)).toEqual({ credit: 'Synthetic imagery credit', maxZoom: 17 });
    const [request] = fetchMock.mock.calls[0];
    const url = new URL(String(request));
    expect(url.origin + url.pathname).toBe('https://tile.googleapis.com/tile/v1/viewport');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      key: 'synthetic-credit', session: 'viewport-session', zoom: '12', north: String(aligned.north), south: String(aligned.south), east: String(aligned.east), west: String(aligned.west),
    });
    fetchMock.mockResolvedValueOnce(Response.json({ error: { errors: [{ reason: 'expired' }] } }, { status: 400 }));
    await expect(getGoogleTileViewport('synthetic-credit', session, 12, bounds)).rejects.toMatchObject({
      status: 400, expired: true,
    });
  });

  it.each([
    [bounds, [{ ...world, maxZoom: 9 }, { ...world, maxZoom: 19 }], 19],
    [bounds, [{ ...world, maxZoom: 9 }, { ...aligned, maxZoom: 21 }], 21],
    [bounds, [{ ...world, maxZoom: 9 }, { ...aligned, east: -92.5, maxZoom: 21 }], 9],
    [{ ...bounds, west: 175, east: 185 }, [{ ...world, maxZoom: 9 }, { ...aligned, west: 170, east: -170, maxZoom: 20 }], 20],
  ] as const)('uses the sharpest imagery available across the whole viewport (%#)', async (viewport, maxZoomRects, maxZoom) => {
    const session = { generation: 1, token: 'viewport-session', expiresAt: now + 600_000, tileSize: 256 };
    fetchMock.mockResolvedValueOnce(Response.json({ copyright: 'Synthetic imagery credit', maxZoomRects }));
    await expect(getGoogleTileViewport('synthetic-credit', session, 12, viewport)).resolves.toMatchObject({ maxZoom });
  });

  it.each([
    { maxZoomRects: undefined },
    { maxZoomRects: [{ ...bounds, east: -92.5, maxZoom: 21 }] },
    { maxZoomRects: [{ ...world, north: 91, maxZoom: 21 }] },
  ])('rejects coverage metadata without one valid full-viewport rectangle (%#)', async ({ maxZoomRects }) => {
    const session = { generation: 1, token: 'viewport-session', expiresAt: now + 600_000, tileSize: 256 };
    fetchMock.mockResolvedValueOnce(Response.json({ copyright: 'Synthetic imagery credit', maxZoomRects }));
    await expect(getGoogleTileViewport('synthetic-credit', session, 12, bounds)).rejects.toMatchObject({ status: 200 });
  });

  it.each([
    [{ ...bounds, west: 170, east: 190 }, '170', '-170'],
    [{ ...bounds, west: -190, east: -170 }, '170', '-170'],
    [{ ...bounds, west: 170, east: 180 }, '170', '180'],
    [{ north: 90, south: -90, west: -200, east: 200 }, '-180', '180'],
  ] as const)('requests valid Google credit bounds for a wrapped viewport', async (viewport, west, east) => {
    const session = { generation: 1, token: 'viewport-session', expiresAt: now + 600_000, tileSize: 256 };
    fetchMock.mockResolvedValueOnce(Response.json({ copyright: 'Synthetic imagery credit', maxZoomRects: [{ ...world, maxZoom: 19 }] }));
    await getGoogleTileViewport('synthetic-credit', session, 12, viewport);
    const { searchParams } = new URL(String(fetchMock.mock.calls[0][0]));
    // Edges snap outward to the zoom-12 tile grid (~0.09 degrees wide).
    expect(Number(searchParams.get('west'))).toBeCloseTo(Number(west), 1);
    expect(Number(searchParams.get('east'))).toBeCloseTo(Number(east), 1);
    expect(Number(searchParams.get('north'))).toBeLessThan(90);
    expect(Number(searchParams.get('south'))).toBeGreaterThan(-90);
  });

  it('sends Google tile-aligned edges that do not reveal the exact map centre (Follow Me GPS fix)', async () => {
    const session = { generation: 1, token: 'viewport-session', expiresAt: now + 600_000, tileSize: 256 };
    const view = (lat: number, lng: number) => ({ north: lat + 0.004, south: lat - 0.004, east: lng + 0.006, west: lng - 0.006 });
    const sent: string[] = [];
    for (const [lat, lng] of [[42.5012, -92.5031], [42.5019, -92.5022]]) {
      fetchMock.mockResolvedValueOnce(Response.json({ copyright: 'Synthetic imagery credit', maxZoomRects: [{ ...world, maxZoom: 19 }] }));
      await getGoogleTileViewport('synthetic-credit', session, 15, view(lat, lng));
      sent.push(new URL(String(fetchMock.mock.calls.at(-1)![0])).search);
    }
    expect(sent[0]).toBe(sent[1]);
    const snapped = snapToTileGrid(view(42.5012, -92.5031), 15);
    const exact = view(42.5012, -92.5031);
    expect(snapped.north).toBeGreaterThanOrEqual(exact.north);
    expect(snapped.south).toBeLessThanOrEqual(exact.south);
    expect(snapped.west).toBeLessThanOrEqual(exact.west);
    expect(snapped.east).toBeGreaterThanOrEqual(exact.east);
  });

  it('keeps credentials out of map sources and only sends them to the fixed tile origin', async () => {
    fetchMock.mockResolvedValueOnce(sessionReply('token+/='));
    const session = await getGoogleTileSession('key + /');
    const mapUrl = googleTileTemplate(session).replace('{z}/{x}/{y}', '12/989/1535');
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array([1, 2]), {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=50' },
    }));
    const tile = await loadGoogleTile(mapUrl, new AbortController().signal);
    expect(tile.cacheControl).toBe('private, max-age=50');
    expect([...new Uint8Array(tile.data)]).toEqual([1, 2]);
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      'https://tile.googleapis.com/v1/2dtiles/12/989/1535?key=key+%2B+%2F&session=token%2B%2F%3D',
    );
    fetchMock.mockResolvedValueOnce(Response.json({ error: { errors: [{ reason: 'expired' }] } }, { status: 400 }));
    await expect(loadGoogleTile(mapUrl, new AbortController().signal)).rejects.toMatchObject({
      message: 'Google map imagery is unavailable', status: 400, expired: true, generation: session.generation,
    });
    await expect(loadGoogleTile(mapUrl.replace('imagery', 'other'), new AbortController().signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('aborts a stalled session request without surfacing the request URL', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce((_, init) => new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('url containing the key')));
    }));
    const failed = expect(getGoogleTileSession('synthetic-timeout')).rejects.toMatchObject({
      message: 'Google map imagery is unavailable', status: null,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await failed;
  });

  it('bounds an individual tile stall and reports a provider failure rather than navigation cancellation', async () => {
    fetchMock.mockResolvedValueOnce(sessionReply('active'));
    const session = await getGoogleTileSession('synthetic-tile-timeout');
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce((_, init) => new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    const caller = new AbortController();
    const failed = expect(loadGoogleTile(`crx-google-tile://imagery/${session.generation}/12/989/1535`, caller.signal))
      .rejects.toMatchObject({ name: 'GoogleTileRequestError', status: null, generation: session.generation });
    await vi.advanceTimersByTimeAsync(8_000);
    await failed;
    expect(caller.signal.aborted).toBe(false);
  });
});
