import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SalesRepField from './SalesRepField';

const REPS = [{ id: 'rep-1', full_name: 'Test Rep One' }, { id: 'rep-2', full_name: 'Test Rep Two' }];
const noop = () => {};

describe('SalesRepField (week 4 item 5)', () => {
  it('a sales rep sees themselves, locked, with no picker', () => {
    render(<SalesRepField selfName="Test Rep One" reps={REPS} value={null} note={null} onPick={noop} onUse={noop} onKeep={noop} />);
    expect(screen.getByRole('group', { name: 'Sales rep' })).toHaveTextContent('You · Test Rep One');
    expect(screen.getByText('Sales you create are recorded under you.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sales rep/ })).not.toBeInTheDocument();
  });

  it('an admin sees the picker with the filled rep and where it came from', () => {
    render(<SalesRepField reps={REPS} value="rep-1" note={{ kind: 'from', customer: 'Big Sky Farms 18' }} onPick={noop} onUse={noop} onKeep={noop} />);
    expect(screen.getByRole('button', { name: /Sales rep/ })).toHaveTextContent('Test Rep One');
    expect(screen.getByText("From Big Sky Farms 18's assigned rep.")).toBeInTheDocument();
  });

  it('no rep shows "No sales rep"', () => {
    render(<SalesRepField reps={REPS} value={null} note={{ kind: 'none', customer: 'Cedar Creek Farms 12' }} onPick={noop} onUse={noop} onKeep={noop} />);
    expect(screen.getByRole('button', { name: /Sales rep/ })).toHaveTextContent('No sales rep');
    expect(screen.getByText('Cedar Creek Farms 12 has no assigned rep.')).toBeInTheDocument();
  });

  it('the offer line has Use it and Keep mine, one line tall, locked while saving', () => {
    const onUse = vi.fn();
    const onKeep = vi.fn();
    const note = { kind: 'offer' as const, customer: 'Big Sky Farms 18', repId: 'rep-1', repName: 'Test Rep One' };
    const { rerender } = render(<SalesRepField reps={REPS} value="rep-2" note={note} onPick={noop} onUse={onUse} onKeep={onKeep} />);
    const text = screen.getByText("Use the customer's rep, Test Rep One?");
    expect(text).toHaveClass('truncate');
    expect(text.parentElement).toHaveClass('h-5');
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    expect(onUse).toHaveBeenCalledTimes(1);
    expect(onKeep).toHaveBeenCalledTimes(1);
    rerender(<SalesRepField reps={REPS} value="rep-2" note={note} onPick={noop} onUse={onUse} onKeep={onKeep} disabled />);
    expect(screen.getByRole('button', { name: 'Use it' })).toBeDisabled();
  });

  it('while the rep list loads, the picker is locked and says so (not "No sales rep")', () => {
    render(<SalesRepField reps={[]} load="loading" value={null} note={{ kind: 'none', customer: 'X' }} onPick={noop} onUse={noop} onKeep={noop} />);
    expect(screen.getByText('Loading sales reps…')).toBeInTheDocument();
    const picker = screen.getByRole('button', { name: /Sales rep/ });
    expect(picker).not.toHaveTextContent('No sales rep');
    expect(picker).toBeDisabled();
  });

  it('a list that failed to load says so and offers Retry', () => {
    const onRetry = vi.fn();
    render(<SalesRepField reps={[]} load="failed" onRetry={onRetry} value={null} note={null} onPick={noop} onUse={noop} onKeep={noop} />);
    expect(screen.getByText("Couldn't load the sales reps.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('Retry is locked while the order saves', () => {
    render(<SalesRepField reps={[]} load="failed" onRetry={noop} value={null} note={null} onPick={noop} onUse={noop} onKeep={noop} disabled />);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled();
  });
});
