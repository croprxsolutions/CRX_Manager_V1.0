/**
 * ChecksAndNotifications.paging.test.tsx — Goal 4 part 2: the integrity cleanup panel,
 * the compliance records and the notifications read every row.
 *
 * Each read here was one request, which the server silently stops at 1,000 rows (the
 * logbook pickers stopped lower, at 500 customers / fields and 200 applicators). Rows past
 * the cap were never shown or counted. Notifications already pass the cap live: four staff
 * accounts held 1,029-1,381 unread on 2026-10-20, while the page showed the newest 200 and
 * the bell counted the unread among the 20 it loads. The fake server below caps every reply
 * at 1,000 like the real one, so each test fails against the old screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { buildInMemoryQuery, pagedRpcReply, SERVER_ROW_CAP } from '../test-utils/inMemoryQuery';

type Row = Record<string, unknown>;
type SubscriptionStatus = 'SUBSCRIBED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | 'CLOSED';

const H = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  functions: {} as Record<string, Row[]>,
  toast: vi.fn(),
  // The signed-in person; a test may swap it to model another account signing in.
  profile: { id: 'user-1', role: 'admin', full_name: 'Admin', is_active: true },
  // While set, table reads wait for it, like a slow network.
  hold: null as Promise<void> | null,
  // Delay sender lookup after the notification rows have been read.
  nameRows: vi.fn(async (rows: Row[]) => rows),
  failNextNotificationRead: false,
  notificationRequests: 0,
  notificationRanges: vi.fn(),
  listeners: new Map<string, { filter?: string; event: string; receive: (payload: Row) => void }[]>(),
  statusListeners: new Map<string, (status: SubscriptionStatus) => void>(),
}));

function emitNotificationStatus(status: SubscriptionStatus) {
  for (const [name, listener] of H.statusListeners) {
    if (status === 'CLOSED') {
      H.listeners.delete(name);
      H.statusListeners.delete(name);
    }
    listener(status);
  }
}

function emitNotificationChange(eventType: 'INSERT' | 'UPDATE', row: Row) {
  for (const { filter, event, receive } of [...H.listeners.values()].flat()) {
    if (event !== '*' && event !== eventType) continue;
    if (!filter || filter === `user_id=eq.${row.user_id}`) {
      receive({ eventType, new: { ...row } });
    }
  }
}

const emitNotificationUpdate = (row: Row) => emitNotificationChange('UPDATE', row);

function updateNotifications(values: Row) {
  const filters = new Map<string, unknown>();
  const query = {
    eq(column: string, value: unknown) {
      filters.set(column, value);
      return query;
    },
    async select() {
      const rows = H.tables.notifications.filter((row) => [...filters].every(([key, value]) => row[key] === value));
      for (const row of rows) {
        Object.assign(row, values);
        emitNotificationUpdate(row);
      }
      return { data: rows.slice(0, SERVER_ROW_CAP), error: null };
    },
  };
  return query;
}

// Delay a query's answer until H.hold (if set when the read is awaited) settles.
function heldQuery(query: Record<string, unknown>, table: string): Record<string, unknown> {
  const answer = query.then as (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => unknown;
  query.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    (H.hold ?? Promise.resolve()).then(() => {
      if (table === 'notifications' && H.failNextNotificationRead) {
        H.failNextNotificationRead = false;
        return resolve({ data: null, error: { message: 'Notification read failed' } });
      }
      return answer(resolve, reject);
    });
  return query;
}

// Tables a test fills are served by the capped in-memory server; any other table
// (lookups these screens make on the side) answers with no rows.
function emptyQuery(): Record<string, unknown> {
  const q: Record<string, unknown> = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null, count: 0 });
      return () => q;
    },
  });
  return q;
}

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const client = {
    from: (table: string) => {
      const rows = H.tables[table];
      const query = rows ? heldQuery(buildInMemoryQuery(rows.map((row) => ({ ...row }))), table) : emptyQuery();
      if (table === 'notifications') {
        H.notificationRequests += 1;
        query.update = updateNotifications;
        const range = query.range as (from: number, to: number) => typeof query;
        query.range = (from: number, to: number) => {
          H.notificationRanges(from, to);
          return range(from, to);
        };
      }
      return query;
    },
    rpc: (name: string) => pagedRpcReply({ data: H.functions[name] ?? [], error: null }),
    channel(name: string) {
      const bindings: NonNullable<ReturnType<typeof H.listeners.get>> = [];
      const channel = {
        name,
        on(_type: string, { filter, event }: { filter?: string; event: string }, receive: (payload: Row) => void) {
          bindings.push({ filter, event, receive });
          return channel;
        },
        subscribe(onStatus?: (status: SubscriptionStatus) => void) {
          H.listeners.set(name, bindings);
          if (onStatus) H.statusListeners.set(name, onStatus);
        },
      };
      return channel;
    },
    removeChannel({ name }: { name: string }) {
      H.listeners.delete(name);
      H.statusListeners.delete(name);
    },
  };
  return { ...actual, supabase: client, supabaseUntyped: client };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn(), withSenderNames: H.nameRows }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: H.profile, role: 'admin', deniedPages: [] }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
// Drawing 1,010 real table rows is slow; the table only reports the rows it was given.
vi.mock('../components/ui/DataTable', () => ({
  default: ({ data }: { data: unknown[] }) => <p data-testid="table-rows">{data.length}</p>,
}));
// The logbook's date controls: pick one fixed range as soon as the report mounts.
vi.mock('../components/reports/ReportShell', async () => {
  const { useEffect } = await import('react');
  function ReportShellStub({ onDateChange, extraControls, children }: {
    onDateChange: (s: string, e: string) => void; extraControls?: React.ReactNode; children: React.ReactNode;
  }) {
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { onDateChange('2026-01-01', '2026-12-31'); }, []);
    return <div>{extraControls}{children}</div>;
  }
  return { default: ReportShellStub };
});

import IntegrityCleanupPanel from '../components/integrity/IntegrityCleanupPanel';
import Compliance from './Compliance';
import LogbookReport from '../components/reports/LogbookReport';
import Notifications from './Notifications';
import NotificationsPanel from '../components/team/NotificationsPanel';

const TOTAL = SERVER_ROW_CAP + 10;
// Drawing over 1,000 rows is slow when the whole suite runs at once, and CI's coverage run
// is several times slower again.
vi.setConfig({ testTimeout: 120_000 });
// findBy / waitFor give up after 1 s by default; allow for the same slowdown.
configure({ asyncUtilTimeout: 30_000 });
const pad = (i: number) => String(i).padStart(4, '0');
const many = (make: (i: number) => Row): Row[] => Array.from({ length: TOTAL }, (_, i) => make(i));

beforeEach(() => {
  vi.clearAllMocks();
  H.tables = {};
  H.functions = {};
  H.hold = null;
  H.nameRows.mockReset().mockImplementation(async (rows) => rows);
  H.failNextNotificationRead = false;
  H.notificationRequests = 0;
  H.profile = { id: 'user-1', role: 'admin', full_name: 'Admin', is_active: true };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const renderAt = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('integrity cleanup past the 1,000-row server cap (H29, H30)', () => {
  it('lists every negative-stock row, unbilled delivery, made-at-delivery row and open alert', async () => {
    H.tables.inventory = many((i) => ({
      id: `inv${pad(i)}`, product_id: `p${pad(i)}`, location: 'Main', quantity_available: -1, quantity_prebooked: 0,
      quantity_on_order: 0, manufactured_at_delivery: true, updated_at: '2026-10-01T12:00:00Z', product: { product_name: 'Roundup' },
    }));
    H.tables.deliveries = many((i) => ({
      id: `d${pad(i)}`, delivery_number: `DEL-${pad(i)}`, order_id: `o${pad(i)}`, status: 'completed',
      completed_at: '2026-10-01T12:00:00Z', customer: { farm_name: 'Big Farm' }, items: [{ id: `di${pad(i)}` }],
    }));
    H.tables.integrity_alerts = many((i) => ({
      id: `a${pad(i)}`, alert_type: 'negative_inventory', entity_table: 'inventory', entity_id: `inv${pad(i)}`,
      details: {}, detected_at: '2026-10-01T12:00:00Z', resolved_at: null,
    }));
    renderAt(<IntegrityCleanupPanel />);

    expect(await screen.findByText(`(${TOTAL} open)`)).toBeInTheDocument();
    // Negative stock, unbilled deliveries and stock made at delivery: 1,010 rows each.
    await waitFor(() => expect(screen.getAllByText(`(${TOTAL} rows)`)).toHaveLength(3));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('finds an over-received PO line past row 1,000 (the old column-to-text filter never matched)', async () => {
    // Every line received in full except the last, received one over. The old query
    // compared quantity_received with the TEXT "quantity_ordered": live it was refused
    // every time, so the section always showed 0 rows.
    H.tables.purchase_order_items = many((i) => ({
      id: `poi${pad(i)}`, product_name: `Product ${pad(i)}`, quantity_ordered: 5,
      quantity_received: i === TOTAL - 1 ? 6 : 5, purchase_order: { po_number: 'PO-1' },
    }));
    renderAt(<IntegrityCleanupPanel />);

    const heading = await screen.findByText('Over-received PO items');
    await waitFor(() => expect(heading.parentElement!).toHaveTextContent('(1 rows)'));
    expect(screen.getByText(`Product ${pad(TOTAL - 1)}`)).toBeInTheDocument();
  });
});

describe('compliance past the 1,000-row server cap', () => {
  it('counts every expired license (H42)', async () => {
    H.tables.applicator_licenses = many((i) => ({
      id: `l${pad(i)}`, customer_id: 'c1', profile_id: null, license_number: `L-${pad(i)}`, license_type: 'private',
      expiry_date: '2020-01-01', customer: { farm_name: 'Big Farm' },
    }));
    renderAt(<Compliance />);
    expect(await screen.findByText(`${TOTAL} Expired Licenses`)).toBeInTheDocument();
  });

  it('lists every restricted-use sale in the register (H32)', async () => {
    H.functions.get_rup_sales_register = many((i) => ({
      id: `rup${pad(i)}`, sale_date: '2026-10-01', buyer_name: `Farm ${pad(i)}`, product_name: 'Atrazine',
      compliance_status: 'compliant', total_cents: 100,
    }));
    renderAt(<Compliance />);
    fireEvent.click(await screen.findByRole('button', { name: /RUP Sales Register/ }));
    await waitFor(() => expect(screen.getByText('Total Records').parentElement!).toHaveTextContent(String(TOTAL)));
    expect(screen.getByTestId('table-rows')).toHaveTextContent(String(TOTAL));
  });
});

describe('logbooks past the 1,000-row server cap (H33, M40)', () => {
  it('offers every customer and lists every application record', async () => {
    H.tables.customers = many((i) => ({ id: `c${pad(i)}`, farm_name: `Farm ${pad(i)}` }));
    H.functions.get_logbook_by_customer = many((i) => ({
      record_id: `ar${pad(i)}`, record_number: `AR-${pad(i)}`, application_date: '2026-06-01', application_time: null,
      customer_name: 'Farm 1009', product_data: [],
    }));
    renderAt(<LogbookReport />);

    const picker = await screen.findByRole('combobox', { name: 'Select customer' });
    // Was the first 500 customers; the last customer is now a choice.
    await waitFor(() => expect(picker.querySelectorAll('option')).toHaveLength(TOTAL + 1));
    fireEvent.change(picker, { target: { value: `c${pad(TOTAL - 1)}` } });
    await waitFor(() => expect(screen.getByTestId('table-rows')).toHaveTextContent(String(TOTAL)));
  });

  it('offers every field and every applicator', async () => {
    H.tables.fields = many((i) => ({ id: `f${pad(i)}`, field_name: `Field ${pad(i)}`, is_active: true, customer: { farm_name: 'Big Farm' } }));
    H.tables.profile_public_view = many((i) => ({ id: `u${pad(i)}`, full_name: `Staff ${pad(i)}`, role: 'applicator', is_active: true }));
    renderAt(<LogbookReport />);

    fireEvent.click(await screen.findByRole('button', { name: /Field/ }));
    const fieldPicker = await screen.findByRole('combobox', { name: 'Select field' });
    await waitFor(() => expect(fieldPicker.querySelectorAll('option')).toHaveLength(TOTAL + 1));

    fireEvent.click(screen.getByRole('button', { name: /Applicator/ }));
    const applicatorPicker = await screen.findByRole('combobox', { name: 'Select applicator' });
    // Was the first 200.
    await waitFor(() => expect(applicatorPicker.querySelectorAll('option')).toHaveLength(TOTAL + 1));
  });
});

describe('notifications past the 1,000-row server cap (L9, L10-1)', () => {
  const notification = (i: number): Row => ({
    id: `n${pad(i)}`, user_id: 'user-1', notification_type: 'mention', title: `Note ${pad(i)}`, message: 'Hello',
    related_entity_type: null, related_entity_id: null, is_read: false,
    created_at: new Date(Date.UTC(2026, 9, 1) + (TOTAL - i) * 60000).toISOString(),
  });

  it('the Notifications page lists every notification, not the newest 200', async () => {
    H.tables.notifications = many(notification);
    renderAt(<Notifications />);
    // The oldest one, past both the old 200 limit and the server cap, is listed.
    expect(await screen.findByText(`Note ${pad(TOTAL - 1)}`)).toBeInTheDocument();
    expect(screen.getAllByText(/^Note \d{4}$/)).toHaveLength(TOTAL);
  });

  it('updates the same-tab inbox count and filter after reading from the bell', async () => {
    H.tables.notifications = [notification(0), notification(1)];
    renderAt(<><section aria-label="Header bell"><NotificationsPanel /></section><Notifications /></>);
    fireEvent.click(await screen.findByRole('button', { name: 'Unread only' }));
    const bell = within(screen.getByRole('region', { name: 'Header bell' }));
    fireEvent.click(bell.getByTitle('Notifications'));
    fireEvent.click((await bell.findAllByTitle('Mark as read'))[0]);

    expect(await screen.findByText('1 unread · 2 total')).toBeInTheDocument();
    expect(screen.getAllByText('Note 0000')).toHaveLength(1); // Bell only.
    expect(screen.getAllByText('Note 0001')).toHaveLength(2);
    fireEvent.click(bell.getByTitle('Mark all as read'));
    expect(await screen.findByText('0 unread · 2 total')).toBeInTheDocument();
    expect(screen.getByText('No matching notifications')).toBeInTheDocument();
  });

  it('debounces remote reads and preserves older pages without another inbox request', async () => {
    H.tables.notifications = many(notification);
    renderAt(<Notifications />);
    const oldest = `Note ${pad(TOTAL - 1)}`;
    await screen.findByText(oldest);
    const requests = H.notificationRequests;
    const total = TOTAL.toLocaleString();
    fireEvent.click(screen.getByRole('button', { name: 'Unread only' }));
    vi.useFakeTimers();

    // These changes arrive through the server feed without any action in this tab.
    emitNotificationUpdate({ ...notification(0), is_read: true });
    act(() => vi.advanceTimersByTime(100));
    emitNotificationUpdate({ ...notification(TOTAL - 1), is_read: true });
    act(() => vi.advanceTimersByTime(149));
    expect(screen.getByText(`${total} unread · ${total} total`)).toBeInTheDocument();
    expect(screen.getByText(oldest)).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText(`${(TOTAL - 2).toLocaleString()} unread · ${total} total`)).toBeInTheDocument();
    expect(screen.queryByText('Note 0000')).not.toBeInTheDocument();
    expect(screen.queryByText(oldest)).not.toBeInTheDocument();
    expect(screen.getByText(`Note ${pad(TOTAL - 2)}`)).toBeInTheDocument();
    expect(H.notificationRequests).toBe(requests);

    fireEvent.click(screen.getByRole('button', { name: 'Unread only' }));
    expect(screen.getByText(oldest)).toBeInTheDocument();
    expect(screen.getAllByText(/^Note \d{4}$/)).toHaveLength(TOTAL);
  });

  it('keeps a read update that arrives while an older inbox snapshot is still loading', async () => {
    H.tables.notifications = [notification(0)];
    let release = () => {};
    const holdNames = new Promise<void>((resolve) => { release = resolve; });
    H.nameRows.mockImplementationOnce(async (rows) => {
      await holdNames;
      return rows;
    });
    renderAt(<Notifications />);
    await waitFor(() => expect(H.nameRows).toHaveBeenCalledTimes(1));
    vi.useFakeTimers();
    emitNotificationUpdate({ ...notification(0), is_read: true });
    act(() => vi.advanceTimersByTime(150));
    await act(async () => release());

    expect(screen.getByText('0 unread · 1 total')).toBeInTheDocument();
    expect(screen.getByText('Note 0000')).toBeInTheDocument();
  });

  it('uses the last read state per notice both during a stale load and after it', async () => {
    H.tables.notifications = [{ ...notification(0), is_read: true }];
    let release = () => {};
    const holdNames = new Promise<void>((resolve) => { release = resolve; });
    H.nameRows.mockImplementationOnce(async (rows) => {
      await holdNames;
      return rows;
    });
    renderAt(<Notifications />);
    await waitFor(() => expect(H.nameRows).toHaveBeenCalledTimes(1));
    vi.useFakeTimers();
    emitNotificationUpdate({ ...notification(0), is_read: false });
    emitNotificationUpdate({ ...notification(0), is_read: true });
    emitNotificationUpdate({ ...notification(0), is_read: false });
    act(() => vi.advanceTimersByTime(150));
    await act(async () => release());

    expect(screen.getByText('1 unread · 1 total')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Unread only' }));
    expect(screen.getByText('Note 0000')).toBeInTheDocument();
    emitNotificationUpdate({ ...notification(0), is_read: false });
    emitNotificationUpdate({ ...notification(0), is_read: true });
    act(() => vi.advanceTimersByTime(150));
    expect(screen.queryByText('Note 0000')).not.toBeInTheDocument();
    emitNotificationUpdate({ ...notification(0), is_read: false });
    act(() => vi.advanceTimersByTime(150));
    expect(screen.getByText('Note 0000')).toBeInTheDocument();
  });

  it('subscribes to only the signed-in user’s inserts and updates on one inbox channel', async () => {
    H.tables.notifications = [notification(0)];
    renderAt(<Notifications />);
    await screen.findByText('1 unread · 1 total');

    expect([...H.listeners.values()]).toEqual([[
      expect.objectContaining({ event: 'INSERT', filter: 'user_id=eq.user-1' }),
      expect.objectContaining({ event: 'UPDATE', filter: 'user_id=eq.user-1' }),
    ]]);
  });

  it.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'] as const)('catches up once after %s, with no reload on first subscribe', async (downStatus) => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    H.tables.notifications = [notification(0)];
    renderAt(<Notifications />);
    await screen.findByText('1 unread · 1 total');
    const requests = H.notificationRequests;
    vi.useFakeTimers();

    emitNotificationStatus('SUBSCRIBED');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(H.notificationRequests).toBe(requests);

    visibility.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    emitNotificationStatus(downStatus);
    H.tables.notifications[0].is_read = true;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(H.notificationRequests).toBe(requests);

    emitNotificationStatus('SUBSCRIBED');
    emitNotificationStatus('SUBSCRIBED');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(H.notificationRequests).toBe(requests + 1);
    expect(screen.getByText('0 unread · 1 total')).toBeInTheDocument();

    emitNotificationUpdate({ ...notification(0), is_read: false });
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(H.notificationRequests).toBe(requests + 1);
    expect(screen.getByText('1 unread · 1 total')).toBeInTheDocument();
  });

  it('catches up after 30 seconds hidden and skips shorter tab switches', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    H.tables.notifications = [notification(0), notification(1)];
    renderAt(<Notifications />);
    await screen.findByText('2 unread · 2 total');
    const requests = H.notificationRequests;
    vi.useFakeTimers();

    visibility.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    H.tables.notifications.pop();
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(H.notificationRequests).toBe(requests);
    expect(screen.getByText('Note 0001')).toBeInTheDocument();

    visibility.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(H.notificationRequests).toBe(requests);
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByText('1 unread · 1 total')).toBeInTheDocument();
    expect(screen.queryByText('Note 0001')).not.toBeInTheDocument();
    fireEvent(document, new Event('visibilitychange'));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(H.notificationRequests).toBe(requests + 1);
  });

  it('coalesces reconnects during a running catch-up into one follow-up full read', async () => {
    H.tables.notifications = many(notification);
    renderAt(<Notifications />);
    const total = TOTAL.toLocaleString();
    await screen.findByText(`${total} unread · ${total} total`);
    const fullReadRanges = [...H.notificationRanges.mock.calls];
    expect(fullReadRanges.some(([from]) => from > 0)).toBe(true);
    H.notificationRanges.mockClear();
    vi.useFakeTimers();
    let release = () => {};
    const holdNames = new Promise<void>((resolve) => { release = resolve; });
    H.nameRows.mockImplementationOnce(async (rows) => {
      await holdNames;
      return rows;
    });
    const reconnect = () => {
      emitNotificationStatus('CHANNEL_ERROR');
      emitNotificationStatus('SUBSCRIBED');
    };

    emitNotificationStatus('SUBSCRIBED');
    H.tables.notifications[0].is_read = true;
    reconnect();
    await act(async () => vi.advanceTimersByTimeAsync(100));
    reconnect();
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(H.notificationRanges.mock.calls).toEqual(fullReadRanges);
    expect(screen.getByText(`${total} unread · ${total} total`)).toBeInTheDocument();
    H.notificationRanges.mockClear();

    H.tables.notifications[TOTAL - 1].is_read = true;
    reconnect();
    reconnect();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(H.notificationRanges).not.toHaveBeenCalled();
    await act(async () => release());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(H.notificationRanges.mock.calls).toEqual(fullReadRanges);
    expect(screen.getByText(`${(TOTAL - 2).toLocaleString()} unread · ${total} total`)).toBeInTheDocument();
  });

  it('keeps a catch-up queued behind a read that already took its snapshot', async () => {
    H.tables.notifications = [notification(0)];
    let release = () => {};
    const holdNames = new Promise<void>((resolve) => { release = resolve; });
    H.nameRows.mockImplementationOnce(async (rows) => {
      await holdNames;
      return rows;
    });
    renderAt(<Notifications />);
    await waitFor(() => expect(H.nameRows).toHaveBeenCalledTimes(1));
    const requests = H.notificationRequests;
    vi.useFakeTimers();

    emitNotificationStatus('SUBSCRIBED');
    emitNotificationStatus('CHANNEL_ERROR');
    H.tables.notifications[0].is_read = true;
    emitNotificationStatus('SUBSCRIBED');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(H.notificationRequests).toBe(requests);

    await act(async () => release());
    expect(H.notificationRequests).toBe(requests + 1);
    expect(screen.getByText('0 unread · 1 total')).toBeInTheDocument();
  });

  it('coalesces inserts into one first-page read and keeps older rows, including displaced ones', async () => {
    H.tables.notifications = many(notification);
    renderAt(<Notifications />);
    const oldest = `Note ${pad(TOTAL - 1)}`;
    await screen.findByText(oldest);
    const requests = H.notificationRequests;
    H.notificationRanges.mockClear();
    vi.useFakeTimers();

    const first = { ...notification(0), id: 'new-1', title: 'New notice 1', created_at: '2026-11-01T00:00:00Z' };
    const second = { ...first, id: 'new-2', title: 'New notice 2', created_at: '2026-11-02T00:00:00Z' };
    // The in-memory query expects its fixtures in database order.
    H.tables.notifications.unshift(second, first);
    emitNotificationChange('INSERT', first);
    act(() => vi.advanceTimersByTime(100));
    emitNotificationChange('INSERT', second);
    act(() => vi.advanceTimersByTime(149));
    expect(H.notificationRequests).toBe(requests);
    await act(async () => vi.advanceTimersByTimeAsync(1));

    expect(H.notificationRequests).toBe(requests + 1);
    expect(H.notificationRanges.mock.calls).toEqual([[0, SERVER_ROW_CAP - 1]]);
    expect(screen.getByText('New notice 1')).toBeInTheDocument();
    expect(screen.getByText('New notice 2')).toBeInTheDocument();
    expect(screen.getByText(`Note ${pad(SERVER_ROW_CAP - 2)}`)).toBeInTheDocument();
    expect(screen.getByText(oldest)).toBeInTheDocument();
    expect(screen.getAllByText(/^Note \d{4}$/)).toHaveLength(TOTAL);
    expect(screen.getByText('1,012 unread · 1,012 total')).toBeInTheDocument();
  });

  it('shows the load failure instead of loading forever when the sender-name lookup throws', async () => {
    H.tables.notifications = [notification(0)];
    H.nameRows.mockRejectedValueOnce(new Error('network down'));
    renderAt(<Notifications />);
    expect(await screen.findByText('Notifications could not be loaded')).toBeInTheDocument();
  });

  it('retries a failed first-page refresh on the next event and keeps the existing inbox in the meantime', async () => {
    H.tables.notifications = [notification(0)];
    renderAt(<Notifications />);
    await screen.findByText('1 unread · 1 total');
    const requests = H.notificationRequests;
    vi.useFakeTimers();

    H.failNextNotificationRead = true;
    H.tables.notifications.push(notification(1));
    emitNotificationChange('INSERT', notification(1));
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(H.notificationRequests).toBe(requests + 1);
    expect(screen.getByText('1 unread · 1 total')).toBeInTheDocument();
    expect(screen.queryByText('Note 0001')).not.toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(H.notificationRequests).toBe(requests + 1);

    H.tables.notifications[0].is_read = true;
    emitNotificationUpdate(H.tables.notifications[0]);
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(H.notificationRequests).toBe(requests + 2);
    expect(screen.getByText('Note 0001')).toBeInTheDocument();
    expect(screen.getByText('1 unread · 2 total')).toBeInTheDocument();
  });

  it('retries a failed catch-up as a full refresh when a live event arrives', async () => {
    H.tables.notifications = many(notification);
    renderAt(<Notifications />);
    const total = TOTAL.toLocaleString();
    await screen.findByText(`${total} unread · ${total} total`);
    const requests = H.notificationRequests;
    vi.useFakeTimers();

    emitNotificationStatus('SUBSCRIBED');
    emitNotificationStatus('CHANNEL_ERROR');
    H.tables.notifications[TOTAL - 1].is_read = true;
    H.failNextNotificationRead = true;
    emitNotificationStatus('SUBSCRIBED');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(H.notificationRequests).toBe(requests + 1);
    expect(screen.getByText(`${total} unread · ${total} total`)).toBeInTheDocument();

    H.notificationRanges.mockClear();
    emitNotificationUpdate(H.tables.notifications[0]);
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(H.notificationRanges.mock.calls.some(([from]) => from > 0)).toBe(true);
    expect(screen.getByText(`${(TOTAL - 1).toLocaleString()} unread · ${total} total`)).toBeInTheDocument();
    const recoveredRequests = H.notificationRequests;
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(H.notificationRequests).toBe(recoveredRequests);
  });

  it('automatically retries a failed catch-up after 15 seconds without another live event', async () => {
    H.tables.notifications = [notification(0)];
    renderAt(<Notifications />);
    await screen.findByText('1 unread · 1 total');
    const requests = H.notificationRequests;
    vi.useFakeTimers();

    H.tables.notifications[0].is_read = true;
    H.failNextNotificationRead = true;
    emitNotificationStatus('CHANNEL_ERROR');
    emitNotificationStatus('SUBSCRIBED');
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(H.notificationRequests).toBe(requests + 1);

    await act(async () => vi.advanceTimersByTimeAsync(14_999));
    expect(H.notificationRequests).toBe(requests + 1);
    expect(screen.getByText('1 unread · 1 total')).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(H.notificationRequests).toBe(requests + 2);
    expect(screen.getByText('0 unread · 1 total')).toBeInTheDocument();
  });

  it('shows the load failure after two automatic retries and recovers with Try again', async () => {
    H.tables.notifications = [notification(0)];
    renderAt(<Notifications />);
    await screen.findByText('1 unread · 1 total');
    const requests = H.notificationRequests;
    vi.useFakeTimers();

    H.tables.notifications.push(notification(1));
    H.failNextNotificationRead = true;
    emitNotificationStatus('CHANNEL_ERROR');
    emitNotificationStatus('SUBSCRIBED');
    await act(async () => vi.advanceTimersByTimeAsync(150));

    H.failNextNotificationRead = true;
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(H.notificationRequests).toBe(requests + 2);
    await act(async () => vi.advanceTimersByTimeAsync(59_999));
    expect(H.notificationRequests).toBe(requests + 2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    H.failNextNotificationRead = true;
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(H.notificationRequests).toBe(requests + 3);
    expect(screen.getByRole('alert')).toHaveTextContent('Notifications could not be loaded');
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(H.notificationRequests).toBe(requests + 3);

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try again' })));
    expect(H.notificationRequests).toBe(requests + 4);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Note 0001')).toBeInTheDocument();
  });

  it('recovers from an initial load failure when a notice arrives', async () => {
    H.tables.notifications = [notification(0)];
    H.failNextNotificationRead = true;
    renderAt(<Notifications />);
    await screen.findByText('Notifications could not be loaded');
    vi.useFakeTimers();

    H.tables.notifications.push(notification(1));
    emitNotificationChange('INSERT', notification(1));
    await act(async () => vi.advanceTimersByTimeAsync(150));

    expect(screen.queryByText('Notifications could not be loaded')).not.toBeInTheDocument();
    expect(screen.getByText('2 unread · 2 total')).toBeInTheDocument();
  });

  it('reconciles a notice deleted elsewhere on the next insert refresh', async () => {
    H.tables.notifications = [notification(0)];
    renderAt(<Notifications />);
    await screen.findByText('1 unread · 1 total');
    vi.useFakeTimers();

    H.tables.notifications = [notification(1)];
    emitNotificationChange('INSERT', notification(1));
    await act(async () => vi.advanceTimersByTimeAsync(150));

    expect(screen.queryByText('Note 0000')).not.toBeInTheDocument();
    expect(screen.getByText('Note 0001')).toBeInTheDocument();
    expect(screen.getByText('1 unread · 1 total')).toBeInTheDocument();
  });

  it('updates the count within one second while 1,000 read events are still arriving', async () => {
    H.tables.notifications = many(notification);
    renderAt(<Notifications />);
    const total = TOTAL.toLocaleString();
    await screen.findByText(`${total} unread · ${total} total`);
    const requests = H.notificationRequests;
    vi.useFakeTimers();

    function streamGroups(from: number, to: number) {
      act(() => {
        for (let start = from; start < to; start += 50) {
          for (let i = start; i < start + 50; i++) {
            emitNotificationUpdate({ ...notification(i), is_read: true });
          }
          vi.advanceTimersByTime(100);
        }
      });
    }

    streamGroups(0, 500);
    expect(screen.getByText(`510 unread · ${total} total`)).toBeInTheDocument();
    streamGroups(500, 1000);
    expect(screen.getByText(`10 unread · ${total} total`)).toBeInTheDocument();
    expect(H.notificationRequests).toBe(requests);
  });

  it('searches old notifications and distinguishes filtered results from an empty inbox', async () => {
    H.tables.notifications = [
      ...many(notification),
      { ...notification(TOTAL + 1), title: 'Office archive', message: 'North field report', is_read: true },
    ];
    renderAt(<Notifications />);
    const search = await screen.findByRole('searchbox', { name: 'Search notifications' });
    fireEvent.change(search, { target: { value: ' NORTH FIELD ' } });
    expect(screen.getByText('Office archive')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('1 matching');
    expect(screen.queryByText('Note 0000')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Unread only' }));
    expect(screen.getByText('No matching notifications')).toBeInTheDocument();
    expect(screen.queryByText('No notifications')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(search).toHaveValue('');
    expect(screen.getByText('Office archive')).toBeInTheDocument();
    expect(screen.getByText('Note 0000')).toBeInTheDocument();
  });

  it('the bell counts every unread notification in the database, not the unread among the 20 it loads', async () => {
    H.tables.notifications = many(notification);
    renderAt(<NotificationsPanel />);
    fireEvent.click(await screen.findByTitle('Notifications'));
    expect(await screen.findByText(`${TOTAL.toLocaleString()} unread`)).toBeInTheDocument();
    // The dropdown still shows only the newest 20.
    expect(screen.getAllByText(/^Note \d{4}$/)).toHaveLength(20);
  });

  it("another person signing in clears the last person's notifications at once, before their own read lands", async () => {
    H.tables.notifications = [notification(0), notification(1)];
    const view = render(<MemoryRouter><NotificationsPanel /></MemoryRouter>);
    fireEvent.click(await screen.findByTitle('Notifications'));
    expect(await screen.findByText('Note 0000')).toBeInTheDocument();

    // user-2's reads are slow; user-1's list must not stay up, clickable, meanwhile.
    let release = () => {};
    H.hold = new Promise<void>((r) => { release = r; });
    H.profile = { id: 'user-2', role: 'admin', full_name: 'Second', is_active: true };
    view.rerender(<MemoryRouter><NotificationsPanel /></MemoryRouter>);
    await waitFor(() => expect(screen.queryByText('Note 0000')).not.toBeInTheDocument());

    release();
    // user-2 has none of user-1's notifications.
    expect(await screen.findByText('No notifications')).toBeInTheDocument();
  });
});
