import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import RecordSearchPicker from './RecordSearchPicker';
import Modal from './Modal';

vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
const toast = vi.fn();
vi.mock('./Toast', () => ({ useToast: () => ({ toast }) }));

type Row = { id: string; name: string };
type Reply = { data: unknown; error: unknown };

let replies: Array<Promise<Reply>>;
let searchCalls: string[];

function search(pattern: string): PromiseLike<Reply> {
  searchCalls.push(pattern);
  return replies.shift() ?? Promise.resolve({ data: [], error: null });
}

function deferred() {
  let resolve!: (r: Reply) => void;
  const promise = new Promise<Reply>((r) => { resolve = r; });
  return { promise, resolve };
}

function Harness({ extra = false }: { extra?: boolean }) {
  return (
    <div>
      <RecordSearchPicker<Row>
        value=""
        selectedLabel=""
        onSelect={() => undefined}
        search={search}
        getLabel={(r) => r.name}
        noun="widgets"
        sentryContext="test"
        ariaLabel="Widget"
      />
      {extra && <button type="button">After the picker</button>}
    </div>
  );
}

async function settle() {
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
}

function typeInto(text: string) {
  const input = screen.getByRole('combobox', { name: 'Widget' });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  return input;
}

beforeEach(() => {
  vi.useFakeTimers();
  toast.mockClear();
  replies = [];
  searchCalls = [];
});
afterEach(() => { vi.useRealTimers(); });

describe('RecordSearchPicker: returning to earlier text', () => {
  it('hides the earlier options until the fresh search for the same text answers', async () => {
    replies.push(Promise.resolve({ data: [{ id: '1', name: 'Old Alpha' }], error: null }));
    const second = deferred();
    replies.push(second.promise);
    render(<Harness />);
    typeInto('A');
    await settle();
    expect(screen.getByText('Old Alpha')).toBeInTheDocument();

    typeInto('B');
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    typeInto('A');
    // Inside the 200 ms debounce: the old A list must not come back.
    expect(screen.queryByText('Old Alpha')).not.toBeInTheDocument();
    expect(screen.getByText('Searching...')).toBeInTheDocument();

    await settle();
    expect(screen.queryByText('Old Alpha')).not.toBeInTheDocument();
    expect(screen.getByText('Searching...')).toBeInTheDocument();

    await act(async () => { second.resolve({ data: [{ id: '2', name: 'New Alpha' }], error: null }); });
    expect(screen.getByText('New Alpha')).toBeInTheDocument();
  });

  it('hides an earlier failure the same way', async () => {
    replies.push(Promise.resolve({ data: null, error: new Error('down') }));
    const second = deferred();
    replies.push(second.promise);
    render(<Harness />);
    typeInto('A');
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('Widget search failed.');

    typeInto('B');
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    typeInto('A');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await settle();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Searching...')).toBeInTheDocument();

    await act(async () => { second.resolve({ data: [{ id: '2', name: 'New Alpha' }], error: null }); });
    expect(screen.getByText('New Alpha')).toBeInTheDocument();
  });
});

