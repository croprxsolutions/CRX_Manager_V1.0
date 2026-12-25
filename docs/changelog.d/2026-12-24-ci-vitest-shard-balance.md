## 2026-12-24 - CI splits the Vitest shards by run time

- The three CI test shards used to split files by count, so one shard often ran about twice as long as another. CI now uses `vitest.shard.config.ts`, which splits them by measured seconds per file (`scripts/ci/vitest-shard-weights.json`). Same files, same three shards, same job names, same coverage ratchet.
- The weights only steer speed. A new, renamed or unlisted file gets the default weight and still runs in exactly one shard; a missing or malformed weights file splits by count. `src/__tests__/vitestShardSplit.test.ts` checks this against the real file list.
- Local `npm test` does not read the CI config.
