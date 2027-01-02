import '@testing-library/jest-dom/vitest';
import * as React from 'react';

// React's development build captures a stack trace for every element it creates
// (up to 10,000 a second), only to print "owner stacks" beside its warnings.
// Coverage makes each capture far slower: it was over half of the time spent in
// large page tests. React stops capturing once this counter reaches its own
// limit, so hold it there. Warnings, errors and component stacks still print.
// If a React upgrade renames the counter, tests only lose the speedup.
const reactInternals = (React as unknown as Record<string, Record<string, unknown> | undefined>)
  .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
if (reactInternals && typeof reactInternals.recentlyCreatedOwnerStacks === 'number') {
  Object.defineProperty(reactInternals, 'recentlyCreatedOwnerStacks', { get: () => 10_000, set: () => {} });
}

// jsdom does not implement URL.createObjectURL / revokeObjectURL.
// Stub them so vi.spyOn() in tests can wrap them.
if (typeof URL.createObjectURL === 'undefined') {
  Object.defineProperty(URL, 'createObjectURL', {
    value: () => 'blob:mock',
    writable: true,
    configurable: true,
  });
}
if (typeof URL.revokeObjectURL === 'undefined') {
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: () => {},
    writable: true,
    configurable: true,
  });
}

import { configure } from '@testing-library/react';

// waitFor and findBy* give up after 1s by default, which a loaded CI runner exceeds. A longer
// limit is only a longer patience: the condition still has to come true.
configure({ asyncUtilTimeout: 5_000 });
