import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const read = (...parts: string[]) => readFileSync(join(root, ...parts), 'utf8').replace(/\r\n/g, '\n');
const predicate = read(
  'scripts',
  'db-invariant-sweeps',
  'predicates',
  'returns-lifecycle-rpc-owned.sql',
);
const smoke = read('scripts', 'smoke', 'smoke-return-credit-chain.sql');

describe('applied return creation write boundary', () => {
  it('has standing catalog drift predicates for policies and inherited privileges', () => {
    expect(predicate).toContain("p.polcmd IN ('a', '*')");
    expect(predicate).toContain(
      "has_table_privilege('authenticated', 'public.returns', 'INSERT')",
    );
    expect(predicate).toContain("has_table_privilege('anon', 'public.returns', 'INSERT')");
    expect(predicate).toContain("p.polcmd IN ('a', 'w', 'd', '*')");
    expect(predicate).toContain(
      "has_table_privilege('authenticated', 'public.return_items', 'DELETE')",
    );
    expect(predicate).toContain("has_table_privilege('anon', 'public.return_items', 'DELETE')");
  });

  it('has rollback-only behavioral probes plus the canonical positive path', () => {
    expect(smoke).toContain("current_user <> 'authenticated'");
    expect(smoke).toMatch(
      /SET LOCAL ROLE authenticated;[\s\S]*current_user <> 'authenticated'[\s\S]*BEGIN\s+INSERT INTO public\.returns[\s\S]*WHEN insufficient_privilege THEN[\s\S]*END;\s+RESET ROLE;/i,
    );
    expect(smoke).toMatch(
      /SET LOCAL ROLE authenticated;[\s\S]*current_user <> 'authenticated'[\s\S]*BEGIN\s+UPDATE public\.return_items[\s\S]*WHEN insufficient_privilege THEN[\s\S]*END;\s+RESET ROLE;/i,
    );
    expect(smoke).toContain('v_res := create_return(');
    expect(smoke).toContain("RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'");
  });
});
