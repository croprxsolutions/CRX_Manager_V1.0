// Splits test files across CI's Vitest shards by how long each one takes, so the
// shards finish at about the same time. The weights only steer speed: every file
// handed in lands in exactly one shard, whatever the weights file says.
import { readFileSync } from 'node:fs';

export type ShardWeights = { default: number; files: Record<string, number> };

const isWeight = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Reads a weights file. A missing or malformed file or entry falls back to equal weights. */
export function loadShardWeights(file: string | URL): ShardWeights {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const { default: fallback, files } = (raw ?? {}) as { default?: unknown; files?: unknown };
    return {
      default: isWeight(fallback) ? fallback : 1,
      files: Object.fromEntries(
        Object.entries(files ?? {}).filter((entry): entry is [string, number] => isWeight(entry[1])),
      ),
    };
  } catch (error) {
    console.warn(`Shard weights unreadable, splitting by file count: ${String(error)}`);
    return { default: 1, files: {} };
  }
}

/**
 * Returns the items for shard `index` (1-based) of `count`: heaviest first, each to
 * the least-loaded shard. Every shard job computes the same split from the same list.
 */
export function pickShard<T>(
  items: readonly T[],
  pathOf: (item: T) => string,
  index: number,
  count: number,
  weights: ShardWeights,
): T[] {
  const weighed = items.map((item) => {
    const path = pathOf(item).replaceAll('\\', '/');
    const listed = Object.hasOwn(weights.files, path) ? weights.files[path] : undefined;
    return { item, path, weight: listed ?? weights.default };
  });
  // Code-unit order, not locale order, so every runner sorts the same way.
  weighed.sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const loads = new Array<number>(count).fill(0);
  const picked: T[] = [];
  for (const { item, weight } of weighed) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] += weight;
    if (lightest === index - 1) picked.push(item);
  }
  return picked;
}
