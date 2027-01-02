import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import ProductPickerModal from './ProductPickerModal';
import type { Product } from '../../types';

vi.mock('../../lib/productParents', () => ({ useProductParents: () => ({ index: new Map() }) }));
vi.mock('./CostAgeDot', () => ({ CostAgeDot: () => null }));
vi.mock('../../lib/productUseTimings', () => ({
  listProductUseTimingOptions: vi.fn(async () => [
    { code: 'pre_emerge_soybean', label: 'Pre-Emerge Soybean', is_active: true },
    { code: 'post_emerge_corn', label: 'Post-Emerge Corn', is_active: true },
    { code: 'volunteer_corn', label: 'Volunteer Corn', is_active: true },
  ]),
}));

const product = (id: string, category: string, use_timings: string[]) =>
  ({ id, product_name: id, sku: null, category, vendor: null, use_timings }) as unknown as Product;
const products = [
  product('Soy Pre', 'Herbicide', ['pre_emerge_soybean']),
  product('Corn Post', 'Herbicide', ['post_emerge_corn']),
  product('Fungi', 'Fungicide', []),
];

describe('ProductPickerModal', () => {
  it('the search box and Keep open are 44 px tall to a finger (Sol r1 LOW 13)', () => {
    render(<ProductPickerModal open onClose={vi.fn()} products={products} onPick={vi.fn()} keepOpen={false} onKeepOpenChange={vi.fn()} />);
    expect(screen.getByLabelText('Search products')).toHaveClass('min-h-11');
    expect(screen.getByRole('checkbox', { name: /Keep open/ }).closest('label')).toHaveClass('min-h-11');
  });

  it('combines the maker and fertilizer filters and preserves the search and scroll on reopen', async () => {
    const products = [
      { ...product('Leaf', 'Foliar Fertilizer', []), manufacturer: 'Maker A', tier2_price: 0 },
      { ...product('Mix', 'Liquid Fertilizer', []), manufacturer: 'Maker B', tier2_price: null },
    ];
    const props = { onClose: vi.fn(), products, onPick: vi.fn(), keepOpen: false, onKeepOpenChange: vi.fn(), showTier2: true };
    const { rerender } = render(<ProductPickerModal open {...props} />);
    fireEvent.change(screen.getByLabelText('Search products'), { target: { value: 'maker' } });
    expect(screen.getByText('Tier 2 $0.00')).toBeVisible();
    expect(screen.getByText('Tier 2 —')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Foliar Fertilizer' }));
    expect(screen.queryByText('Mix')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Liquid Fertilizer' }));
    expect(screen.queryByText('Leaf')).toBeNull();
    const list = screen.getByText('Mix').closest('button')!.parentElement!;
    fireEvent.scroll(list, { target: { scrollTop: 185 } });
    fireEvent.click(screen.getByText('Mix'));
    rerender(<ProductPickerModal open={false} {...props} />);
    rerender(<ProductPickerModal open {...props} />);
    expect(screen.getByLabelText('Search products')).toHaveValue('maker');
    expect(screen.getByText('Mix').closest('button')!.parentElement!.scrollTop).toBe(185);
    fireEvent.click(screen.getByRole('button', { name: 'Fertilizer' }));
    fireEvent.click(screen.getByRole('button', { name: /Manufacturer/i }));
    fireEvent.click(await screen.findByRole('option', { name: 'Maker A' }));
    expect(screen.getByText('Leaf')).toBeVisible();
    expect(screen.queryByText('Mix')).toBeNull();
  });

  it('narrows by a product timing tag, offering only timings some product carries (Mason 2026-12-15)', async () => {
    const onPick = vi.fn();
    render(<ProductPickerModal open onClose={vi.fn()} products={products} onPick={onPick} keepOpen={false} onKeepOpenChange={vi.fn()} />);
    const timing = await screen.findByRole('group', { name: 'Product timing' });
    expect(within(timing).getAllByRole('button').map((b) => b.textContent)).toEqual(['Any', 'Pre-Emerge Soybean', 'Post-Emerge Corn']);
    fireEvent.click(within(timing).getByRole('button', { name: 'Pre-Emerge Soybean' }));
    expect(screen.queryByText('Corn Post')).not.toBeInTheDocument();
    expect(screen.queryByText('Fungi')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Soy Pre'));
    expect(onPick).toHaveBeenCalledWith(products[0]);
  });

  it('combines category and timing and says what narrowed an empty list', async () => {
    render(<ProductPickerModal open onClose={vi.fn()} products={products} onPick={vi.fn()} keepOpen={false} onKeepOpenChange={vi.fn()} />);
    fireEvent.click(within(await screen.findByRole('group', { name: 'Product timing' })).getByRole('button', { name: 'Post-Emerge Corn' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Product category' })).getByRole('button', { name: 'Fungicide' }));
    expect(screen.getByText('No products found in Fungicide · Post-Emerge Corn. Try All and Any timing.')).toBeInTheDocument();
  });

  it('T1.6: a footer and a polite status line show only when passed', () => {
    const props = { onClose: vi.fn(), products, onPick: vi.fn(), keepOpen: true, onKeepOpenChange: vi.fn() };
    const { rerender } = render(<ProductPickerModal open {...props} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.querySelector('[data-modal-footer]')).toBeNull();
    rerender(<ProductPickerModal open {...props} status="Idle help" footer={<button type="button">Done</button>} />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Idle help');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status.tagName).toBe('P');
    expect(document.querySelector('[data-modal-footer]')).toContainElement(screen.getByRole('button', { name: 'Done' }));
  });

  it('T1.6: Keep open keeps its full name; phones see the short label', () => {
    render(<ProductPickerModal open onClose={vi.fn()} products={products} onPick={vi.fn()} keepOpen onKeepOpenChange={vi.fn()} />);
    const box = screen.getByRole('checkbox', { name: 'Keep open to add several' });
    expect(box.closest('label')).toHaveTextContent('Keep open to add several');
    expect(screen.getByText('to add several', { exact: false }).className).toContain('max-md:hidden');
  });
});
