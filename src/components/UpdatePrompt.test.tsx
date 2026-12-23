import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const { updateServiceWorker, registerOptions, waiting } = vi.hoisted(() => ({
  waiting: { current: true },
  updateServiceWorker: vi.fn(),
  registerOptions: { current: undefined as undefined | { onRegistered?: (r: ServiceWorkerRegistration | undefined) => void } },
}));

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (options: typeof registerOptions.current) => {
    registerOptions.current = options;
    return {
      needRefresh: [waiting.current],
      updateServiceWorker,
    };
  },
}));

import UpdatePrompt from './UpdatePrompt';

describe('UpdatePrompt', () => {
  beforeEach(() => {
    sessionStorage.clear();
    updateServiceWorker.mockClear();
    waiting.current = true;
  });

  it('shows a prominent update action above the mobile bottom navigation', async () => {
    window.innerWidth = 375;
    render(<UpdatePrompt />);
    registerOptions.current?.onRegistered?.({ waiting: {}, update: vi.fn() } as unknown as ServiceWorkerRegistration);

    expect(await screen.findByText('A new version of CRX is ready')).toBeInTheDocument();
    const updateButton = await screen.findByRole('button', { name: 'Reload' });
    const prompt = screen.getByTestId('update-prompt');

    expect(updateButton).toHaveClass('min-h-11', 'bg-crx-green');
    expect(prompt).toHaveClass(
      'bottom-[calc(3.5rem+max(1rem,var(--page-bar-h,0px))+env(safe-area-inset-bottom)+0.75rem)]',
      'md:bottom-4'
    );

    fireEvent.click(updateButton);
    expect(updateServiceWorker).toHaveBeenCalledWith(true);
  });

  it('Later hides it for now, stores nothing, and a reload shows it again', async () => {
    const first = render(<UpdatePrompt />);
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('update-prompt')).not.toBeInTheDocument();
    expect(sessionStorage.length).toBe(0);
    expect(updateServiceWorker).not.toHaveBeenCalled();

    first.unmount();
    render(<UpdatePrompt />);
    expect(await screen.findByTestId('update-prompt')).toBeInTheDocument();
  });

  // Sentry CRX-MANAGER-1G: a rejected hourly update check surfaced as an unhandled rejection.
  it('handles a failed hourly update check instead of leaving an unhandled rejection', async () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockReturnValue(0 as unknown as ReturnType<typeof setInterval>);
    try {
      render(<UpdatePrompt />);
      const update = vi.fn().mockRejectedValue(new DOMException('invalid state', 'InvalidStateError'));
      registerOptions.current?.onRegistered?.({ update } as unknown as ServiceWorkerRegistration);

      const hourlyCheck = setIntervalSpy.mock.calls.find(([, ms]) => ms === 60 * 60 * 1000)?.[0] as () => unknown;
      await expect(Promise.resolve(hourlyCheck())).resolves.toBeUndefined();
      expect(update).toHaveBeenCalledTimes(1);
    } finally {
      setIntervalSpy.mockRestore();
    }
  });

  describe('when a part of the app fails to load', () => {
    const failToLoad = (message: string) => act(() => {
      window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: new TypeError(message) }));
    });
    const reload = vi.fn();

    beforeEach(() => {
      waiting.current = false;
      reload.mockClear();
      vi.stubGlobal('location', { ...window.location, reload });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('shows the notice and reloads only on the click, with no waiting worker needed', () => {
      render(<UpdatePrompt />);
      expect(screen.queryByTestId('update-prompt')).not.toBeInTheDocument();

      failToLoad('Failed to fetch dynamically imported module: https://example.test/assets/JobFieldMap-old.js');
      expect(screen.getByText('A new version of CRX is ready')).toBeInTheDocument();
      expect(reload).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
      expect(reload).toHaveBeenCalledTimes(1);
      expect(updateServiceWorker).not.toHaveBeenCalled();
    });

    it('reloads the page when another tab already used the waiting worker', () => {
      waiting.current = true;
      render(<UpdatePrompt />);
      registerOptions.current?.onRegistered?.({ waiting: null, update: vi.fn() } as unknown as ServiceWorkerRegistration);

      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
      expect(reload).toHaveBeenCalledTimes(1);
      expect(updateServiceWorker).not.toHaveBeenCalled();
    });

    it('stays quiet for a crash inside a loaded part, and while offline', () => {
      render(<UpdatePrompt />);
      failToLoad("Cannot read properties of undefined (reading 'map')");
      expect(screen.queryByTestId('update-prompt')).not.toBeInTheDocument();

      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      failToLoad('Failed to fetch dynamically imported module: https://example.test/assets/JobFieldMap-old.js');
      expect(screen.queryByTestId('update-prompt')).not.toBeInTheDocument();
    });
  });
});
