import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import BookingDrawLines, { BookingDrawTotals, type DrawRow } from './BookingDrawLines';
import { buildDrawRow, type DrawLine } from '../../lib/bookingDrawPicker';

/** One line as get_booking_draw_lines returns it; a row lists its lines in draw order. */
const line = (unitsLeft: number, price: number, level: DrawLine['level'], priorUnits = 0, priorMoney = 0): DrawLine =>
  ({ unitsLeft, price, level, priorUnits, priorMoney, keepsPrice: false });
const row = (id: string, name: string, lines: DrawLine[], todayPrice: number | null = 99): DrawRow => buildDrawRow({
  product_id: id, product_name: name, unit: 'gal', lines,
  booked: lines.reduce((s, l) => s + Number(l.unitsLeft) + Number(l.priorUnits), 0), todayPrice,
});
const ROWS = [
  row('a', 'Atrazine 4L', [line(60, 5.2, 'firm'), line(40, 5.2, 'maybe')]),
  row('s', 'S-metolachlor 7.6', [line(100, 11.85, 'firm', 50, 592.5)], 12.4),
  row('d', 'Dicamba DGA 4', [line(60, 21.75, 'maybe')]),
  row('n', 'NIS 90 surfactant', [line(12, 38, null)]),
];

function Harness({ rows = ROWS, stacked = false, expired = false, drawing = false }: { rows?: DrawRow[]; stacked?: boolean; expired?: boolean; drawing?: boolean }) {
  const [current, setCurrent] = useState(rows);
  return (
    <>
      <BookingDrawLines rows={current} onChange={setCurrent} drawing={drawing} stacked={stacked} expired={expired} />
      <BookingDrawTotals rows={current} />
    </>
  );
}
const qty = (name: string) => screen.getByRole('textbox', { name: `Quantity to order for ${name}` });
const tick = (name: string) => screen.getByRole('checkbox', { name: `Order ${name}` });

