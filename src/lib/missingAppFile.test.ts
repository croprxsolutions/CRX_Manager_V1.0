import { expect, it } from 'vitest';
import { isMissingAppFile } from './missingAppFile';

it.each([
  ['Chrome and Edge', 'Failed to fetch dynamically imported module: https://example.test/assets/Map-old.js'],
  ['Firefox', 'error loading dynamically imported module: https://example.test/assets/Map-old.js'],
  ['Safari', 'Importing a module script failed.'],
  ['Safari, given the page instead of the file', "'text/html' is not a valid JavaScript MIME type."],
  ['a stylesheet', 'Unable to preload CSS for /assets/Map-old.css'],
])('recognises a missing app file in %s', (_browser, message) => {
  expect(isMissingAppFile(new TypeError(message))).toBe(true);
});

it.each([
  new TypeError("Cannot read properties of undefined (reading 'map')"),
  new TypeError('Failed to fetch'),
  'Failed to fetch dynamically imported module: x',
  null,
])('leaves other errors alone: %s', (error) => {
  expect(isMissingAppFile(error)).toBe(false);
});
