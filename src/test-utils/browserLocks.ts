import { vi } from 'vitest';

/** A small navigator.locks for jsdom, which has none: `ifAvailable` requests only. */
export function stubBrowserLocks() {
  const held = new Set<string>();
  const locks = {
    async request<T>(name: string, _options: { ifAvailable: true }, work: (lock: { name: string } | null) => Promise<T>): Promise<T> {
      if (held.has(name)) return work(null);
      held.add(name);
      try { return await work({ name }); } finally { held.delete(name); }
    },
  };
  vi.stubGlobal('navigator', new Proxy(window.navigator, { get: (target, key) => (key === 'locks' ? locks : Reflect.get(target, key, target)) }));
  return locks;
}
