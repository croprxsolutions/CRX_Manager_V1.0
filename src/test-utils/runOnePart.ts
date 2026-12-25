import { beforeEach, inject } from 'vitest';

declare module 'vitest' {
  export interface ProvidedContext { testPart: { part: number; parts: number } }
}

// Runs every Nth test of a file and skips the rest, so one very long file can run as several
// parallel parts (see `longFile` in vite.config.ts). Tests start in the same order in every
// part, so each test runs in exactly one of them.
const { part, parts } = inject('testPart');
let started = 0;
beforeEach((context) => {
  if (started++ % parts !== part) context.skip();
});
