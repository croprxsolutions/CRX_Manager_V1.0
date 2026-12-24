import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import QuotePriceNote from './QuotePriceNote';
import type { QuotePriceForLine } from '../../lib/quotePriceMismatch';

const quote = (over: Partial<QuotePriceForLine> = {}): QuotePriceForLine => ({
  quote_id: 'q1', quote_number: 'Q-1042', quote_item_id: 'qi1', price_cents: 850, unit_size: 'gal', comparable: true, ...over,
});

describe('QuotePriceNote', () => {
  it('under the quote: the bold sentence, the signed per-unit difference and the Use button', () => {
    render(<QuotePriceNote quote={quote()} chargedCents={725} lineUnit="gal" productName="Clethodim 2EC" onUse={() => {}} />);
    const note = screen.getByRole('status');
    expect(note).toHaveTextContent('Quoted $8.50 on Q-1042; this line $7.25 (\u2212$1.25/gal)');
    expect(screen.getByText('Quoted $8.50 on Q-1042; this line $7.25').tagName).toBe('STRONG');
    expect(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' })).toHaveTextContent('Use $8.50');
  });

  it('over the quote shows a plus', () => {
    render(<QuotePriceNote quote={quote({ price_cents: 520 })} chargedCents={545} lineUnit="gal" productName="Atrazine 4L" onUse={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Quoted $5.20 on Q-1042; this line $5.45 (+$0.25/gal)');
    expect(screen.getByRole('button', { name: 'Use the quoted $5.20 for Atrazine 4L' })).toBeInTheDocument();
  });

  it('another unit: the grey note, no button', () => {
    render(<QuotePriceNote quote={quote({ price_cents: 3800, unit_size: '2.5 gal', comparable: false })} chargedCents={1600} lineUnit="gal" productName="NIS 90 surfactant" onUse={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Quoted $38.00 per 2.5 gal on Q-1042; different unit, not compared.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('nothing for an equal price, no quote, a lookup still loading or failed, a price it cannot read, or an unclear same-unit quote', () => {
    const { container, rerender } = render(<QuotePriceNote quote={quote()} chargedCents={850} lineUnit="gal" productName="X" onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<QuotePriceNote quote={null} chargedCents={725} lineUnit="gal" productName="X" onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<QuotePriceNote quote={undefined} chargedCents={725} lineUnit="gal" productName="X" onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<QuotePriceNote quote={quote()} chargedCents={null} lineUnit="gal" productName="X" onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    // Two prices for this unit on the newest quote: not comparable, and not "another unit" either.
    rerender(<QuotePriceNote quote={quote({ comparable: false })} chargedCents={725} lineUnit=" Gal " productName="X" onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('Use $X sets the quoted price and the note goes', () => {
    const onUse = vi.fn();
    function Line() {
      const [cents, setCents] = useState(725);
      return <QuotePriceNote quote={quote()} chargedCents={cents} lineUnit="gal" productName="Clethodim 2EC" onUse={(c) => { onUse(c); setCents(c); }} />;
    }
    render(<Line />);
    fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ }));
    expect(onUse).toHaveBeenCalledWith(850);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
