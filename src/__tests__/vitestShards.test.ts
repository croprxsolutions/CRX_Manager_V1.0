// @vitest-environment node
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TestSpecification } from 'vitest/node';
import BalancedSequencer from '../../vitest.sequencer';

const root = resolve(process.cwd());
const app = { name: 'app' };
const files = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.test\.tsx?$/.test(file))
  .map((file) => ({ moduleId: join(root, 'src', file), project: app }) as TestSpecification);
files.push({ moduleId: join(root, 'proofs/maps-step0/staging-probe.test.mjs'), project: app } as TestSpecification);

function sequencer(index: number, count: number) {
  const context = { config: { root, shard: { index, count } } };
  return new BalancedSequencer(context as unknown as ConstructorParameters<typeof BalancedSequencer>[0]);
}

describe('test files shared between CI shards', () => {
  it.each([1, 2, 3, 4, 7])('puts every file in exactly one of %i shards', async (count) => {
    const shards = await Promise.all(
      // Each shard is its own machine, which may find the files in a different order.
      Array.from({ length: count }, (_, i) => sequencer(i + 1, count).shard(i % 2 ? [...files].reverse() : files)),
    );
    const placed = shards.flat().map((spec) => spec.moduleId).sort();
    expect(files.length).toBeGreaterThan(500);
    expect(placed).toEqual(files.map((spec) => spec.moduleId).sort());
  });

  it('spreads a file that runs in parts, each part once', async () => {
    const parts = [1, 2, 3, 4].map((part) => ({
      moduleId: join(root, 'src', 'pages', 'QuoteBuilder.test.tsx'),
      project: { name: `part-${part}` },
    }) as TestSpecification);
    const shards = await Promise.all(
      Array.from({ length: 4 }, (_, i) => sequencer(i + 1, 4).shard(i % 2 ? [...parts].reverse() : parts)),
    );
    expect(shards.map((shard) => shard.length)).toEqual([1, 1, 1, 1]);
    expect(new Set(shards.flat()).size).toBe(4);
  });

  it('orders a shard the same way however the files were found, and keeps them all', async () => {
    const sorted = await sequencer(1, 4).sort(files);
    expect(new Set(sorted)).toEqual(new Set(files));
    expect(sorted).toHaveLength(files.length);
    expect(await sequencer(1, 4).sort([...files].reverse())).toEqual(sorted);
  });
});
