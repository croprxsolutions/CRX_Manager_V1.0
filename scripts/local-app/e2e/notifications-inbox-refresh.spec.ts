import { expect, test, type WebSocketRoute } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { localSql } from './local-db';

type Binding = { id: number; event: string; table: string; filter?: string };
type NoticeChange = { id: string; user_id: string; is_read?: boolean };

// The isolated Docker stack has PostgREST and Auth. Simulate Realtime on the wire so
// this proof exercises the browser's actual Supabase client and subscription filters.
function realtimeFixture(socket: WebSocketRoute) {
  const channels = new Map<string, { joinRef: string; bindings: Binding[] }>();
  let nextId = 0;
  socket.onMessage((message) => {
    const [joinRef, ref, topic, event, payload] = JSON.parse(message.toString()) as [
      string, string, string, string, { config?: { postgres_changes?: Omit<Binding, 'id'>[] } },
    ];
    if (event === 'phx_join') {
      const bindings = (payload.config?.postgres_changes ?? []).map((binding) => ({ ...binding, id: ++nextId }));
      channels.set(topic, { joinRef, bindings });
      socket.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', {
        status: 'ok', response: { postgres_changes: bindings },
      }]));
    } else if (event === 'heartbeat' || event === 'phx_leave') {
      if (event === 'phx_leave') channels.delete(topic);
      socket.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: {} }]));
    }
  });

  return {
    channels,
    disconnect: () => socket.close({ code: 1011, reason: 'Simulated Realtime outage' }),
    emit(type: 'UPDATE' | 'INSERT', row: NoticeChange) {
      for (const [topic, { joinRef, bindings }] of channels) {
        const ids = bindings.filter((binding) => binding.table === 'notifications'
          && (binding.event === '*' || binding.event === type)
          && (!binding.filter || binding.filter === `user_id=eq.${row.user_id}`))
          .map((binding) => binding.id);
        if (ids.length === 0) continue;
        socket.send(JSON.stringify([joinRef, null, topic, 'postgres_changes', {
          ids,
          data: {
            type, schema: 'public', table: 'notifications', commit_timestamp: new Date().toISOString(),
            columns: [{ name: 'id', type: 'uuid' }, { name: 'user_id', type: 'uuid' }, { name: 'is_read', type: 'bool' }],
            record: row,
          },
        }]));
      }
    },
  };
}

