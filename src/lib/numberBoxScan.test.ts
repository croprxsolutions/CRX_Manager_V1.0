import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

// A number box whose value is `x || ''` shows 0 as blank, so typing "0.0" clears it and the next key starts
// over: 0.09 became $9 (Mason's QA, 2026-12-16). One that shows toFixed(2) rewrites the first key: 12.50 saved as $1.00
// on the field application invoice. Such boxes use NumberBox, which keeps what is typed.
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = path.join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f) ? [p] : [];
});

describe('number boxes', () => {
  it('no typed number input rewrites what is typed (a read-only one never takes keys)', () => {
    const offenders = files('src').flatMap((file) =>
      (readFileSync(file, 'utf8').match(/<(?:input|Input)\b[\s\S]*?\/>/g) ?? [])
        .filter((tag) => /type="number"/.test(tag) && !/\breadOnly\b/.test(tag) && (/value=\{[^}]*\|\|\s*''\}/.test(tag) || (/value=\{[^}]*toFixed\(/.test(tag) && !/[dD]rafts?\b/.test(tag))))
        .map((tag) => `${file}: ${tag.replace(/\s+/g, ' ').slice(0, 120)}`));
    expect(offenders).toEqual([]);
  });
});
