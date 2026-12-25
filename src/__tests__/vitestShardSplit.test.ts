// CI runs the Vitest files in three shards (vitest.shard.config.ts). A file that
// no shard picks would silently stop running, so the split is checked here.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadShardWeights, pickShard, type ShardWeights } from '../../scripts/ci/vitest-shard-split';

const SHARDS = 3;
// The two places vite.config.ts `test.include` looks.
const testFiles = [
  ...readdirSync(path.resolve(process.cwd(), 'src'), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.test\.tsx?$/.test(file))
    .map((file) => `src/${file.replaceAll('\\', '/')}`),
  'proofs/maps-step0/staging-probe.test.mjs',
];
const committed = loadShardWeights(path.resolve(process.cwd(), 'scripts/ci/vitest-shard-weights.json'));

const split = (files: string[], weights: ShardWeights) =>
  Array.from({ length: SHARDS }, (_, i) => pickShard(files, (file) => file, i + 1, SHARDS, weights));

const expectExactlyOnce = (files: string[], weights: ShardWeights) => {
  const shards = split(files, weights);
  expect(shards.flat().sort()).toEqual([...files].sort());
};

const loadText = (text: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'shard-weights-'));
  try {
    const file = path.join(dir, 'weights.json');
    writeFileSync(file, text);
    return loadShardWeights(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe('Vitest CI shard split', () => {
  it('puts every real test file in exactly one shard with the committed weights', () => {
    expect(testFiles.length).toBeGreaterThan(500);
    expect(committed.files['src/pages/QuoteBuilder.test.tsx']).toBeGreaterThan(0);
    expectExactlyOnce(testFiles, committed);
  });

  it('keeps new, renamed and unlisted files, and ignores weights for files that are gone', () => {
    const files = [...testFiles, 'src/brand-new.test.ts', 'src/pages/QuoteBuilderRenamed.test.tsx', 'src/constructor.test.ts'];
    expectExactlyOnce(files, committed);
    expectExactlyOnce(files, { default: 2, files: { 'src/deleted.test.ts': 900 } });
    expectExactlyOnce(['__proto__', 'constructor', 'toString'], committed);
  });

  it('gives each shard the same answer whatever order the files arrive in', () => {
    expect(split([...testFiles].reverse(), committed)).toEqual(split(testFiles, committed));
  });

  it('falls back to equal weights when the weights file is missing or malformed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad = [
      loadShardWeights('does-not-exist.json'),
      loadText('{ not json'),
      loadText('null'),
      loadText('[]'),
      loadText('{"default":-4,"files":{"src/a.test.ts":"9","src/b.test.ts":0,"src/c.test.ts":null}}'),
      loadText('{"default":1e999,"files":7}'),
    ];
    warn.mockRestore();
    for (const weights of bad) {
      expect(weights).toEqual({ default: 1, files: {} });
      expectExactlyOnce(testFiles, weights);
    }
  });

  it('evens out the load: the heaviest file does not drag other heavy files with it', () => {
    const weights = { default: 1, files: { big: 100, mid1: 50, mid2: 50 } };
    expect(split(['s1', 'mid2', 'big', 's2', 'mid1'], weights)).toEqual([['big'], ['mid1', 's1'], ['mid2', 's2']]);
  });

  it('handles fewer files than shards', () => {
    expectExactlyOnce(['only.test.ts'], committed);
    expectExactlyOnce([], committed);
  });
});
