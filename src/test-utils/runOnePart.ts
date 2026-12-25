import { beforeEach, inject } from 'vitest';

declare module 'vitest' {
  export interface ProvidedContext { testPart: { part: number; parts: number } }
}

// Runs every Nth test of a file and skips the rest, so one very long file can run as several
// parallel parts (see `longFile` in vite.config.ts). Tests start in the same order in every
// part, so each test runs in exactly one of them. The place is remembered per test: a retry
// calls this hook again, and must not turn a failed test into a skipped one.
const { part, parts } = inject('testPart');
const placeOf = new Map<string, number>();
beforeEach((context) => {
  const { id } = context.task;
  const place = placeOf.get(id) ?? placeOf.size;
  placeOf.set(id, place);
  if (place % parts !== part) context.skip();
});