describe('RecordSearchPicker: Retry from the keyboard', () => {
  async function failedPicker() {
    replies.push(Promise.resolve({ data: null, error: new Error('down') }));
    render(<Harness extra />);
    const input = typeInto('A');
    await settle();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    return input;
  }

  it('Tab from the box goes to Retry and keeps the list open', async () => {
    const input = await failedPicker();
    const tab = createEvent.keyDown(input, { key: 'Tab' });
    fireEvent(input, tab);
    expect(tab.defaultPrevented).toBe(true);
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry).toHaveFocus();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('Shift+Tab from Retry returns to the box with the list still open', async () => {
    const input = await failedPicker();
    fireEvent.keyDown(input, { key: 'Tab' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Retry' }), { key: 'Tab', shiftKey: true });
    expect(input).toHaveFocus();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('Tab from Retry moves on to the next control and closes the list', async () => {
    const input = await failedPicker();
    fireEvent.keyDown(input, { key: 'Tab' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Retry' }), { key: 'Tab' });
    expect(screen.getByRole('button', { name: 'After the picker' })).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Enter on Retry searches again and the box keeps focus', async () => {
    const input = await failedPicker();
    const second = deferred();
    replies.push(second.promise);
    fireEvent.keyDown(input, { key: 'Tab' });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(input).toHaveFocus();
    expect(screen.getByText('Searching...')).toBeInTheDocument();
    await settle();
    await act(async () => { second.resolve({ data: [{ id: '2', name: 'Fixed Alpha' }], error: null }); });
    expect(screen.getByText('Fixed Alpha')).toBeInTheDocument();
    expect(input).toHaveFocus();
  });

  it('Escape on Retry closes the list and returns to the box', async () => {
    const input = await failedPicker();
    fireEvent.keyDown(input, { key: 'Tab' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Retry' }), { key: 'Escape' });
    expect(input).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('leaves Tab alone when nothing failed', async () => {
    replies.push(Promise.resolve({ data: [{ id: '1', name: 'Alpha' }], error: null }));
    render(<Harness extra />);
    const input = typeInto('A');
    await settle();
    const tab = createEvent.keyDown(input, { key: 'Tab' });
    fireEvent(input, tab);
    expect(tab.defaultPrevented).toBe(false);
  });
});

describe('RecordSearchPicker: Retry inside a dialog', () => {
  async function failedInDialog() {
    replies.push(Promise.resolve({ data: null, error: new Error('down') }));
    render(
      <Modal open onClose={() => undefined} title="Pick" footer={<button type="button">Cancel</button>}>
        <RecordSearchPicker<Row>
          value="" selectedLabel="" onSelect={() => undefined} search={search}
          getLabel={(r) => r.name} noun="widgets" sentryContext="test" ariaLabel="Widget"
        />
      </Modal>,
    );
    const input = typeInto('A');
    await settle();
    fireEvent.keyDown(input, { key: 'Tab' });
    return { input, retry: screen.getByRole('button', { name: 'Retry' }) };
  }

  it('Tab from Retry lands on the next dialog control instead of being trapped past it', async () => {
    const { retry } = await failedInDialog();
    expect(retry).toHaveFocus();
    fireEvent.keyDown(retry, { key: 'Tab' });
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('Shift+Tab from Retry returns to the box even when it is the first dialog control', async () => {
    const { input, retry } = await failedInDialog();
    fireEvent.keyDown(retry, { key: 'Tab', shiftKey: true });
    expect(input).toHaveFocus();
  });
});

describe('RecordSearchPicker: Escape inside a dialog', () => {
  const onClose = vi.fn();
  const onWrapperKey = vi.fn();
  beforeEach(() => { onClose.mockClear(); onWrapperKey.mockClear(); });

  function inDialog(props: { value?: string; selectedLabel?: string; browseOnFocus?: boolean } = {}) {
    render(
      <Modal open onClose={onClose} title="Pick">
        <div onKeyDown={(e) => onWrapperKey(e.key)}>
          <RecordSearchPicker<Row>
            value="" selectedLabel="" onSelect={() => undefined} search={search}
            getLabel={(r) => r.name} noun="widgets" sentryContext="test" ariaLabel="Widget" {...props}
          />
        </div>
      </Modal>,
    );
    return screen.getByRole('combobox', { name: 'Widget' });
  }

  it('the first Escape closes the results, the second closes the dialog', async () => {
    replies.push(Promise.resolve({ data: [{ id: '1', name: 'Alpha' }], error: null }));
    inDialog();
    const input = typeInto('A');
    await settle();
    expect(screen.getByRole('option', { name: 'Alpha' })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    // A page's own handler around the box (Payments) still hears it.
    expect(onWrapperKey).toHaveBeenCalledWith('Escape');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes the "Type to search" hint first', () => {
    const input = inDialog({ value: '9', selectedLabel: 'Saved' });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByText('Type to search')).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByText('Type to search')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape on Retry closes only the list, then the dialog', async () => {
    replies.push(Promise.resolve({ data: null, error: new Error('down') }));
    inDialog();
    const input = typeInto('A');
    await settle();
    fireEvent.keyDown(input, { key: 'Tab' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Retry' }), { key: 'Escape' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(input).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes the dialog at once when no list is showing', () => {
    const input = inDialog({ value: '9', selectedLabel: 'Saved' });
    fireEvent.focus(input);
    expect(screen.queryByText('Type to search')).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