describe('Create order picker', () => {
  it('groups by level: Firm ticked with their Firm amount left, Maybe unticked, Just quoting hidden', () => {
    render(<Harness />);
    expect(tick('Atrazine 4L')).toBeChecked();
    expect(qty('Atrazine 4L')).toHaveValue('60');
    expect(screen.getByText('Orders take Firm first, then Maybe.')).toBeInTheDocument();
    expect(qty('S-metolachlor 7.6')).toHaveValue('100');
    expect(tick('Dicamba DGA 4')).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Order NIS 90 surfactant' })).not.toBeInTheDocument();
    expect(screen.getByText(/Order total · 2 products/)).toHaveTextContent('$1,497.00'); // 60 × 5.20 + 100 × 11.85
  });

  it('typing a quantity ticks the line and updates the line and order totals', () => {
    render(<Harness />);
    fireEvent.change(qty('Dicamba DGA 4'), { target: { value: '60' } });
    expect(tick('Dicamba DGA 4')).toBeChecked();
    expect(screen.getByText(/Order total · 3 products/)).toHaveTextContent('$2,802.00');
    expect(screen.getByText('Includes Maybe on 1 product')).toBeInTheDocument();
  });

  it('unticking leaves a line off the order; Tick all fills a group with what is left', () => {
    render(<Harness />);
    fireEvent.click(tick('Atrazine 4L'));
    expect(screen.getByText(/Order total · 1 product\b/)).toHaveTextContent('$1,185.00');
    const maybe = screen.getByRole('rowgroup', { name: 'Maybe' });
    fireEvent.click(within(maybe).getByRole('button', { name: 'Tick all' }));
    expect(qty('Dicamba DGA 4')).toHaveValue('60');
  });

  it('shows the just-quoting lines on request', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Show just-quoting lines (1)' }));
    expect(tick('NIS 90 surfactant')).not.toBeChecked();
    expect(screen.getByText(/Not booked: nothing is held for these/)).toBeInTheDocument();
  });

  it('over what is left: a separate order at the chosen price, shown apart in the totals', () => {
    render(<Harness />);
    fireEvent.change(qty('S-metolachlor 7.6'), { target: { value: '120' } });
    expect(screen.getByText(/20 gal over what is left/)).toBeInTheDocument();
    expect(screen.getByText(/Separate order \(over the booking\)/)).toHaveTextContent('$248.00');
    fireEvent.click(screen.getByRole('radio', { name: /Booked price/ }));
    expect(screen.getByText(/Separate order \(over the booking\)/)).toHaveTextContent('$237.00');
  });

  it('after the quote expired: a Firm line that keeps its price is not flagged until the quantity runs past it, and extra is at today\'s price only', () => {
    render(<Harness rows={[row('a', 'Atrazine 4L', [{ ...line(60, 5.2, 'firm'), keepsPrice: true }, line(40, 5.2, 'maybe')], 5.45)]} expired />);
    expect(screen.queryByText(/update and re-send/)).toBeNull();
    fireEvent.change(qty('Atrazine 4L'), { target: { value: '70' } });
    expect(screen.getByText('Now $5.45: update and re-send the quote first')).toBeInTheDocument();
    fireEvent.change(qty('Atrazine 4L'), { target: { value: '110' } });
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    expect(screen.getByRole('radio', { name: /Today's price/ })).toBeChecked();
    expect(screen.getByText(/The booked price ended with the quote at:/)).toBeInTheDocument();
  });

  it('after the quote expired: the quoted price, with a moved price flagged for a re-send', () => {
    render(<Harness rows={[row('a', 'Atrazine 4L', [line(60, 5.2, 'firm')], 5.45)]} expired />);
    expect(screen.getByText('Now $5.45: update and re-send the quote first')).toBeInTheDocument();
    expect(screen.getByText(/Order total · 1 product\b/)).toHaveTextContent('$312.00');
  });

  it('re-ticking a mixed row fills its Firm amount, not its Maybe balance too (Sol r1 MED 7)', () => {
    render(<Harness />);
    fireEvent.change(qty('Atrazine 4L'), { target: { value: '' } });
    fireEvent.click(tick('Atrazine 4L'));
    fireEvent.click(tick('Atrazine 4L'));
    expect(qty('Atrazine 4L')).toHaveValue('60');
  });

  it('hiding the Just quoting lines takes them off the order (Sol r1 MED 14)', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /Show just-quoting lines/ }));
    fireEvent.change(qty('NIS 90 surfactant'), { target: { value: '1,5' } });
    expect(tick('NIS 90 surfactant')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /Hide just-quoting lines/ }));
    fireEvent.click(screen.getByRole('button', { name: /Show just-quoting lines/ }));
    expect(tick('NIS 90 surfactant')).not.toBeChecked();
  });

  it('on a phone shows one card per product with a large quantity box', () => {
    render(<Harness stacked />);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(qty('Atrazine 4L').className).toContain('min-h-12');
    expect(screen.getByText('100 gal left of 150 booked · 50 ordered or on jobs')).toBeInTheDocument();
  });

  it('a product with nothing left cannot be ticked', () => {
    render(<Harness rows={[row('m', 'Mesotrione 4SC', [line(0, 46.5, 'firm', 20, 930)])]} />);
    expect(tick('Mesotrione 4SC')).toBeDisabled();
    expect(qty('Mesotrione 4SC')).toBeDisabled();
  });
  it('a ticked Just quoting line is never hidden: its group opens with the picker (Sol r2 MED 6)', () => {
    render(<Harness rows={ROWS.map((r) => (r.product_id === 'n' ? { ...r, checked: true, qty: '2' } : r))} />);
    expect(tick('NIS 90 surfactant')).toBeChecked();
    expect(screen.getByRole('button', { name: 'Hide just-quoting lines (1)' })).toBeInTheDocument();
  });

  it('while the order is being made, the Just quoting lines cannot be shown or hidden (Sol r2 MED 9)', () => {
    render(<Harness drawing />);
    expect(screen.getByRole('button', { name: 'Show just-quoting lines (1)' })).toBeDisabled();
  });

  it('shows the price the next unit is billed at: the first line in draw order with something left', () => {
    render(<Harness rows={[row('a', 'Atrazine 4L', [line(0, 5.2, 'firm', 60, 312), line(40, 6.1, 'firm')])]} />);
    const cells = within(screen.getByRole('rowgroup', { name: 'Firm' })).getAllByRole('cell');
    expect(cells.some((c) => c.textContent === '$6.10')).toBe(true);
  });

  it('a product with no catalog price today offers only the booked price for extra quantity (Sol r2 MED 14)', () => {
    render(<Harness rows={[row('a', 'Atrazine 4L', [line(60, 5.2, 'firm')], null)]} />);
    fireEvent.change(qty('Atrazine 4L'), { target: { value: '70' } });
    expect(screen.getByText(/10 gal over what is left/)).toHaveTextContent('no catalog price today');
    expect(screen.queryByRole('radio', { name: /Today's price/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/\$0\.00/)).not.toBeInTheDocument();
    expect(screen.getByText(/Separate order \(over the booking\)/)).toHaveTextContent('$52.00');
  });

  it('a quantity over lines at two prices shows each part at its price, never one price beside the total (Sol r3 LOW 16)', () => {
    const mixed = [row('a', 'Atrazine 4L', [line(10, 10, 'firm'), line(10, 12, 'maybe')])];
    const { unmount } = render(<Harness rows={mixed} stacked />);
    expect(screen.getByText(/Order now/)).toHaveTextContent('gal × $10.00'); // the Firm 10 only: one price
    fireEvent.change(qty('Atrazine 4L'), { target: { value: '20' } });
    const card = screen.getByText(/Order now/);
    expect(card).toHaveTextContent('10 × $10.00');
    expect(card).toHaveTextContent('10 × $12.00');
    expect(card).not.toHaveTextContent('gal × $10.00');
    expect(screen.getByText(/Order total · 1 product\b/)).toHaveTextContent('$220.00');
    unmount();
    render(<Harness rows={mixed} />);
    fireEvent.change(qty('Atrazine 4L'), { target: { value: '20' } });
    const cells = within(screen.getByRole('rowgroup', { name: 'Firm' })).getAllByRole('cell');
    expect(cells.some((c) => c.textContent === '10 × $10.0010 × $12.00')).toBe(true);
  });

  it('a line left with a finer quantity than a draw can take: what is left is shown exactly and the fill is one a draw accepts (Sol r3 MED 3)', () => {
    render(<Harness rows={[row('f', 'Fine product', [line(0.875, 100, 'firm', 0.125, 12.5)])]} stacked />);
    expect(qty('Fine product')).toHaveValue('0.87');
    expect(screen.getByText('0.875 gal left of 1 booked · 0.125 ordered or on jobs')).toBeInTheDocument();
    fireEvent.change(qty('Fine product'), { target: { value: '0.10' } });
    expect(screen.getByText(/Order total · 1 product\b/)).toHaveTextContent('$10.00');
    fireEvent.click(tick('Fine product'));
    fireEvent.change(qty('Fine product'), { target: { value: '' } });
    fireEvent.click(tick('Fine product'));
    expect(qty('Fine product')).toHaveValue('0.87');
  });

  it('the footer counts products, as the picker lists them (Sol r2 LOW 21)', () => {
    render(<Harness rows={[row('a', 'Atrazine 4L', [line(60, 5.2, 'firm'), line(40, 5.3, 'firm')])]} />);
    expect(screen.getByText(/Order total · 1 product\b/)).toHaveTextContent('$524.00');
  });
});
