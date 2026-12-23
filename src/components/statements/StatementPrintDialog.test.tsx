/**
 * StatementPrintDialog.test.tsx — the Statement dialog (T2.1 canvas StmtDlg): Condensed or Full layout,
 * the as-of date, and grower shares for the Full layout.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import StatementPrintDialog from './StatementPrintDialog';

describe('StatementPrintDialog', () => {
  const defaultProps = {
    open: true,
    onClose: vi.fn(),
    onGenerate: vi.fn(),
    loading: false,
    defaultDate: '2026-01-15',
  };
  const segments = () =>
    ['month', 'day', 'year'].map((t) => screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === t)!.textContent);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders when open=true', () => {
    render(<StatementPrintDialog {...defaultProps} />);
    expect(screen.getByRole('heading', { name: 'Statement' })).toBeInTheDocument();
  });

  it('does not render when open=false', () => {
    render(<StatementPrintDialog {...defaultProps} open={false} />);
    expect(screen.queryByRole('heading', { name: 'Statement' })).not.toBeInTheDocument();
  });

  it('offers the Condensed and Full layouts, Condensed first and chosen', () => {
    render(<StatementPrintDialog {...defaultProps} />);
    expect(screen.getByRole('radiogroup', { name: 'Layout' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Condensed/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Full/ })).not.toBeChecked();
    expect(screen.getByText('One block per open invoice: payments and Net Due')).toBeInTheDocument();
  });

  it('shows the as-of date from defaultDate with its help line', () => {
    render(<StatementPrintDialog {...defaultProps} defaultDate="2026-03-01" />);
    expect(segments()).toEqual(['3', '1', '2026']);
    expect(screen.getByText('Open invoices, payments and credits up to the end of this day.')).toBeInTheDocument();
  });

  it('Condensed downloads the summary mode for the date shown', () => {
    render(<StatementPrintDialog {...defaultProps} />);
    fireEvent.click(screen.getByRole('button', { name: /download pdf/i }));
    expect(defaultProps.onGenerate).toHaveBeenCalledWith({ mode: 'summary', as_of_date: '2026-01-15' });
  });

  it('has no Grower shares toggle in either layout (a statement shows only the customer\'s own share)', () => {
    render(<StatementPrintDialog {...defaultProps} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /Full/ }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/Grower shares|each grower/i)).toBeNull();
  });

  it('Full downloads the detailed mode', () => {
    render(<StatementPrintDialog {...defaultProps} />);
    fireEvent.click(screen.getByRole('radio', { name: /Full/ }));
    fireEvent.click(screen.getByRole('button', { name: /download pdf/i }));
    expect(defaultProps.onGenerate).toHaveBeenCalledWith({ mode: 'detailed', as_of_date: '2026-01-15' });
  });

  it('a blank part of the date turns Download off until the date is whole again (G12)', () => {
    render(<StatementPrintDialog {...defaultProps} />);
    const day = () => screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === 'day')!;
    const download = () => screen.getByRole('button', { name: /download pdf/i });
    fireEvent.keyDown(day(), { key: 'Backspace' });
    fireEvent.keyDown(day(), { key: 'Backspace' });
    expect(segments()[1]).toBe('dd');
    expect(download()).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Fill in the whole date to download.');
    fireEvent.click(download());
    expect(defaultProps.onGenerate).not.toHaveBeenCalled();
    fireEvent.keyDown(day(), { key: 'ArrowUp' });
    expect(segments()[1]).not.toBe('dd');
    expect(download()).toBeEnabled();
    // the date sent is the one now on screen, not the one held while the day was blank
    const [m, d, y] = segments();
    fireEvent.click(download());
    expect(defaultProps.onGenerate).toHaveBeenLastCalledWith({
      mode: expect.any(String),
      as_of_date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    });
  });

  it.each(['month', 'year'])('a blank %s also turns Download off', (type) => {
    render(<StatementPrintDialog {...defaultProps} />);
    const seg = () => screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === type)!;
    for (let i = 0; i < 5 && /\d/.test(seg().textContent ?? ''); i++) fireEvent.keyDown(seg(), { key: 'Backspace' });
    expect(seg().textContent).not.toMatch(/\d/);
    expect(screen.getByRole('button', { name: /download pdf/i })).toBeDisabled();
  });

  it('Cancel with a blank part, then reopen: the whole default date is back and Download works', () => {
    const { rerender } = render(<StatementPrintDialog {...defaultProps} />);
    const day = () => screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === 'day')!;
    fireEvent.keyDown(day(), { key: 'Backspace' });
    fireEvent.keyDown(day(), { key: 'Backspace' });
    expect(segments()[1]).toBe('dd');
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    rerender(<StatementPrintDialog {...defaultProps} open={false} />);
    rerender(<StatementPrintDialog {...defaultProps} open />);
    expect(segments()).toEqual(['1', '15', '2026']);
    fireEvent.click(screen.getByRole('button', { name: /download pdf/i }));
    expect(defaultProps.onGenerate).toHaveBeenLastCalledWith({ mode: 'summary', as_of_date: '2026-01-15' });
  });

  it('calls onClose when Cancel clicked', () => {
    render(<StatementPrintDialog {...defaultProps} />);
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(defaultProps.onClose).toHaveBeenCalledTimes(1);
  });

  it('reopening after Cancel starts again from the default date and layout', () => {
    const { rerender } = render(<StatementPrintDialog {...defaultProps} />);
    const day = screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === 'day')!;
    fireEvent.keyDown(day, { key: 'ArrowUp' });
    fireEvent.click(screen.getByRole('radio', { name: /Full/ }));
    expect(segments()).toEqual(['1', '16', '2026']);
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));

    rerender(<StatementPrintDialog {...defaultProps} open={false} />);
    rerender(<StatementPrintDialog {...defaultProps} open />);
    expect(segments()).toEqual(['1', '15', '2026']);
    expect(screen.getByRole('radio', { name: /Condensed/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /download pdf/i }));
    expect(defaultProps.onGenerate).toHaveBeenCalledWith({ mode: 'summary', as_of_date: '2026-01-15' });
  });

  it('disables the download button while loading', () => {
    render(<StatementPrintDialog {...defaultProps} loading={true} />);
    expect(screen.getByRole('button', { name: /download pdf/i })).toBeDisabled();
  });

  it('while loading, the date cannot change and the dialog cannot be dismissed', () => {
    render(<StatementPrintDialog {...defaultProps} loading={true} />);
    const day = screen.getAllByRole('spinbutton').find((s) => s.getAttribute('data-type') === 'day')!;
    fireEvent.keyDown(day, { key: 'ArrowUp' });
    expect(segments()).toEqual(['1', '15', '2026']);
    expect(day).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('dialog').firstElementChild!); // the backdrop
    const closes = screen.getAllByRole('button', { name: /close/i });
    expect(closes.length).toBeGreaterThan(0);
    for (const close of closes) {
      expect(close).toBeDisabled();
      fireEvent.click(close);
    }
    expect(defaultProps.onClose).not.toHaveBeenCalled();
  });
});
