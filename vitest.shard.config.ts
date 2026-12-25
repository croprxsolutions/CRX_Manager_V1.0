// Used only by CI's Vitest shard jobs (.github/workflows/ci.yml). It is the normal
// config plus a time-balanced shard split; `npm test` does not read this file.
import { relative } from 'node:path';
import { defineConfig, mergeConfig, type ViteUserConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { loadShardWeights, pickShard } from './scripts/ci/vitest-shard-split.ts';
import viteConfig from './vite.config.ts';

const weights = loadShardWeights(new URL('./scripts/ci/vitest-shard-weights.json', import.meta.url));

class TimeBalancedSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    return pickShard(files, (spec) => relative(root, spec.moduleId), shard.index, shard.count, weights);
  }
}

export default mergeConfig(viteConfig as ViteUserConfig, defineConfig({
  test: { sequence: { sequencer: TimeBalancedSequencer } },
}));
