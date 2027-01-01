import { fileURLToPath } from 'node:url';
import { build, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { sentryVitePlugin } from '@sentry/vite-plugin';
import { workboxOptions } from './src/pwa/workbox.ts';

// These replace `window.location`, delete `window` or hook Node's module loader, which a shared
// process cannot do, so each still gets a process of its own.
const ownProcessTests = [
  'src/components/ClearExpiredIntentButton.test.tsx',
  'src/components/UpdatePrompt.test.tsx',
  'src/components/watchdog/WatchdogFlagBanner.unmount.test.tsx',
  'proofs/maps-step0/staging-probe.test.mjs',
];
// One file cannot be shared between workers, and this one alone outlasted a whole CI shard. It runs
// as parallel parts; each test runs in exactly one part and shows as skipped in the others.
// All parts have the same path, so Vitest's own sharding would order them by chance; vitest.sequencer.ts
// also sorts by project name, so every CI shard agrees on which part runs where.
const longFile = 'src/pages/QuoteBuilder.test.tsx';
const longFileParts = 4;
const liveSchemaTests = process.env.CRX_LIVE_SCHEMA_TESTS === 'true';
const liveSchemaUrl = process.env.VITE_SUPABASE_URL?.trim();
const liveSchemaServiceRoleKey =
  process.env.CRX_LIVE_SCHEMA_SERVICE_ROLE_KEY?.trim();
const liveSchemaProductionUrl = 'https://rhyzpcqhnizqbxphqdkr.supabase.co';
function hasStagingMapsProof(environment: NodeJS.ProcessEnv): boolean {
  return environment.VERCEL_TARGET_ENV === 'staging' && environment.VERCEL_GIT_COMMIT_REF === 'staging';
}

function stagingGoogleBrowserKeys(environment: NodeJS.ProcessEnv): Plugin {
  const staging = hasStagingMapsProof(environment);
  return {
    name: 'staging-google-browser-keys',
    apply: 'build',
    // Reuse only the two website-restricted keys on the protected staging build.
    config: () => ({
      define: {
        'import.meta.env.VITE_GOOGLE_MAP_TILES_KEY': JSON.stringify(staging ? environment.CRX_STEP0_GOOGLE_MAP_TILES_KEY ?? '' : ''),
        'import.meta.env.VITE_GOOGLE_PLACES_KEY': JSON.stringify(staging ? environment.CRX_STEP0_GOOGLE_PLACES_KEY ?? '' : ''),
      },
    }),
  };
}

function stagingMapsProofPlugin(environment: NodeJS.ProcessEnv): Plugin | undefined {
  if (!hasStagingMapsProof(environment)) return;
  return {
    name: 'staging-maps-drawing-proof',
    apply: 'build',
    closeBundle: {
      order: 'post',
      sequential: true,
      handler: async (error) => {
        if (error) return;
        await build({
          configFile: fileURLToPath(new URL('./proofs/maps-step0/vite.config.ts', import.meta.url)),
          base: '/api/maps-step0-draw/',
          build: {
            outDir: fileURLToPath(new URL('./dist/api/maps-step0-draw', import.meta.url)),
            emptyOutDir: false,
          },
        });
      },
    },
  };
}

export function mapsProofWorkboxOptions(environment: NodeJS.ProcessEnv): typeof workboxOptions {
  if (!hasStagingMapsProof(environment)) return workboxOptions;
  return {
    ...workboxOptions,
    globIgnores: [...(workboxOptions.globIgnores ?? []), 'api/maps-step0-draw/**'],
    runtimeCaching: workboxOptions.runtimeCaching?.map((rule) => rule.options?.cacheName === 'crx-pages'
      ? {
          ...rule,
          urlPattern: ({ request, url }) => request.mode === 'navigate'
            && !/^\/api\/maps-step0(?:-draw(?:\/|$)|\/?$)/.test(url.pathname),
        }
      : rule),
  };
}

// Unit tests are deliberately isolated from Supabase. A trusted live-schema
// run must opt in explicitly and provide both credentials; otherwise a typo or
// a missing secret could turn the live gate into a silently skipped mock run.
if (liveSchemaTests && (!liveSchemaUrl || !liveSchemaServiceRoleKey)) {
  throw new Error(
    'CRX_LIVE_SCHEMA_TESTS=true requires VITE_SUPABASE_URL and CRX_LIVE_SCHEMA_SERVICE_ROLE_KEY.',
  );
}
if (liveSchemaTests && liveSchemaUrl !== liveSchemaProductionUrl) {
  throw new Error(
    `CRX_LIVE_SCHEMA_TESTS=true must target ${liveSchemaProductionUrl}; refusing mock, staging, or unknown URLs.`,
  );
}

// Only the sharded CI jobs set VITEST_SHARD, so app builds never load Vitest.
const sequence = process.env.VITEST_SHARD && process.env.VITEST_SHARD !== 'false'
  ? { sequencer: (await import('./vitest.sequencer.ts')).default }
  : undefined;

// https://vitejs.dev/config/
export const createAppViteConfig = (environment = process.env) => defineConfig({
  plugins: [
    stagingGoogleBrowserKeys(environment),
    react(),
    tailwindcss(),
    // Upload sourcemaps to Sentry during production builds, then delete them
    // so they never reach end users.  Only activates when SENTRY_AUTH_TOKEN is set
    // (i.e., in Vercel CI — not local dev).
    sentryVitePlugin({
      org: process.env.SENTRY_ORG ?? 'crop-rx-solutions',
      project: process.env.SENTRY_PROJECT ?? 'crx-manager',
      authToken: process.env.SENTRY_AUTH_TOKEN,
      sourcemaps: {
        filesToDeleteAfterUpload: ['./dist/**/*.map'],
      },
      // Silently skip if no auth token (local dev)
      disable: !process.env.SENTRY_AUTH_TOKEN,
    }),
    VitePWA({
      // 'prompt' mode: when a new service worker is ready, fire a needRefresh
      // event and let the user decide when to update.  This prevents the
      // auto-reload that was wiping form data when switching away on mobile.
      registerType: 'prompt',
      includeAssets: ['pwa-icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Crop RX Solutions',
        short_name: 'CRX Manager',
        description: 'Crop RX Solutions - Agricultural Distribution Management',
        id: '/',
        lang: 'en-US',
        theme_color: '#1A7A50',
        background_color: '#F9F7F2',
        display: 'standalone',
        orientation: 'any',
        categories: ['business', 'productivity'],
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: 'pwa-icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'pwa-icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: mapsProofWorkboxOptions(environment),
    }),
    stagingMapsProofPlugin(environment),
  ],
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  build: {
    sourcemap: 'hidden',
    // Vite 8 raised its default browser floor (Safari 16.0 -> 16.4); keep the
    // Vite 7 floor so field staff on older iPhones and iPads still load the app.
    target: ['chrome107', 'edge107', 'firefox104', 'safari16'],
    rolldownOptions: {
      output: {
        // Vite 8 (Rolldown) dropped the object form of manualChunks; these
        // groups produce the same four vendor chunks.
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/ },
            { name: 'vendor-supabase', test: /[\\/]node_modules[\\/]@supabase[\\/]/ },
            { name: 'vendor-ui', test: /[\\/]node_modules[\\/]lucide-react[\\/]/ },
            { name: 'vendor-maplibre', test: /[\\/]node_modules[\\/]maplibre-gl[\\/]/ },
          ],
        },
      },
    },
  },
  test: {
    ...(sequence && { sequence }),
    globals: true,
    environment: 'jsdom',
    // A busy CI runner can take several seconds over a full-page render. The 5s default made
    // healthy tests fail there; a real hang still fails, just later.
    testTimeout: 20_000,
    // Mason routinely runs several CRX worktrees at once. Letting every local
    // pre-commit use the host-wide worker default starves fixed-timeout file and
    // decompression tests; the same suite is stable with bounded concurrency.
    // GitHub CI owns its own isolated runner, so retain Vitest's CI default there.
    maxWorkers: process.env.CI ? undefined : 2,
    // Starting jsdom from cold for every file cost more than most files' own tests. vmForks loads it
    // once per process and still gives each file its own window and modules.
    pool: 'vmForks',
    // That mode leaks a little memory per file, and a full process runs slower. 1GB measured fastest.
    vmMemoryLimit: '1GB',
    projects: [
      { extends: true, test: { name: 'app', include: ['src/**/*.test.{ts,tsx}'], exclude: [...ownProcessTests, longFile] } },
      { extends: true, test: { name: 'own-process', pool: 'forks', include: ownProcessTests } },
      ...Array.from({ length: longFileParts }, (_, part) => ({
        extends: true as const,
        test: {
          // Vitest starts projects in name order: the 0 puts the longest work first.
          name: `0-quote-builder-${part + 1}`,
          include: [longFile],
          setupFiles: ['src/test-utils/runOnePart.ts'],
          provide: { testPart: { part, parts: longFileParts } },
        },
      })),
    ],
    setupFiles: ['src/setupNodeGlobals.ts', 'src/setupTests.ts'],
    env: liveSchemaTests
      ? {
          NODE_ENV: 'test',
          VITE_SUPABASE_URL: liveSchemaUrl!,
          // The live schema suite reads this key from process.env directly.
          // Never expose the service-role key through a VITE_* variable.
          VITE_SUPABASE_ANON_KEY: 'live-schema-key-is-server-only',
        }
      : {
          NODE_ENV: 'test',
          VITE_SUPABASE_URL: 'https://test.supabase.co',
          VITE_SUPABASE_ANON_KEY: 'test-anon-key',
        },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'html'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/setupTests.ts',
        'src/types/**',
        'src/vite-env.d.ts',
      ],
      // Ratchet floor — calibrated just below the real baseline measured
      // 2026-06-13 (lines 23.8 / statements 22.6 / branches 15.3 / functions
      // 13.0). The gate catches regressions but never fails on current code.
      // Raise these as coverage improves; NEVER lower them.
      thresholds: {
        // Ratchet floor — kept ~2 points under the measured baseline so normal
        // fluctuation cannot fail CI, while a real regression still does.
        // Raise as coverage improves; NEVER lower.
        //
        // 2026-08-04 measured: 47.13 lines / 37.91 branches / 34.11 functions /
        // 44.74 statements (320 files, 4259 tests). The previous floor was set
        // against the 2026-07-13 baseline (37.77 / 28.77 / 25.49 / 35.93) and had
        // drifted ~11 points below actual, so coverage could have fallen by a
        // quarter with CI still green.
        lines: 45,
        branches: 36,
        functions: 32,
        statements: 43,
      },
    },
  },
});

export default createAppViteConfig();
