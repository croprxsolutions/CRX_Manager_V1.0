import { mediaQueryHook } from './mediaQuery';

export { useIsBelowLg } from './mediaQuery';

/** True below 768 px, for layouts that render one variant at a time instead of hiding the other with CSS. */
export const useIsPhone = mediaQueryHook('(max-width: 767px)');

/** True below 1280 px (Tailwind's xl), the same way: the quote line table becomes cards there. */
export const useIsBelowXl = mediaQueryHook('(max-width: 1279px)');
