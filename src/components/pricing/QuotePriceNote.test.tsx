import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import QuotePriceNote from './QuotePriceNote';
import type { QuotePriceAnswer, QuotePriceForLine } from '../../lib/quotePriceMismatch';
import { cantTell, possible } from '../../test-utils/priceMismatchSample';

const none = vi.fn(async () => null);
const quote = (over: Partial<QuotePriceForLine> = {}): QuotePriceForLine => ({
  quote_id: 'q1', quote_number: 'Q-1042', quote_item_id: 'qi1', price_cents: 850, unit_size: 'gal', comparable: true, not_comparable_reason: null, ...over,
});

describe('QuotePriceNote', () => {
  it('under the quote: the bold sentence, the signed per-unit difference and the Use button', () => {
    render(<QuotePriceNote quote={quote()} chargedCents={725} lineKey="k1" productName="Clethodim 2EC" recheck={none} onUse={() => {}} />);
    const note = screen.getByRole('status');
    expect(note).toHaveTextContent('Quoted $8.50 on Q-1042; this line $7.25 (\u2212$1.25/gal)');
    expect(screen.getByText('Quoted $8.50 on Q-1042; this line $7.25').tagName).toBe('STRONG');
    expect(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' })).toHaveTextContent('Use $8.50');
  });

  it('over the quote shows a plus', () => {
    render(<QuotePriceNote quote={quote({ price_cents: 520 })} chargedCents={545} lineKey="k1" productName="Atrazine 4L" recheck={none} onUse={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Quoted $5.20 on Q-1042; this line $5.45 (+$0.25/gal)');
    expect(screen.getByRole('button', { name: 'Use the quoted $5.20 for Atrazine 4L' })).toBeInTheDocument();
  });

  it('another unit (different_unit): the grey note, no button', () => {
    render(<QuotePriceNote quote={quote({ price_cents: 3800, unit_size: '2.5 gal', comparable: false, not_comparable_reason: 'different_unit' })} chargedCents={1600} lineKey="k1" productName="NIS 90 surfactant" recheck={none} onUse={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Quoted $38.00 per 2.5 gal on Q-1042; different unit, not compared.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('nothing for an equal price, no quote, a lookup still loading or failed, a price it cannot read, or an unclear same-unit quote', () => {
    const { container, rerender } = render(<QuotePriceNote quote={quote()} chargedCents={850} lineKey="k1" productName="X" recheck={none} onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<QuotePriceNote quote={null} chargedCents={725} lineKey="k1" productName="X" recheck={none} onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<QuotePriceNote quote={undefined} chargedCents={725} lineKey="k1" productName="X" recheck={none} onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<QuotePriceNote quote={quote()} chargedCents={null} lineKey="k1" productName="X" recheck={none} onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    // Two prices for this unit on the newest quote (conflicting_prices): not "another unit" either.
    rerender(<QuotePriceNote quote={quote({ comparable: false, not_comparable_reason: 'conflicting_prices' })} chargedCents={725} lineKey="k1" productName="X" recheck={none} onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('the database\'s reason decides, not the screen: conflicting_prices on Unit vs Ea shows nothing; different_unit with a blank sale unit shows the grey note', () => {
    const { container, rerender } = render(<QuotePriceNote quote={quote({ unit_size: 'Unit', comparable: false, not_comparable_reason: 'conflicting_prices' })} chargedCents={725} lineKey="k1" productName="X" recheck={none} onUse={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<QuotePriceNote quote={quote({ unit_size: 'gal', comparable: false, not_comparable_reason: 'different_unit' })} chargedCents={725} lineKey="k1" productName="X" recheck={none} onUse={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Quoted $8.50 per gal on Q-1042; different unit, not compared.');
  });

  function Line({ recheck, onUse, start = quote() }: { recheck: () => Promise<QuotePriceAnswer | null>; onUse: (c: number) => void; start?: QuotePriceForLine }) {
    const [cents, setCents] = useState(725);
    const [q, setQ] = useState<QuotePriceAnswer | null>(start);
    // As the pages do: the fresh answer becomes the note.
    const ask = async () => { const fresh = await recheck(); setQ(fresh); return fresh; };
    return <QuotePriceNote quote={q} chargedCents={cents} lineKey="k1" productName="Clethodim 2EC" recheck={ask} onUse={(c) => { onUse(c); setCents(c); }} />;
  }

  it('Use $X asks again; the same fresh price is applied once and the note goes', async () => {
    const onUse = vi.fn();
    let answer!: (q: QuotePriceForLine) => void;
    const recheck = vi.fn(() => new Promise<QuotePriceForLine | null>((r) => { answer = r; }));
    render(<Line recheck={recheck} onUse={onUse} />);
    fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ }));
    const button = screen.getByRole('button', { name: /Use the quoted/ });
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Checking');
    fireEvent.click(button);
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(onUse).not.toHaveBeenCalled();
    await act(async () => { answer(quote()); });
    expect(onUse).toHaveBeenCalledTimes(1);
    expect(onUse).toHaveBeenCalledWith(850);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a fresh answer with another price applies nothing, says the quote changed and shows the new note', async () => {
    const onUse = vi.fn();
    render(<Line recheck={async () => quote({ price_cents: 800 })} onUse={onUse} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' })); });
    expect(onUse).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('The quote changed. Check the new price.');
    expect(screen.getByRole('button', { name: 'Use the quoted $8.00 for Clethodim 2EC' })).toBeEnabled();
  });

  it('a fresh answer that is gone or not comparable applies nothing and says the quote changed', async () => {
    const onUse = vi.fn();
    const { unmount } = render(<Line recheck={async () => null} onUse={onUse} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ })); });
    expect(screen.getByRole('alert')).toHaveTextContent('The quote changed.');
    expect(screen.queryByRole('status')).toBeNull();
    unmount();
    render(<Line recheck={async () => quote({ comparable: false, not_comparable_reason: 'conflicting_prices' })} onUse={onUse} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ })); });
    expect(screen.getByRole('alert')).toHaveTextContent('The quote changed.');
    expect(onUse).not.toHaveBeenCalled();
  });

  it('a failed fresh lookup applies nothing and says so', async () => {
    const onUse = vi.fn();
    render(<QuotePriceNote quote={quote()} chargedCents={725} lineKey="k1" productName="X" recheck={async () => { throw new Error('network'); }} onUse={onUse} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ })); });
    expect(onUse).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't check the quote. Try again.");
    expect(screen.getByRole('button', { name: /Use the quoted/ })).toBeEnabled();
  });

  function Pressable({ recheck, onUse }: { recheck: () => Promise<QuotePriceForLine | null>; onUse: (c: number) => void }) {
    const [cents, setCents] = useState(725);
    const [key, setKey] = useState('gal-line');
    return (
      <>
        <button type="button" onClick={() => setKey('qt-line')}>Change unit</button>
        <button type="button" onClick={() => setCents(700)}>Type 7.00</button>
        <QuotePriceNote quote={quote()} chargedCents={cents} lineKey={key} productName="Clethodim 2EC" recheck={recheck} onUse={onUse} />
      </>
    );
  }

  it.each(['Change unit', 'Type 7.00'])('I1: %s while the check runs: the late answer is dropped, no message', async (what) => {
    const onUse = vi.fn();
    let answer!: (q: QuotePriceForLine) => void;
    render(<Pressable recheck={() => new Promise((r) => { answer = r; })} onUse={onUse} />);
    fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ }));
    fireEvent.click(screen.getByRole('button', { name: what }));
    await act(async () => { answer(quote()); });
    expect(onUse).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('I1: the answer is written through the newest onUse (the line\'s current position), not the one from the press', async () => {
    const first = vi.fn();
    const second = vi.fn();
    let answer!: (q: QuotePriceForLine) => void;
    const recheck = () => new Promise<QuotePriceForLine | null>((r) => { answer = r; });
    const { rerender } = render(<QuotePriceNote quote={quote()} chargedCents={725} lineKey="k1" productName="X" recheck={recheck} onUse={first} />);
    fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ }));
    rerender(<QuotePriceNote quote={quote()} chargedCents={725} lineKey="k1" productName="X" recheck={recheck} onUse={second} />);
    await act(async () => { answer(quote()); });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(850);
  });

  it('a price field that turned read-only (saving, price later) while the check ran: the answer is dropped', async () => {
    const onUse = vi.fn();
    let answer!: (q: QuotePriceForLine) => void;
    const recheck = () => new Promise<QuotePriceForLine | null>((r) => { answer = r; });
    const { rerender } = render(<QuotePriceNote quote={quote()} chargedCents={725} lineKey="k1" productName="X" recheck={recheck} onUse={onUse} />);
    fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ }));
    rerender(<QuotePriceNote quote={quote()} chargedCents={725} lineKey="k1" productName="X" recheck={recheck} onUse={onUse} disabled />);
    await act(async () => { answer(quote()); });
    expect(onUse).not.toHaveBeenCalled();
  });

  it('item 3: the line changed and changed back during the check: the press is cancelled', async () => {
    const onUse = vi.fn();
    let answer!: (q: QuotePriceForLine) => void;
    const recheck = () => new Promise<QuotePriceForLine | null>((r) => { answer = r; });
    const at = (key: string) => <QuotePriceNote quote={quote()} chargedCents={725} lineKey={key} productName="X" recheck={recheck} onUse={onUse} />;
    const { rerender } = render(at('gal'));
    fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ }));
    rerender(at('qt'));
    rerender(at('gal'));
    await act(async () => { answer(quote()); });
    expect(onUse).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('item 10: the "quote changed" line goes when the line moves to another customer or unit at the same price', async () => {
    const at = (key: string) => <QuotePriceNote quote={quote()} chargedCents={725} lineKey={key} productName="X" recheck={async () => null} onUse={() => {}} />;
    const { rerender } = render(at('c1-gal'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ })); });
    expect(screen.getByRole('alert')).toHaveTextContent('The quote changed.');
    rerender(at('c2-gal'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('F1: an answer the page dropped (undefined) applies nothing and says nothing', async () => {
    const onUse = vi.fn();
    render(<QuotePriceNote quote={quote()} chargedCents={725} lineKey="k1" productName="X" recheck={async () => undefined} onUse={onUse} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ })); });
    expect(onUse).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  describe('can\'t tell which price the customer got', () => {
    const show = (chargedCents: number, answer = cantTell(), savedLine = false) => render(
      <QuotePriceNote quote={answer} chargedCents={chargedCents} lineKey="k1" productName="X" recheck={none} onUse={() => {}} savedLine={savedLine} />);

    it('a grey note with every price under its quote, and no button', () => {
      show(125000);
      const note = screen.getByRole('status');
      expect(note).toHaveClass('bg-gray-50');
      expect(screen.getByText("Can't tell which price the customer got").tagName).toBe('STRONG');
      const [first, second] = screen.getAllByRole('listitem');
      expect(first).toHaveTextContent('Q-1042: $1,225.00 Dec 27, sent $1,250.00 Dec 28, email failed, then sent');
      expect(second).toHaveTextContent('Q-1050: $1,234.56 Dec 29, sent');
      // Below 768 px a quote with several prices has its number on its own line; one price stays beside it.
      expect(first).toHaveClass('flex-col', 'md:flex-row');
      expect(second).not.toHaveClass('flex-col');
      expect(screen.queryByRole('button')).toBeNull();
    });

    it('says each of the six states in words', () => {
      show(1, cantTell((['sent', 'presented', 'email_failed', 'email_failed_then_sent', 'email_not_confirmed', 'saved_not_sent'] as const)
        .map((words, i) => possible({ quote_id: `q${i}`, words }))));
      expect(screen.getAllByRole('listitem').map((li) => li.textContent?.split('Dec 27, ')[1].trim()))
        .toEqual(['sent', 'presented', 'email failed', 'email failed, then sent', 'email not confirmed', 'saved, not sent']);
    });

    it('one price that is not confirmed asks if the customer got it', () => {
      show(1150, cantTell([possible({ price_cents: 1185, words: 'email_failed' })]));
      expect(screen.getByText("Can't tell if the customer got this price")).toBeInTheDocument();
    });

    it('a price in another unit than the line says its unit, as one text with the price; the others do not', () => {
      show(1000, cantTell([
        possible({ price_cents: 1000, unit_size: 'gal' }),
        possible({ price_cents: 250, unit_size: 'qt', same_unit: false, on_date: '2026-12-29', words: 'email_failed' }),
      ]));
      expect(screen.getByRole('status')).toHaveTextContent('$10.00 Dec 27, sent $2.50 per qt Dec 29, email failed');
      expect(screen.getByText('$2.50 per qt')).toHaveClass('font-semibold');
    });

    it('goes when every price equals the line, and comes back when the line price changes', () => {
      const answer = cantTell([possible({ price_cents: 1200, words: 'email_failed' })]);
      const { container, rerender } = show(1200, answer);
      expect(container).toBeEmptyDOMElement();
      rerender(<QuotePriceNote quote={answer} chargedCents={1300} lineKey="k1" productName="X" recheck={none} onUse={() => {}} />);
      expect(screen.getByRole('status')).toHaveTextContent('$12.00 Dec 27, email failed');
    });

    it('a new line can be cleared by emailing or presenting the quote; a saved line only by its price', () => {
      const { unmount } = show(125000);
      expect(screen.getByRole('status')).toHaveTextContent('Ask the customer which price they have, or email the right quote again. If you showed it to them yourself, mark it as presented. You can still save.');
      unmount();
      show(125000, cantTell(), true);
      expect(screen.getByRole('status')).toHaveTextContent("Ask the customer which price they have. If it's different, change the price here. This note doesn't stop you saving.");
      expect(screen.getByRole('status')).not.toHaveTextContent('email the right quote');
    });

    it('Use pressed, and the fresh answer can\'t tell: no price is applied', async () => {
      const onUse = vi.fn();
      render(<Line recheck={async () => cantTell()} onUse={onUse} />);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Use the quoted/ })); });
      expect(onUse).not.toHaveBeenCalled();
      expect(screen.getByRole('status')).toHaveTextContent("Can't tell which price the customer got");
      expect(screen.queryByRole('button')).toBeNull();
    });
  });
});

