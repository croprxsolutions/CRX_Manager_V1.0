// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { lockPageScroll } from './scrollLock';

const html = document.documentElement;
const locked = () => html.classList.contains('crx-scroll-locked');

describe('lockPageScroll', () => {
  const releases: (() => void)[] = [];
  const lock = () => { const release = lockPageScroll(); releases.push(release); return release; };
  // Releases whatever a failed test left locked, so the next test starts unlocked.
  afterEach(() => { releases.splice(0).forEach((release) => release()); html.style.overflow = ''; });

  it('keeps the page locked until every lock is released, in any order', () => {
    const first = lock();
    const second = lock();
    expect(locked()).toBe(true);
    first();
    expect(locked()).toBe(true);
    // Releasing the same lock twice (an effect cleanup run again) must not release someone else's.
    first();
    expect(locked()).toBe(true);
    second();
    expect(locked()).toBe(false);
  });

  // react-aria's dropdowns lock by writing <html>'s inline overflow and put the old value back on close.
  it("neither clears a react-aria dropdown's inline lock nor is cleared by it", () => {
    html.style.overflow = 'hidden';
    const unlock = lock();
    expect(html.style.overflow).toBe('hidden');
    html.style.overflow = '';
    expect(locked()).toBe(true);
    html.style.overflow = 'hidden';
    unlock();
    expect(locked()).toBe(false);
    expect(html.style.overflow).toBe('hidden');
  });

  // jsdom loads no stylesheet, so the rule that makes the class a lock is checked in the file itself.
  it('has its overflow rule in the global stylesheet', () => {
    expect(readFileSync('src/index.css', 'utf8')).toMatch(/html\.crx-scroll-locked\s*\{\s*overflow:\s*hidden;\s*\}/);
  });
});
