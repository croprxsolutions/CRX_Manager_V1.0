// @vitest-environment node
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TestSpecification } from 'vitest/node';
import BalancedSequencer from '../../vitest.sequencer';

const root = resolve(process.cwd());
const files = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.test\.tsx?$/.test(file))
  .map((file) => ({ moduleId: join(root, 'src', file) }) as TestSpecification);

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

  it('keeps every file when it orders a shard, slowest first', async () => {
    const sorted = await sequencer(1, 4).sort(files);
    expect(sorted).toHaveLength(files.length);
    expect(new Set(sorted).size).toBe(files.length);
    expect(sorted[0].moduleId).toBe(join(root, 'src', 'pages', 'QuoteBuilder.test.tsx'));
  });
});
