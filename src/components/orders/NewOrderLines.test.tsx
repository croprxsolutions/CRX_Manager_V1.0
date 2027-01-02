// T1.6: New Order's lines as a table from 1024 px up and as cards below. Fake data only.
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import NewOrderLines from './NewOrderLines';
import type { NewOrderLine, NewOrderLinesProps } from './NewOrderLineParts';
import type { Product } from '../../types';

const LONG = 'S-metolachlor 7.6 with a long tank-mix product name';
const line = (over: Partial<NewOrderLine>): NewOrderLine => ({
  _key: 'k1', product_id: 'p1', product_name: 'Glyphosate 5.5', quantity: 100, price_per_unit: 4.25, price_override: null,
  unit_cost: 3.2, unit_size: 'gal', notes: null, profit: 105, net_margin: 24.7, total_price: 425, ...over,
});
const LINES = [
  line({}),
  line({ _key: 'k2', product_id: 'p2', product_name: 'Mesotrione 4SC', quantity: 20, price_per_unit: 46.5, price_override: 46.5, unit_cost: 39, total_price: 930, profit: 150 }),
  line({ _key: 'k3', product_id: 'p3', product_name: LONG, total_price: 1185, profit: 255 }),
];
const PRODUCTS: Record<string, Partial<Product>> = {
  p1: { id: 'p1', manufacturer: 'ZZ Maker (fake)', inventory_unit: 'gal' }, p2: { manufacturer: 'ZZ Maker (fake)' }, p3: { manufacturer: '  ' },
};

let width = 1280;
function setWidth(w: number) {
  width = w;
  window.matchMedia = ((query: string) => {
    const max = Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity);
    return { matches: width <= max, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} };
  }) as unknown as typeof window.matchMedia;
}
afterEach(() => { delete (window as { matchMedia?: unknown }).matchMedia; });

function Harness({ isAdmin = true, priceLater = false, lines = LINES }: { isAdmin?: boolean; priceLater?: boolean; lines?: NewOrderLine[] }) {
  const [items, setItems] = useState(lines);
  const props: NewOrderLinesProps = {
    items,
    productFor: (id) => PRODUCTS[id] as Product | undefined,
    stockFor: (id) => (id === 'p1' ? { onFloor: 300, net: 290 } : { onFloor: 0, net: -5 }),
    tierPriceFor: (item) => (item.product_id === 'p2' ? 48 : item.price_per_unit),
    tierWarningFor: () => null,
    noticeFor: () => null,
    isAdmin,
    isFieldStaff: false,
    priceLater,
    updateItem: (key, field, value) => setItems(items.map((i) => (i._key === key ? { ...i, [field]: value } : i))),
    typePrice: vi.fn(),
    updateItemFields: vi.fn(),
    removeItem: vi.fn(),
    onChangeProduct: vi.fn(),
  };
  return <NewOrderLines {...props} />;
}

describe('NewOrderLines', () => {
  it('at 1280: a table with the nine column headers in order, and no cards', () => {
    setWidth(1280);
    render(<Harness />);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(
      ['#', 'Product', 'Qty', 'Unit size', 'Price per unit', 'Unit cost', 'Total', 'Profit', 'Remove'],
    );
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    expect(screen.getAllByText('ZZ Maker (fake)')[0]).toHaveAttribute('title', 'ZZ Maker (fake)');
    expect(screen.getByText('Net: 290 gal').parentElement).toHaveTextContent('On Floor: 300 gal · Net: 290 gal');
    expect(screen.getByText('No manufacturer')).toBeInTheDocument();
    // The package details take the full width under the row, not the narrow Product column.
    const details = document.querySelector('[data-product-id="p1"]') as HTMLElement;
    expect(details.closest('td')).toHaveAttribute('colspan', '8');
    expect(screen.getAllByText('Net: -5')).toHaveLength(2);
  });

  it.each([820, 390])('at %i: one card per line, labelled, and no table', (w) => {
    setWidth(w);
    render(<Harness />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(
      ['Line 1: Glyphosate 5.5', 'Line 2: Mesotrione 4SC', `Line 3: ${LONG}`],
    );
    const card = screen.getByRole('article', { name: 'Line 1: Glyphosate 5.5' });
    expect(within(card).getByText('1. Glyphosate 5.5')).toBeInTheDocument();
    expect(card).toHaveTextContent('Total $425.00 · Profit $105.00');
    expect(within(card).getByLabelText('Unit size')).toHaveValue('gal');
    expect(within(card).getByLabelText('Unit cost')).toBeDisabled();
    expect(screen.getAllByRole('spinbutton', { name: 'Quantity' })).toHaveLength(3);
  });

  it('an edited price: reset button and caption name the tier price', () => {
    setWidth(1280);
    render(<Harness />);
    const reset = screen.getByRole('button', { name: 'Reset Mesotrione 4SC to tier price $48.00' });
    expect(reset).toHaveAttribute('title', 'Reset to tier price');
    expect(screen.getByText('Edited from tier $48.00')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Reset / })).toHaveLength(1);
  });

  it('remove names the whole long product name', () => {
    setWidth(390);
    render(<Harness />);
    expect(screen.getByRole('button', { name: `Remove ${LONG}` })).toBeInTheDocument();
  });

  it.each([1280, 820])('at %i: Unit cost and Profit are for an admin only', (w) => {
    setWidth(w);
    render(<Harness isAdmin={false} />);
    expect(screen.queryByText('Unit cost')).toBeNull();
    expect(screen.queryByText(/Profit/)).toBeNull();
    expect(screen.queryByLabelText('Unit cost')).toBeNull();
  });

  // No order stores a line's note, so nothing here offers to take one (Taha, 2026-12-29); the order has its own Notes box.
  it.each([1280, 390])('at %i: no line offers a note, also one whose old draft holds one', (w) => {
    setWidth(w);
    render(<Harness lines={[line({ notes: 'old note' })]} />);
    expect(screen.getByRole('button', { name: /^Change product on line 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Note/ })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /^Notes for/ })).toBeNull();
  });

  it.each([1280, 390])('at %i: a rush order shows the unit size and takes no typing; a normal order takes it', (w) => {
    setWidth(w);
    const { unmount } = render(<Harness priceLater lines={[line({}), line({ _key: 'k2', unit_size: null })]} />);
    const [own, unknown] = screen.getAllByLabelText('Unit size');
    expect(own).toBeDisabled();
    expect(own).toHaveValue('gal');
    expect(own).toHaveAttribute('title', "A rush order uses the product's own unit size.");
    expect(unknown).toHaveValue('');
    expect(unknown).toHaveAttribute('placeholder', 'Own unit');
    unmount();
    render(<Harness />);
    expect(screen.getAllByLabelText('Unit size')[0]).toBeEnabled();
  });
});
