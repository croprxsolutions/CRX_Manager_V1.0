import { renderHook } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import { useUnconfirmedRecipeSaves } from './useUnconfirmedRecipeSaves';

beforeEach(() => { sessionStorage.clear(); });

it('never hands one person\'s unanswered recipe save to another on the same open page', () => {
  const view = renderHook(({ user }) => useUnconfirmedRecipeSaves(user), { initialProps: { user: 'user-a' } });
  view.result.current.remember('Copy', { scope: 's', key: 'key-a' });
  view.rerender({ user: 'user-b' });
  expect(view.result.current.find('Copy')).toBeUndefined();
  view.rerender({ user: 'user-a' });
  expect(view.result.current.find('Copy')).toEqual({ scope: 's', key: 'key-a' });
});
