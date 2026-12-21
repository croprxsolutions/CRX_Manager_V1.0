import { beforeEach, afterEach } from 'vitest';

// jsdom has no Web Locks. The local browser walkthrough exercises real tab contention.
beforeEach(() => {
  let held = false;
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: async (_key: string, _options: unknown, run: (lock: object | null) => Promise<void>) => {
      if (held) return run(null);
      held = true;
      try { await run({}); } finally { held = false; }
    },
  } });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'locks');
  localStorage.clear();
});

