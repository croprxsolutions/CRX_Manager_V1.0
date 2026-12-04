/** Replays the real schema in an isolated Docker container and proves #2954 before and after. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { NAME, USERS, attempt, buildContainer, id, psql, refuse, removeContainer, seedUsers } from './undo-paths/harness.mjs';

const migration = '20270417085000_retire_cycle_counted_stock_row.sql';
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const chain = read('./smoke-retire-cycle-counted-stock-row.sql');

function runChain(prefix = '') {
  const result = psql(`SET request.jwt.claim.sub = '${USERS.admin}';\n${prefix}\n${chain}`, { allowFailure: true });
  assert.equal(result.status, 3, result.stdout + result.stderr);
  assert.match(result.stderr, /^ERROR:\s+SMOKE_PASS_ROLLBACK\r?$/m);
}

async function proveLockedCountLine() {
  const stock = id('d2954');
  const count = id('c2954');
  const product = id('b2954');
  psql(`INSERT INTO public.products (id, product_name, is_active, product_form, inventory_unit)
      VALUES ('${product}', '[SMOKE 2954] lock fixture', true, 'liquid', 'Gal');
    INSERT INTO public.inventory (id, product_id, location, quantity_available)
      VALUES ('${stock}', '${product}', '[SMOKE 2954] Lock', 0);
    INSERT INTO public.cycle_counts (id, count_number, warehouse, initiated_by)
      VALUES ('${count}', 'SMOKE-2954-LOCK', '[SMOKE 2954] Lock', '${USERS.admin}');
    INSERT INTO public.cycle_count_items (cycle_count_id, product_id, inventory_id)
      VALUES ('${count}', '${product}', '${stock}');
    UPDATE public.cycle_counts SET status = 'completed' WHERE id = '${count}';`);

  const retire = `r := public.retire_inventory_item('${stock}', NULL, '2954-lock');`;
  for (const user of [USERS.rep, USERS.driver, USERS.applicator]) {
    assert.equal(attempt(user, `${refuse(retire)} v := t;`), 'ok|Admin access required to retire an inventory item');
  }

  // Completion can hold the count line before it asks for the inventory row.
  const locker = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1']);
  const closed = once(locker, 'close');
  let stderr = '';
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Race fixture did not take its line lock: ${stderr}`)), 10000);
      locker.once('error', (error) => { clearTimeout(timer); reject(error); });
      locker.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Race session exited ${code}: ${stderr}`)); });
      locker.stderr.on('data', (chunk) => {
        stderr += chunk;
        if (stderr.includes('COUNT_LINE_LOCKED')) { clearTimeout(timer); resolve(); }
      });
      locker.stdin.write(`BEGIN;
        SELECT 1 FROM public.cycle_count_items WHERE cycle_count_id = '${count}' FOR UPDATE;
        DO $$ BEGIN RAISE NOTICE 'COUNT_LINE_LOCKED'; END $$;\n`);
    });
    assert.equal(attempt(USERS.admin, `SET LOCAL statement_timeout = '3s';
      ${refuse(retire)} v := t || '|' || EXISTS (SELECT 1 FROM public.inventory WHERE id = '${stock}');`),
    'ok|A cycle count for this stock row is being changed. Try again in a moment.|true');
  } finally {
    locker.stdin.end('ROLLBACK;\n');
    const [status] = await closed;
    assert.equal(status, 0, stderr);
  }
}

try {
  buildContainer({ stopBefore: migration });
  seedUsers();
  runChain("SET crx.retire_2954_before = 'on';");
  console.log('[before] completed count blocks retirement with a foreign-key error. Ordinary retirement succeeds.');

  const sql = read(`../../supabase/migrations/${migration}`);
  const applied = psql(`BEGIN;\n${sql}\nCOMMIT;`);
  assert.match(applied.stderr, /POSTFLIGHT_OK/);
  runChain();
  console.log('[after] completed and cancelled history preserved. Open count and unsafe reversal refused. Zero-variance reversal and ordinary retirement succeed.');
  await proveLockedCountLine();
  console.log('[after] non-admins denied. Locked count line returns a retry message with stock intact.');
  console.log('RETIRE_CYCLE_COUNTED_STOCK_ROW_PROOF_PASS');
} finally {
  removeContainer();
}
