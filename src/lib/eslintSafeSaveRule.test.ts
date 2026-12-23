/**
 * local-rules/save-through-safe-save: a save goes through useSafeSave (safe-save plan 2.6).
 * The lint run proves the list matches the code; these tests prove the rule catches a new save,
 * and that the list can only get shorter.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { RuleTester } from 'eslint';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const rule = require('../../eslint-local-rules/rules/save-through-safe-save.cjs');
const outside: Record<string, string[]> = require('../../eslint-local-rules/saves-outside-safe-save.json');

/** Lower this when a save moves or is deleted. It never goes up. */
const MOST_ALLOWED = 304;

describe('the list of saves outside useSafeSave', () => {
  it('only shrinks', () => {
    expect(Object.values(outside).flat().length).toBe(MOST_ALLOWED);
  });

  it('names files that exist', () => {
    for (const [file, saves] of Object.entries(outside)) {
      expect(existsSync(file), file).toBe(true);
      expect(saves.length, file).toBeGreaterThan(0);
    }
  });
});

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const HOOK = `const save = useSafeSave('x', userId, 'new', { idField: 'id', creates: true }); `;
const inFile = (name: string) => `/repo/src/pages/${name}`;
const [listedFile, [listedSave, ...otherSaves]] = Object.entries(outside).find(([, saves]) => saves.length === 1)!;

new RuleTester({ languageOptions: { ecmaVersion: 2022, sourceType: 'module' } }).run('save-through-safe-save', rule, {
  valid: [
    // sent by useSafeSave, with the key it hands over
    { filename: inFile('New.tsx'), code: `${HOOK}save.run({ content: args, send: (key, signal) => supabase.rpc('manual_inventory_add', { ...args, p_idempotency_key: key }).abortSignal(signal) });` },
    { filename: inFile('New.tsx'), code: `${HOOK}const request = { send: async (key) => { const { data } = await supabase.rpc('release_inventory_hold', { p_hold_id: id, p_idempotency_key: key }); return data; } };` },
    // a read
    { filename: inFile('New.tsx'), code: `const { data } = await supabase.rpc('get_inventory_position', { p_season: 2027 });` },
    // a save that was here when the check began
    { filename: `/repo/${listedFile}`, code: `await supabase.rpc('${listedSave}', { p_idempotency_key: idem.getKey() });` },
  ],
  invalid: [
    { filename: inFile('New.tsx'), code: `await supabase.rpc('manual_inventory_add', { p_idempotency_key: idem.getKey() });`, errors: [{ messageId: 'outside' }] },
    // no key passed at all: worse, not exempt
    { filename: inFile('New.tsx'), code: `await supabase.rpc('manual_inventory_add', { p_quantity: 1 });`, errors: [{ messageId: 'outside' }] },
    { filename: inFile('New.tsx'), code: `await supabase.rpc('manual_inventory_add', args);`, errors: [{ messageId: 'outside' }] },
    // a function the generated types do not know yet
    { filename: inFile('New.tsx'), code: `await supabase.rpc('brand_new_save', { p_idempotency_key: idem.getKey() });`, errors: [{ messageId: 'outside' }] },
    // the key is required in the types, not optional
    { filename: inFile('New.tsx'), code: `await supabase.rpc('set_job_payer_program_link', args);`, errors: [{ messageId: 'outside' }] },
    // other ways to write the call
    { filename: inFile('New.tsx'), code: `await supabase['rpc']('manual_inventory_add', args);`, errors: [{ messageId: 'outside' }] },
    { filename: inFile('New.tsx'), code: `await supabase.rpc(name, args);`, errors: [{ messageId: 'outside' }] },
    { filename: inFile('New.tsx'), code: `await supabase.rpc(name, { ...args });`, errors: [{ messageId: 'outside' }] },
    // a later spread can replace the hook's key
    { filename: inFile('New.tsx'), code: `${HOOK}save.run({ send: (key) => supabase.rpc('manual_inventory_add', { p_idempotency_key: key, ...args }) });`, errors: [{ messageId: 'outside' }] },
    // shaped like a safe save, in a file that never uses it
    { filename: inFile('New.tsx'), code: `const request = { send: (key) => supabase.rpc('manual_inventory_add', { p_idempotency_key: key }) };`, errors: [{ messageId: 'outside' }] },
    // inside send, but with another key than the one handed over
    { filename: inFile('New.tsx'), code: `${HOOK}save.run({ send: (key) => supabase.rpc('manual_inventory_add', { p_idempotency_key: idem.getKey() }) });`, errors: [{ messageId: 'outside' }] },
    { filename: inFile('New.tsx'), code: `${HOOK}save.run({ send: (key) => supabase.rpc('manual_inventory_add', args) });`, errors: [{ messageId: 'outside' }] },
    // a second save added to a file that is on the list
    {
      filename: `/repo/${listedFile}`,
      code: `await supabase.rpc('${listedSave}', { p_idempotency_key: idem.getKey() }); await supabase.rpc('brand_new_save', { p_idempotency_key: idem.getKey() });`,
      errors: [{ messageId: 'outside' }],
    },
    // the listed save sent from a second place in the same file
    {
      filename: `/repo/${listedFile}`,
      code: `await supabase.rpc('${listedSave}', { p_idempotency_key: a }); await supabase.rpc('${listedSave}', { p_idempotency_key: b });`,
      errors: [{ messageId: 'outside' }],
    },
    // moved: the entry has to go
    { filename: `/repo/${listedFile}`, code: `const nothing = true;`, errors: [listedSave, ...otherSaves].map(() => ({ messageId: 'settled' })) },
  ],
});
