import { renderHook } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import { useUnconfirmedRecipeSaves } from './useUnconfirmedRecipeSaves';

beforeEach(() => { sessionStorage.clear(); });

it('a late answer to an older save does not release the name a newer save holds', () => {
  const left = renderHook(() => useUnconfirmedRecipeSaves('user-a'));
  left.result.current.remember('Copy', { scope: 'a', key: 'key-a' });
  const reopened = renderHook(() => useUnconfirmedRecipeSaves('user-a'));
  reopened.result.current.forget('Copy', 'key-a');
  reopened.result.current.remember('Copy', { scope: 'b', key: 'key-b' });
  left.result.current.forget('Copy', 'key-a');
  expect(renderHook(() => useUnconfirmedRecipeSaves('user-a')).result.current.find('Copy')).toEqual({ scope: 'b', key: 'key-b' });
});

it('never hands one person\'s unanswered recipe save to another on the same open page', () => {
  const view = renderHook(({ user }) => useUnconfirmedRecipeSaves(user), { initialProps: { user: 'user-a' } });
  view.result.current.remember('Copy', { scope: 's', key: 'key-a' });
  view.rerender({ user: 'user-b' });
  expect(view.result.current.find('Copy')).toBeUndefined();
  view.rerender({ user: 'user-a' });
  expect(view.result.current.find('Copy')).toEqual({ scope: 's', key: 'key-a' });
});