test('inbox keeps older notices, applies live changes and catches up after a dropped socket', async ({ page }) => {
  test.setTimeout(90_000);
  const email = process.env.LOCAL_TEST_EMAIL!.replace(/'/g, "''");
  const adminId = localSql(`SELECT id FROM auth.users WHERE email = '${email}'`);
  expect(adminId).toMatch(/^[a-f0-9-]{36}$/);
  const prefix = randomUUID().slice(0, 24);
  const id = (index: number) => prefix + String(index).padStart(12, '0');
  const title = `Inbox proof ${prefix.slice(0, 8)}`;
  const count = (unread: bigint, total: bigint) => `${unread.toLocaleString('en-US')} unread · ${total.toLocaleString('en-US')} total`;
  const [originalUnread, originalTotal] = localSql(`SELECT count(*) FILTER (WHERE NOT is_read), count(*)
    FROM public.notifications WHERE user_id = '${adminId}'`).split('|').map(BigInt);

  try {
    localSql(`INSERT INTO public.notifications (id, user_id, title, notification_type, created_at)
      SELECT ('${prefix}' || lpad(i::text, 12, '0'))::uuid, '${adminId}', '${title} ' || i, 'mention',
        '2098-01-01T00:00:00Z'::timestamptz - i * interval '1 minute'
      FROM generate_series(1, 1001) AS series(i)`);

    let feed: ReturnType<typeof realtimeFixture> | undefined;
    let realtimeAvailable = true;
    await page.routeWebSocket(/\/realtime\/v1\/websocket/, async (socket) => {
      if (realtimeAvailable) {
        feed = realtimeFixture(socket);
      } else {
        await socket.close({ code: 1011, reason: 'Simulated Realtime outage' });
      }
    });
    await page.addLocatorHandler(
      page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
      async (dialog) => { await dialog.getByRole('button', { name: 'Close' }).click(); },
    );
    await page.goto('/login');
    await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
    await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);
    await page.goto('/notifications');
    const inbox = page.getByRole('main');
    const oldest = inbox.getByText(`${title} 1001`, { exact: true });
    const newest = inbox.getByText(`${title} 0`, { exact: true });
    await expect(oldest).toBeVisible({ timeout: 30_000 });
    const filter = `user_id=eq.${adminId}`;
    await expect.poll(() => [...(feed?.channels.values() ?? [])]
      .map(({ bindings }) => bindings.filter(({ table }) => table === 'notifications')
        .map(({ event, filter }) => ({ event, filter })))
      .filter((bindings) => bindings.length > 0)
      .sort((a, b) => a.length - b.length))
      .toEqual([
        [{ event: '*', filter }], // Header bell.
        [{ event: 'INSERT', filter }, { event: 'UPDATE', filter }], // Inbox.
      ]);
    await expect(inbox.getByText(count(originalUnread + 1001n, originalTotal + 1001n))).toBeVisible();

    await inbox.getByRole('button', { name: 'Unread only' }).click();
    const target = { id: id(1001), user_id: adminId };
    localSql(`UPDATE public.notifications SET is_read = true WHERE id = '${target.id}'`);
    feed!.emit('UPDATE', { ...target, is_read: true });
    await expect(oldest).toHaveCount(0);
    localSql(`UPDATE public.notifications SET is_read = false WHERE id = '${target.id}'`);
    feed!.emit('UPDATE', { ...target, is_read: false });
    await expect(oldest).toBeVisible();

    const inboxOffsets: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      const offset = url.searchParams.get('offset');
      if (url.pathname === '/rest/v1/notifications' && offset !== null) inboxOffsets.push(offset);
    });
    localSql(`INSERT INTO public.notifications (id, user_id, title, notification_type, created_at)
      VALUES ('${id(0)}', '${adminId}', '${title} 0', 'mention', '2099-01-01T00:00:00Z')`);
    feed!.emit('INSERT', { id: id(0), user_id: adminId });
    await expect(newest).toBeVisible();
    await expect(oldest).toBeVisible();
    await expect(inbox.getByText(count(originalUnread + 1002n, originalTotal + 1002n))).toBeVisible();
    expect(inboxOffsets).toEqual(['0']);

    const burstNotice = { id: id(1), user_id: adminId, is_read: true };
    localSql(`UPDATE public.notifications SET is_read = true WHERE id = '${burstNotice.id}'`);
    feed!.emit('UPDATE', burstNotice);
    const stream = setInterval(() => feed!.emit('UPDATE', burstNotice), 50);
    try {
      await expect(inbox.getByText(count(originalUnread + 1001n, originalTotal + 1002n))).toBeVisible({ timeout: 2500 });
      expect(inboxOffsets).toEqual(['0']);
    } finally {
      clearInterval(stream);
    }

    await test.step('catch up on an older notice changed while Realtime was down', async () => {
      const disconnectedFeed = feed!;
      realtimeAvailable = false;
      await disconnectedFeed.disconnect();
      // The oldest fixture is outside page one. Its read status changes without a wire event.
      localSql(`UPDATE public.notifications SET is_read = true WHERE id = '${target.id}'`);
      await expect(oldest).toBeVisible();

      realtimeAvailable = true;
      await expect.poll(() => feed !== disconnectedFeed && [...(feed?.channels.values() ?? [])]
        .some(({ bindings }) => bindings.some(({ event }) => event === 'UPDATE')), { timeout: 30_000 }).toBe(true);
      await expect(oldest).toHaveCount(0);
      await expect(inbox.getByText(count(originalUnread + 1000n, originalTotal + 1002n))).toBeVisible();
    });
  } finally {
    localSql(`DELETE FROM public.notifications WHERE user_id = '${adminId}' AND id::text LIKE '${prefix}%'`);
  }
});
