import { defineConfig, devices } from '@playwright/test';

// Every API request is served by the browser fixture; this process cannot reach CRX.
process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:54342';
process.env.VITE_SUPABASE_ANON_KEY = 'isolated-booking-confidence-proof';

export default defineConfig({
  testDir: './tests/booking-confidence-ui', workers: 1, retries: 0, reporter: 'line', timeout: 90_000,
  expect: { timeout: 15_000 }, outputDir: 'output/playwright/booking-confidence-results',
  use: { baseURL: 'http://127.0.0.1:41757', ...devices['Desktop Chrome'], channel: 'chrome', screenshot: 'only-on-failure' },
  webServer: { command: 'npm run dev -- --host 127.0.0.1 --port 41757', url: 'http://127.0.0.1:41757', reuseExistingServer: false, timeout: 120_000 },
});
