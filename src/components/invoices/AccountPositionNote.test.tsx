import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import AccountPositionNote from './AccountPositionNote';

type Props = Parameters<typeof AccountPositionNote>[0];
const show = (over: Partial<Props> = {}) => render(<AccountPositionNote owedCents={4708} prepayCents={0}
  credits={{ customerId: 'c1', status: 'ready', cents: 1978 }} seesWholeAccount onRetry={() => {}} {...over} />);
const ready = (cents: number) => ({ customerId: 'c1', status: 'ready' as const, cents });
const text = () => screen.getByRole('region', { name: 'Account balance' }).textContent;

describe('what is owed beside the money on file', () => {
  it('shows the open invoices, the credit and the net, and that a check uses none of it', () => {
    show();
    expect(text()).toContain('Open invoices:$47.08');
    expect(text()).toContain('Unapplied prepay:$0.00');
    expect(text()).toContain('Open credit memos:$19.78');
    expect(text()).toContain('Net account balance:$27.30');
    expect(text()).toContain('Recording a payment does not use this money');
  });
  it('keeps prepay and credit memos apart and takes both off the net', () => {
    show({ prepayCents: 1620 });
    expect(text()).toContain('Unapplied prepay:$16.20');
    expect(text()).toContain('Net account balance:$11.10');
  });
  it('shows nothing extra for a customer with neither', () => {
    show({ credits: ready(0) });
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
  it('says a larger credit is in the customer’s favor, never a negative amount owed', () => {
    show({ credits: ready(6000) });
    expect(text()).toContain("Net account balance:$12.92 in the customer's favor");
  });
  it.each([
    ['credits', { credits: { customerId: 'c1', status: 'failed' as const, cents: 0 }, prepayCents: 1620 }, 'Open credit memos:Not loaded'],
    ['prepay', { prepayCents: null }, 'Unapplied prepay:Not loaded'],
  ])('a failed %s read is said, gives no net, and can be tried again', (_name, over, words) => {
    const onRetry = vi.fn();
    show({ ...over, onRetry });
    expect(text()).toContain(words);
    expect(text()).not.toContain('Net account balance');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
  it('says a failed read at once while the other is still running', () => {
    show({ credits: { customerId: 'c1', status: 'failed', cents: 0 }, prepayCents: null, prepayLoading: true });
    expect(text()).toContain('Unapplied prepay:Checking…');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });
  it('cannot be read again while a payment is being saved', () => {
    show({ prepayCents: null, disabled: true });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
  });
  it('gives a sales rep no net, because they read only their own invoices and credits', () => {
    show({ seesWholeAccount: false });
    expect(text()).toContain('Open credit memos:$19.78');
    expect(text()).not.toContain('Net account balance');
    expect(text()).toContain('Only the invoices you can open and the credit memos under your name are counted.');
  });
  it.each([
    ['credits', { credits: { customerId: 'c1', status: 'loading' as const, cents: 0 } }],
    ['prepay', { prepayCents: null, prepayLoading: true }],
  ])('says it is still checking the %s, never that they failed', (_name, over) => {
    const onRetry = vi.fn();
    show({ ...over, onRetry });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent('Checking for prepay and open credits…');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
