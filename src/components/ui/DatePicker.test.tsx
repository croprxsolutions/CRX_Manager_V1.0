import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { useState } from 'react';
import DatePicker from './DatePicker';

function Harness({
  initial,
  onChange,
  minValue,
  maxValue,
  presets,
  onIncompleteChange,
}: {
  initial: string | null;
  onChange: (v: string | null) => void;
  minValue?: string;
  maxValue?: string;
  presets?: { label: string; value: string }[];
  onIncompleteChange?: (incomplete: boolean) => void;
}) {
  const [v, setV] = useState<string | null>(initial);
  return (
    <DatePicker
      label="Expires"
      value={v}
      minValue={minValue}
      maxValue={maxValue}
      presets={presets}
      onIncompleteChange={onIncompleteChange}
      onChange={(n) => {
        setV(n);
        onChange(n);
      }}
    />
  );
}

const segs = () =>
  ['month', 'day', 'year'].map((t) => screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === t)!.textContent);

describe('DatePicker', () => {
  it('an inline callback that stores the flag in form state does not loop, and one that returns a value does not break', () => {
    const events: boolean[] = [];
    function FormHarness() {
      const [form, setForm] = useState({ date: '2027-09-30' as string | null, incomplete: false });
      return (
        <DatePicker
          label="Expires"
          value={form.date}
          onChange={(n) => setForm((p) => ({ ...p, date: n }))}
          onIncompleteChange={(incomplete) => {
            events.push(incomplete);
            setForm((p) => ({ ...p, incomplete }));
          }}
        />
      );
    }
    const { unmount } = render(<FormHarness />);
    const day = () => screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === 'day')!;
    fireEvent.keyDown(day(), { key: 'Backspace' });
    fireEvent.keyDown(day(), { key: 'Backspace' });
    expect(events.at(-1)).toBe(true);
    expect(events.length).toBeLessThan(6);
    const returning: number[] = [];
    const r2 = render(<DatePicker label="Other" value="2027-09-30" onChange={() => {}} onIncompleteChange={(v) => returning.push(v ? 1 : 0)} />);
    expect(() => { r2.unmount(); unmount(); }).not.toThrow();
  });

  it('picking the date it already holds from the calendar fills a blanked part again', () => {
    const onIncomplete = vi.fn();
    render(<Harness initial="2027-09-30" onChange={vi.fn()} onIncompleteChange={onIncomplete} />);
    const day = () => screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === 'day')!;
    fireEvent.keyDown(day(), { key: 'Backspace' });
    fireEvent.keyDown(day(), { key: 'Backspace' });
    // the first Backspace commits Sep 3, the second blanks the day while the field still holds Sep 3
    expect(segs()).toEqual(['9', 'dd', '2027']);
    fireEvent.click(screen.getByRole('button', { name: /calendar/i }));
    fireEvent.click(screen.getByRole('button', { name: /September 3, 2027/ }));
    expect(segs()).toEqual(['9', '3', '2027']);
    expect(onIncomplete).toHaveBeenLastCalledWith(false);
  });

  it('choosing a preset for the date it already holds fills a blanked part again', () => {
    const onIncomplete = vi.fn();
    render(<Harness initial="2027-09-30" onChange={vi.fn()} onIncompleteChange={onIncomplete} presets={[{ label: 'Third', value: '2027-09-03' }]} />);
    const day = () => screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === 'day')!;
    fireEvent.keyDown(day(), { key: 'Backspace' });
    fireEvent.keyDown(day(), { key: 'Backspace' });
    expect(segs()).toEqual(['9', 'dd', '2027']);
    expect(screen.queryByText('Third')).toBeNull(); // no preset badge on a part-blank date
    fireEvent.click(screen.getByRole('button', { name: /calendar/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Third' }));
    expect(segs()).toEqual(['9', '3', '2027']);
    expect(onIncomplete).toHaveBeenLastCalledWith(false);
  });

  it('without onIncompleteChange a redraw still snaps a blank part back to the date the form holds', () => {
    const onChange = vi.fn();
    const ui = () => <Harness initial="2027-09-30" onChange={onChange} />;
    const { rerender } = render(ui());
    const day = screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === 'day')!;
    fireEvent.keyDown(day, { key: 'Backspace' });
    fireEvent.keyDown(day, { key: 'Backspace' });
    expect(segs()).toEqual(['9', 'dd', '2027']);
    rerender(ui());
    expect(segs()).toEqual(['9', '3', '2027']);
    expect(onChange).toHaveBeenLastCalledWith('2027-09-03');
  });

  it('a redraw while a part is blank keeps it blank and reports it (no snap back to the old date)', () => {
    const onIncomplete = vi.fn();
    const onChange = vi.fn();
    const ui = () => <Harness initial="2027-09-30" onChange={onChange} onIncompleteChange={onIncomplete} />;
    const { rerender } = render(ui());
    expect(onIncomplete).toHaveBeenLastCalledWith(false);
    const day = screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === 'day')!;
    fireEvent.keyDown(day, { key: 'Backspace' });
    fireEvent.keyDown(day, { key: 'Backspace' });
    expect(segs()).toEqual(['9', 'dd', '2027']);
    expect(onIncomplete).toHaveBeenLastCalledWith(true);
    rerender(ui());
    expect(segs()).toEqual(['9', 'dd', '2027']);
  });

  it('shows the stored day without shifting (segments 9/30/2027)', () => {
    render(<Harness initial="2027-09-30" onChange={vi.fn()} />);
    expect(segs()).toEqual(['9', '30', '2027']);
  });

  it.each(['2027-09-30T05:00:00Z', 'not a date'])('bad value %j renders an empty field without throwing', (bad) => {
    render(<Harness initial={bad} onChange={vi.fn()} />);
    expect(segs().join('')).not.toMatch(/\d{4}/);
  });

  it('a preset before minValue is disabled and does not fire', () => {
    const onChange = vi.fn();
    render(<Harness initial={null} minValue="2027-01-01" onChange={onChange} presets={[{ label: 'Too early', value: '2026-12-31' }]} />);
    fireEvent.click(screen.getByRole('button', { name: /calendar/i }));
    const chip = screen.getByRole('button', { name: 'Too early' });
    expect(chip).toBeDisabled();
    fireEvent.click(chip);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a malformed preset is disabled and does not fire', () => {
    const onChange = vi.fn();
    render(<Harness initial={null} minValue="2027-01-01" onChange={onChange} presets={[{ label: 'Bad', value: '2026-12-31T05:00:00Z' }]} />);
    fireEvent.click(screen.getByRole('button', { name: /calendar/i }));
    const chip = screen.getByRole('button', { name: 'Bad' });
    expect(chip).toBeDisabled();
    fireEvent.click(chip);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('returns the picked day as YYYY-MM-DD', () => {
    const onChange = vi.fn();
    render(<Harness initial="2027-09-30" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /calendar/i }));
    const grid = screen.getByRole('grid');
    fireEvent.click(within(grid).getByText('15'));
    expect(onChange).toHaveBeenLastCalledWith('2027-09-15');
  });

  it('days before minValue are disabled', () => {
    render(<Harness initial="2027-09-30" minValue="2027-09-20" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /calendar/i }));
    const grid = screen.getByRole('grid');
    expect(within(grid).getByText('19').closest('[role="button"]')).toHaveAttribute('aria-disabled', 'true');
    expect(within(grid).getByText('20').closest('[role="button"]')).not.toHaveAttribute('aria-disabled');
  });

  it('days and presets after maxValue are disabled', () => {
    const onChange = vi.fn();
    render(<Harness initial="2027-09-20" maxValue="2027-09-20" onChange={onChange} presets={[{ label: 'Too late', value: '2027-09-21' }]} />);
    fireEvent.click(screen.getByRole('button', { name: /calendar/i }));
    const grid = screen.getByRole('grid');
    expect(within(grid).getByText('21').closest('[role="button"]')).toHaveAttribute('aria-disabled', 'true');
    expect(within(grid).getByText('20').closest('[role="button"]')).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('button', { name: 'Too late' })).toBeDisabled();
  });

  it('a preset chip sets its value and shows its pill', () => {
    const onChange = vi.fn();
    render(<Harness initial="2027-09-30" onChange={onChange} presets={[{ label: 'Season end', value: '2027-10-31' }]} />);
    expect(screen.queryByText('Season end')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /calendar/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Season end' }));
    expect(onChange).toHaveBeenLastCalledWith('2027-10-31');
    expect(screen.getByText('Season end')).toBeInTheDocument();
  });

  it.each([
    ['error', 'Pick a later day', 'focus-within:ring-red-200', 'crx-green/20'],
    ['no error', undefined, 'focus-within:ring-crx-green/20', 'red-200'],
  ])('field focus ring uses one colour (%s)', (_case, error, has, lacks) => {
    render(<DatePicker label="Expires" value="2027-09-30" onChange={vi.fn()} error={error} />);
    const field = screen.getByRole('button', { name: /calendar/i }).parentElement!;
    expect(field.className).toContain(has);
    expect(field.className).not.toContain(lacks);
  });

  it('keyboard: arrow keys move the focused day, Enter picks it', () => {
    const onChange = vi.fn();
    render(<Harness initial="2027-09-30" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /calendar/i }));
    const focused = document.activeElement as HTMLElement;
    expect(focused).toHaveTextContent('30');
    fireEvent.keyDown(focused, { key: 'ArrowLeft' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toHaveTextContent('28');
    // RAC presses on keydown + keyup, like a browser.
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    fireEvent.keyUp(document.activeElement!, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('2027-09-28');
  });
});
