import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LineLevelChips } from './LineLevelChips';

describe('LineLevelChips', () => {
  it('shows the line\'s level and sends one tap or key press', () => {
    const onPick = vi.fn();
    render(<LineLevelChips name="l1" label="Level for line 1" value="maybe" onPick={onPick} />);
    expect(screen.getByRole('button', { name: 'Maybe' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Maybe' }));
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Firm' }));
    expect(onPick).toHaveBeenCalledWith('firm');
    fireEvent.keyDown(screen.getByRole('button', { name: 'Just quoting' }), { key: 'Enter' });
    expect(onPick).toHaveBeenLastCalledWith(null);
  });
  it('works inside a disabled fieldset (a sent quote), and is locked with its reason when disabled', () => {
    const onPick = vi.fn();
    const { rerender } = render(<fieldset disabled><LineLevelChips name="l2" label="Level for line 2" value={null} onPick={onPick} /></fieldset>);
    fireEvent.click(screen.getByRole('button', { name: 'Firm' }));
    expect(onPick).toHaveBeenCalledTimes(1);
    rerender(<fieldset disabled><LineLevelChips name="l2" label="Level for line 2" value={null} disabled disabledReason="Save this line first." onPick={onPick} /></fieldset>);
    fireEvent.click(screen.getByRole('button', { name: 'Firm' }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('group', { name: 'Level for line 2' })).toHaveAccessibleDescription('Save this line first.');
  });
});
