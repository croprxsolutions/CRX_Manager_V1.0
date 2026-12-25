// Page helpers load only where there is a page: plain logic tests run without a simulated browser.
if (typeof document !== 'undefined') {
  await import('@testing-library/jest-dom/vitest');
  const { configure } = await import('@testing-library/react');
  // waitFor and findBy* give up after 1s by default, which a loaded CI runner exceeds. Waiting
  // longer never turns a failure into a pass: the condition still has to come true.
  configure({ asyncUtilTimeout: 5_000 });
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
