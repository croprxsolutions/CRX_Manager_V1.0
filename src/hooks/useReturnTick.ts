import { useEffect, useState } from 'react';

/**
 * A number that goes up each time the person comes back to this tab (the page becomes visible or the window regains
 * focus). Put it in an effect's dependency list to run that effect again on return (T1.6: the duplicate-order check
 * after a booking was ordered in another tab).
 */
export function useReturnTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const back = () => { if (document.visibilityState !== 'hidden') setTick((n) => n + 1); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
    };
  }, []);
  return tick;
}
