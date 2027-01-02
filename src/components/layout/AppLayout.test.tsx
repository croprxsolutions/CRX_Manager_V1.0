import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, RouterProvider, createBrowserRouter, useLocation } from 'react-router-dom';

vi.mock('./Sidebar', () => ({
  default: ({ mobileOpen }: { mobileOpen: boolean }) => (
    <div data-testid="sidebar" data-mobile-open={mobileOpen}>Sidebar</div>
  ),
}));

vi.mock('./TopBar', () => ({
  default: ({ title }: { title: string }) => (
    <div data-testid="topbar">{title}</div>
  ),
}));

vi.mock('../ui/OfflineBanner', () => ({
  default: () => <div data-testid="offline-banner">OfflineBanner</div>,
}));

vi.mock('../ui/CommandPalette', () => ({
  default: ({ open }: { open: boolean }) => <div data-testid="palette" data-open={open} />,
}));

vi.mock('../../hooks/usePageMeta', () => ({
  usePageMeta: () => ({ title: 'Test Page', accent: 'Accent' }),
}));

import AppLayout from './AppLayout';

function renderLayout() {
  return render(
    <MemoryRouter>
      <AppLayout />
    </MemoryRouter>
  );
}

describe('AppLayout', () => {
  it('renders Sidebar', () => {
    renderLayout();
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();
  });

  it('renders TopBar with page title', () => {
    renderLayout();
    expect(screen.getByTestId('topbar')).toHaveTextContent('Test Page');
  });

  it('renders OfflineBanner', () => {
    renderLayout();
    expect(screen.getByTestId('offline-banner')).toBeInTheDocument();
  });

  it('has skip-to-content link for accessibility', () => {
    renderLayout();
    const skipLink = screen.getByText('Skip to main content');
    expect(skipLink).toBeInTheDocument();
    expect(skipLink).toHaveAttribute('href', '#main-content');
  });

  it('renders main content area with correct id', () => {
    renderLayout();
    const main = document.getElementById('main-content');
    expect(main).toBeTruthy();
    expect(main?.tagName).toBe('MAIN');
  });

  it('sidebar starts with mobileOpen=false', () => {
    renderLayout();
    expect(screen.getByTestId('sidebar')).toHaveAttribute('data-mobile-open', 'false');
  });

  it('"/" opens global search when the person is not typing in a field', () => {
    renderLayout();
    expect(screen.getByTestId('palette')).toHaveAttribute('data-open', 'false');
    const event = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    act(() => { document.body.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByTestId('palette')).toHaveAttribute('data-open', 'true');
  });

  it('"/" types normally in an input, textarea, select or editable text, and while a dialog is open', () => {
    renderLayout();
    const main = document.getElementById('main-content')!;
    main.innerHTML = '<input id="i"/><textarea id="t"></textarea><select id="s"></select><div contenteditable="true"><span id="c">x</span></div>';
    for (const id of ['i', 't', 's', 'c']) {
      fireEvent.keyDown(document.getElementById(id)!, { key: '/' });
      expect(screen.getByTestId('palette')).toHaveAttribute('data-open', 'false');
    }
    main.innerHTML = '<div role="dialog" aria-modal="true"></div>';
    fireEvent.keyDown(document.body, { key: '/' });
    expect(screen.getByTestId('palette')).toHaveAttribute('data-open', 'false');
  });

  it('Ctrl+K still toggles global search', () => {
    renderLayout();
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    expect(screen.getByTestId('palette')).toHaveAttribute('data-open', 'true');
  });
});

// Pages that start afresh on a new address entry (New PO, New Quote, the new field invoice) read this key (#4419).
function PageEntry() {
  const { key, state } = useLocation();
  return <><p data-testid="entry">{key}|{JSON.stringify(state)}</p><input aria-label="First field" /></>;
}

describe('the "Skip to main content" link', () => {
  let router: ReturnType<typeof createBrowserRouter>;
  const link = () => screen.getByRole('link', { name: 'Skip to main content' });
  const main = () => screen.getByRole('main');
  // A real link press reaches the router a moment later, so give it time to arrive.
  const press = (init: MouseEventInit = {}) => act(async () => {
    link().focus();
    link().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  });

  beforeEach(async () => {
    window.history.replaceState(null, '', '/list');
    router = createBrowserRouter([{ element: <AppLayout />, children: [{ path: '*', element: <PageEntry /> }] }]);
    render(<RouterProvider router={router} />);
    await act(async () => { await router.navigate('/form?from=list', { state: { duplicateFrom: 'invented' } }); });
  });
  afterEach(() => { router.dispose(); window.history.replaceState(null, '', '/'); });

  it('moves focus to the content and leaves the address entry alone, on every press', async () => {
    const entry = screen.getByTestId('entry').textContent;
    const entries = window.history.length;
    for (let time = 1; time <= 2; time++) {
      await press();
      expect(main()).toHaveFocus();
      expect(window.location.href).toMatch(/\/form\?from=list$/);
      expect(window.history.length).toBe(entries);
      expect(screen.getByTestId('entry')).toHaveTextContent(entry!);
    }
  });

  it('leaves the content area unfocusable again once focus moves on', async () => {
    expect(main()).not.toHaveAttribute('tabindex');
    await press();
    expect(main()).toHaveAttribute('tabindex', '-1');
    act(() => screen.getByLabelText('First field').focus());
    expect(main()).not.toHaveAttribute('tabindex');
  });

  it.each(['ctrlKey', 'shiftKey', 'metaKey', 'altKey'])('leaves a press with %s to the browser', async (modifier) => {
    let handled = true;
    // Read the result, then stop jsdom from following the link itself.
    const read = (event: Event) => { handled = event.defaultPrevented; event.preventDefault(); };
    window.addEventListener('click', read, { once: true });
    await press({ [modifier]: true });
    expect(handled).toBe(false);
    expect(link()).toHaveFocus();
  });
});
