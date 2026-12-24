import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import OrderCreateBar from './OrderCreateBar';

describe('OrderCreateBar', () => {
  it('shows the running total beside Create Order and calls the same handler', () => {
    const onCreate = vi.fn();
    render(<OrderCreateBar placement="inline" totalDollars={1234.5} priceLater={false} saving={false} onCreate={onCreate} />);
    expect(screen.getByText('$1,234.50')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create Order' }));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('says beside the total how many prices differ from the quote (T1.4), and nothing when none do', () => {
    const { rerender } = render(<OrderCreateBar placement="inline" totalDollars={1259.5} priceLater={false} saving={false} onCreate={vi.fn()} quoteNote="2 prices differ from the quote; you can still save" />);
    expect(screen.getByText('2 prices differ from the quote; you can still save')).toBeInTheDocument();
    rerender(<OrderCreateBar placement="inline" totalDollars={1259.5} priceLater={false} saving={false} onCreate={vi.fn()} />);
    expect(screen.queryByText(/differ from the quote/)).toBeNull();
  });

  it('is disabled and says Creating while the order saves', () => {
    render(<OrderCreateBar placement="bottom" totalDollars={10} priceLater={false} saving onCreate={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Creating...' })).toBeDisabled();
  });

  it('sticks to the bottom on a phone, above the bottom navigation', () => {
    render(<OrderCreateBar placement="bottom" totalDollars={10} priceLater={false} saving={false} onCreate={vi.fn()} />);
    expect(screen.getByTestId('order-bottom-bar').className).toContain('sticky');
  });

  it('shows no money to field staff and says a rush order is priced later', () => {
    const { rerender } = render(<OrderCreateBar placement="bottom" totalDollars={null} priceLater={false} saving={false} onCreate={vi.fn()} />);
    expect(screen.queryByText('Order total')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Order' })).toBeInTheDocument();

    rerender(<OrderCreateBar placement="inline" totalDollars={0} priceLater saving={false} onCreate={vi.fn()} />);
    expect(screen.getByText('Priced later')).toBeInTheDocument();
  });

  it('switches Create off and offers Finish previous order while an earlier request waits', () => {
    const onCreate = vi.fn();
    const onFinish = vi.fn();
    render(<OrderCreateBar placement="bottom" totalDollars={10} priceLater={false} saving={false} onCreate={onCreate} pendingPrevious onFinishPrevious={onFinish} />);
    expect(screen.getByRole('button', { name: 'Create Order' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Finish previous order' }));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('T1.6: adds the product count and the profit only when passed', () => {
    const { rerender } = render(<OrderCreateBar placement="inline" totalDollars={3474.5} priceLater={false} saving={false} onCreate={vi.fn()} productCount={6} profitDollars={782.5} />);
    expect(screen.getByText('Order total').parentElement).toHaveTextContent(/^Order total · 6 products$/);
    expect(screen.getByText('Profit')).toBeInTheDocument();
    expect(screen.getByText('$782.50')).toBeInTheDocument();
    rerender(<OrderCreateBar placement="inline" totalDollars={3474.5} priceLater={false} saving={false} onCreate={vi.fn()} productCount={1} />);
    expect(screen.getByText('Order total').parentElement).toHaveTextContent(/^Order total · 1 product$/);
    expect(screen.queryByText('Profit')).toBeNull();
    rerender(<OrderCreateBar placement="inline" totalDollars={3474.5} priceLater={false} saving={false} onCreate={vi.fn()} />);
    expect(screen.getByText('Order total').parentElement).toHaveTextContent(/^Order total$/);
  });

  it('T1.6 phone: with a profit the bar stacks, figures on one row and the buttons on the next', () => {
    render(<OrderCreateBar placement="bottom" totalDollars={3474.5} priceLater={false} saving={false} onCreate={vi.fn()} productCount={6} profitDollars={782.5} />);
    const bar = screen.getByTestId('order-bottom-bar');
    expect(bar.className).toContain('sticky');
    expect(bar.className).toContain('flex-col');
    const buttonsRow = screen.getByRole('button', { name: 'Create Order' }).parentElement!;
    expect(buttonsRow).not.toHaveTextContent('$');
    expect(screen.getByText('$782.50').closest('[data-testid="order-bar-figures"]')).toHaveTextContent('$3,474.50');
  });

  it('T1.6: no profit in price-later mode', () => {
    render(<OrderCreateBar placement="bottom" totalDollars={0} priceLater saving={false} onCreate={vi.fn()} profitDollars={10} />);
    expect(screen.queryByText('Profit')).toBeNull();
  });
});
