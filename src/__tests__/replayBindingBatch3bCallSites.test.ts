/**
 * Replay-binding batch 3b (migration 20261019235000): cancel_delivery, void_delivery and void_order
 * replay a saved result only for the same person and the exact same request (the record and the
 * reason). Each screen therefore keys its retry per (record, reason): an edited reason gets its own
 * key, an exact retry reuses the first one, and the key is retired only after a confirmed result.
 *
 * On ANY replay-binding refusal ('intent', 'actor' or 'receipt') the screen retires the key and
 * reloads, as batch 3a does for completions: none of the three can repeat (the next try runs under
 * a fresh key and the body refuses a delivery already cancelled or voided, or an order no longer
 * fulfilled), so a retired key can never reverse the same record twice.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

// [file, rpc, key hook, scope variable, reason expression, reload call]
const SITES: Array<[string, string, string, string, string, string]> = [
  ['src/pages/DeliveryDetail.tsx', 'cancel_delivery', 'cancelIdem', 'cancelScope', "cancelReason.trim() || 'Cancelled'", 'fetchDelivery'],
  ['src/pages/DeliveryDetail.tsx', 'void_delivery', 'voidIdem', 'voidScope', 'voidReason.trim()', 'fetchDelivery'],
  ['src/pages/OrderDetail.tsx', 'void_order', 'voidOrderIdem', 'voidScope', "voidReason.trim() || 'Voided by admin'", 'fetchOrder'],
];

/** The handler body that sends `rpc`, from the reason line to the next handler. */
function handlerFor(source: string, rpc: string): string {
  const call = source.indexOf(`.rpc('${rpc}', {`);
  expect(call, `${rpc} call not found`).toBeGreaterThan(-1);
  const start = source.lastIndexOf('const reason = ', call);
  expect(start, `${rpc}: the reason is not read once before the call`).toBeGreaterThan(-1);
  const end = source.indexOf('\n  };', call);
  expect(end, `${rpc}: handler end not found`).toBeGreaterThan(-1);
  return source.slice(start, end);
}

describe('replay-binding batch 3b call sites key each retry to the exact request', () => {
  for (const [file, rpc, hook, scope, reasonExpr, reload] of SITES) {
    describe(`${file}: ${rpc}`, () => {
      const handler = handlerFor(read(file), rpc);

      it('reads the reason once and keys the retry by (record, reason)', () => {
        expect(handler.startsWith(`const reason = ${reasonExpr};`)).toBe(true);
        expect(handler).toMatch(new RegExp(`const ${scope} = JSON\\.stringify\\(\\[(?:id!|order\\.id), reason\\]\\);`));
        expect(handler).toContain(`p_idempotency_key: idemKey,`);
        expect(handler).toMatch(new RegExp(`const idemKey = ${hook}\\.getKeyFor\\(${scope}\\);`));
        // The reason sent is the one the scope was built from, and the record is the scoped one.
        expect(handler).toMatch(/p_(?:cancel_)?reason: reason,/);
        expect(handler).not.toMatch(new RegExp(`${hook}\\.(?:getKey|resetKey)\\(\\)`));
      });

      it('retires the key only after the verified reply', () => {
        const assertAt = handler.indexOf(`'${rpc}');`);
        const resetAt = handler.indexOf(`${hook}.resetKeyFor(${scope});`, assertAt);
        expect(assertAt).toBeGreaterThan(-1);
        expect(handler.slice(Math.max(0, assertAt - 400), assertAt)).toContain('assertRpcResult');
        expect(resetAt).toBeGreaterThan(assertAt);
      });

      it('retires the key and reloads on any binding refusal', () => {
        expect(handler).toMatch(new RegExp(
          `if \\(getIdempotencyBindingRejection\\((?:err|error)\\)\\) \\{\\n\\s*${hook}\\.resetKeyFor\\(${scope}\\);\\n\\s*${reload}\\(\\);\\n\\s*\\}`,
        ));
        expect(handler).not.toMatch(/bindingRejection === 'intent' \|\| bindingRejection === 'actor'/);
      });

      it('an empty reply cannot strand the button: the call and its check sit in try, loading resets in finally', () => {
        const tryAt = handler.indexOf('try {');
        const callAt = handler.indexOf(`.rpc('${rpc}', {`);
        const assertAt = handler.indexOf(`'${rpc}');`);
        const catchAt = handler.indexOf('} catch (', assertAt);
        expect(tryAt).toBeGreaterThan(-1);
        expect(callAt).toBeGreaterThan(tryAt);
        // No block closes between that try and the call, so the call is inside it (not after an
        // earlier, unrelated try).
        expect(handler.slice(tryAt + 'try {'.length, callAt)).not.toMatch(/\n\s*\}/);
        // The catch found is the first one after the call, and it closes that same try.
        expect(handler.indexOf('} catch (', callAt)).toBe(catchAt);
        expect(catchAt).toBeGreaterThan(assertAt);
        expect(handler.slice(catchAt)).toMatch(/\} finally \{\n\s*set(?:Cancelling|Voiding)\(false\);\n\s*\}$/);
      });
    });
  }

  it('the void-order button no longer retires a key on open (each request has its own key)', () => {
    expect(read('src/pages/OrderDetail.tsx')).not.toContain('voidOrderIdem.resetKey();');
  });
});
