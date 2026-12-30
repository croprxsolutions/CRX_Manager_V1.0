/**
 * The page scroll lock for our own overlays (dialogs, the customer drawer, the command palette, the phone menu).
 *
 * Counted, so overlays that are open together can close in any order and the page stays locked until the last
 * one is gone. Held as a class on <html> (rule in src/index.css), not as an inline style: react-aria's dropdowns
 * lock by writing <html>'s inline overflow and put the old value back when they close, so sharing that property
 * let a dropdown release an overlay's lock and an overlay release a dropdown's (Sol r1). The lock is on <html>,
 * never <body>: with both hidden, <body> became its own scroll box and the sticky bars jumped (T1.0 F2).
 */
const LOCK_CLASS = 'crx-scroll-locked';
let openLocks = 0;

/** Locks page scroll; call the returned function once the overlay is gone (a second call does nothing). */
export function lockPageScroll(): () => void {
  openLocks += 1;
  document.documentElement.classList.add(LOCK_CLASS);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openLocks -= 1;
    if (openLocks === 0) document.documentElement.classList.remove(LOCK_CLASS);
  };
}
