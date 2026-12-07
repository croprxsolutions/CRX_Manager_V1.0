/**
 * The date each product's cost last changed, for the cost-age dot (Mason, 2026-12-06). Read through
 * get_product_cost_dates (admin, sales rep and office only; the date, never the cost). Every dot on a
 * screen asks here, and the asks made in the same moment go to the server as one call.
 */
import { assertRpcResult, supabase } from './db';
import { Sentry } from './sentry';

/** The server refuses more than 5000 ids per call. */
const CHUNK = 1000;
// shortcut: a cost changed while a screen is open shows its old date for up to 10 minutes; fine for an advisory dot.
const CACHE_MS = 10 * 60_000;

/** string = the cost's date, null = the product has no recorded date. */
type Entry = { value: string | null; at: number };
const cache = new Map<string, Entry>();
let waiting = new Map<string, Array<(value: string | null | undefined) => void>>();
let scheduled = false;
let cacheUser: string | null = null;

async function flush() {
  const batch = waiting;
  const owner = cacheUser;
  waiting = new Map();
  scheduled = false;
  const ids = [...batch.keys()];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    let byId: Record<string, string | null> | null = null;
    try {
      const { data, error } = await supabase.rpc('get_product_cost_dates', { p_product_ids: chunk });
      if (error) throw error;
      byId = assertRpcResult<Record<string, string | null>>(data, 'get_product_cost_dates');
    } catch (err) {
      Sentry.captureException(err, { extra: { context: 'get_product_cost_dates' } });
    }
    const now = Date.now();
    for (const id of chunk) {
      // A failed call or an unknown product is undefined (the dot hides) and is not cached; only the
      // server's explicit null means "no recorded date".
      const value = byId && id in byId ? byId[id] : undefined;
      if (value !== undefined && cacheUser === owner) cache.set(id, { value, at: now });
      for (const resolve of batch.get(id) ?? []) resolve(value);
    }
  }
}

/**
 * The product's cost date (YYYY-MM-DD, or null when none is recorded), or undefined when it could not
 * be read. The cache belongs to one signed-in user: another user starts empty.
 */
export function loadCostDate(userId: string, productId: string): Promise<string | null | undefined> {
  if (cacheUser !== userId) {
    cache.clear();
    cacheUser = userId;
  }
  const hit = cache.get(productId);
  if (hit && Date.now() - hit.at < CACHE_MS) return Promise.resolve(hit.value);
  return new Promise((resolve) => {
    waiting.set(productId, [...(waiting.get(productId) ?? []), resolve]);
    if (!scheduled) {
      scheduled = true;
      setTimeout(() => { void flush(); }, 0);
    }
  });
}

/** Test-only: forget every cached date. */
export function clearCostDateCache() {
  cache.clear();
  cacheUser = null;
}
