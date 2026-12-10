import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { Product } from '../../types';
import AddCropProgramDialog from './AddCropProgramDialog';

afterEach(cleanup);

const product: Product = {
  id: 'spray', product_name: 'Current product', is_active: true,
  sku: null, category: null, use_timings: [], vendor: null, manufacturer: null,
  container_size: null, container_unit: null, container_type: null,
  epa_registration: null, is_rup: false, signal_word: null, rei_hours: null, phi_days: null,
  product_form: 'liquid', inventory_unit: 'Gal', unit_size: '2.5 Gal',
  current_cost: 2.33, tier1_price: 7.25, tier2_price: 10, tier3_price: null, pricing_version: 1,
  tier1_price_per_acre: null, tier2_price_per_acre: null, tier3_price_per_acre: null,
  suggested_rate: null, rate_per_acre: 16, rate_unit: 'fl oz',
  max_label_rate: null, max_label_rate_unit: null,
  notes: null, quoting_notes: 'Quote note', internal_notes: null, created_at: '', updated_at: '',
};
const row = { product_id: product.id, product_name: 'Old product', rate: 32, rate_unit: 'fl oz', section_name: 'Pre-Emerge', notes: 'Staff note here' };
const program = {
  id: 'same-id', name: 'Corn program', crop_type: 'Corn', season: '2027', is_active: true, items: [row],
};
type Props = ComponentProps<typeof AddCropProgramDialog>;
const base: Omit<Props, 'onConfirm' | 'onClose'> = {
  open: true, quoteId: 'new-quote-instance', canEdit: true, customerId: 'grower', tier: 1, tierApplied: true,
  products: [product], conversions: [
    { id: 'gal', unit: 'Gal', factor_oz: 128, unit_type: 'liquid', notes: null },
    { id: 'fl-oz', unit: 'fl oz', factor_oz: 1, unit_type: 'liquid', notes: null },
  ],
  productsLoadFailed: false, referenceDataReady: true, saving: false, currentSections: [],
  programsRead: { status: 'loaded', settingValue: JSON.stringify([program]) },
};

function openDialog(overrides?: Partial<Props>) {
  const onConfirm = vi.fn<Props['onConfirm']>(() => true);
  const onClose = vi.fn();
  const props = { ...base, onConfirm, onClose, ...overrides };
  const { rerender } = render(<AddCropProgramDialog {...props} />);
  return {
    update: (overrides: Partial<Props>) => rerender(<AddCropProgramDialog {...props} {...overrides} />),
    onConfirm,
    onClose,
  };
}

const confirmButton = () => screen.getByRole('button', { name: 'Confirm' });
const acresBox = () => screen.getByRole('spinbutton', { name: 'Acres (optional)' });
const pick = (name = 'Corn program') => {
  fireEvent.click(screen.getByRole('button', { name: /Crop program/ }));
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: new RegExp(name) }));
};

describe('AddCropProgramDialog', () => {
  it('shows loading, read failure and Retry, unreadable data, and no saved programs distinctly', () => {
    const retry = vi.fn();
    const { update } = openDialog({ programsRead: { status: 'loading' } });
    expect(screen.getByRole('status')).toHaveTextContent('Loading saved programs');
    expect(screen.queryByText('No saved crop programs')).not.toBeInTheDocument();
    update({ programsRead: { status: 'failed', retry } });
    expect(screen.getByText('Saved programs could not be loaded')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledOnce();
    update({ programsRead: { status: 'loaded', settingValue: 'broken' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Saved programs could not be read. Ask an admin to check Crop Programs.');
    update({ programsRead: { status: 'loaded', settingValue: null } });
    expect(screen.getByText('No saved crop programs')).toBeVisible();
    expect(confirmButton()).toBeDisabled();
  });

  it('selects duplicate IDs by position and shows current names, package, rate, price and staff notes', () => {
    openDialog({ programsRead: { status: 'loaded', settingValue: JSON.stringify([
      program,
      null,
      { ...program, name: 'Other program', items: [{ ...row, rate: 64 }] },
      { ...program, name: 'Inactive program', is_active: false },
    ]) } });
    expect(screen.getByText('Program row 2 could not be read')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Crop program/ }));
    const list = within(screen.getByRole('listbox'));
    expect(list.getAllByText('Corn · 2027')).toHaveLength(2);
    expect(list.queryByText('Inactive program')).not.toBeInTheDocument();
    fireEvent.click(list.getByRole('option', { name: /Other program/ }));
    expect(screen.getByRole('heading', { name: 'Pre-Emerge' })).toBeVisible();
    expect(screen.getByText('Current product')).toBeVisible();
    expect(screen.getByText('2.5 Gal')).toBeVisible();
    expect(screen.getByText('64 fl oz/acre · $7.25/Gal')).toBeVisible();
    expect(screen.getByText('Add acres')).toBeVisible();
    expect(screen.getByText('(staff note, not printed)')).toBeVisible();
    expect(screen.queryByText(/\$2.33|net margin|Old product/)).not.toBeInTheDocument();
    fireEvent.change(acresBox(), { target: { value: '80' } });
    expect(screen.getByText('$290.00')).toBeVisible();
  });

  it.each([
    [{ customerId: null }, 'Choose a customer first'],
    [{ tierApplied: false }, "Loading this customer's prices"],
    [{ referenceDataReady: false, products: [] }, 'Products are still loading'],
    [{ productsLoadFailed: true, products: [] }, 'Products could not be loaded. Reload the page.'],
    [{ products: [] }, 'No active products to add'],
    [{ saving: true }, 'Wait for the save to finish'],
  ] satisfies [Partial<Props>, string][])('guards Confirm with %j', (overrides, message) => {
    const { onConfirm } = openDialog(overrides);
    pick();
    expect(screen.getByText(message)).toBeVisible();
    expect(confirmButton()).toBeDisabled();
    expect(screen.queryByText(/Product no longer active or not found/)).not.toBeInTheDocument();
    fireEvent.keyDown(acresBox(), { key: 'Enter' });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('blocks invalid acres and accepts blank acres without prefilling the line', () => {
    const { onConfirm } = openDialog();
    pick();
    fireEvent.change(acresBox(), { target: { value: '-1' } });
    expect(screen.getByText('Enter acres as a number of 0 or more.')).toBeVisible();
    expect(confirmButton()).toBeDisabled();
    fireEvent.change(acresBox(), { target: { value: '' } });
    fireEvent.click(confirmButton());
    const [result] = onConfirm.mock.calls[0];
    expect(result.quoteId).toBe(base.quoteId);
    const [line] = result.sections[0].items;
    expect(line).toMatchObject({ acres: null, total_units_needed: 0, total_price: 0 });
    expect(line).not.toHaveProperty('acres_source');
  });

  it('lists every skip and never confirms an all-skipped program', () => {
    const { onConfirm } = openDialog({
      programsRead: { status: 'loaded', settingValue: JSON.stringify([{ ...program, items: [
        ...Array.from({ length: 4 }, (_, index) => ({ ...row, product_id: `missing-${index}`, product_name: `Old product ${index}`, rate_unit: 'oz' })),
        { ...row, product_id: 'missing-4', product_name: 'Old product 4', rate_unit: 'Dry oz' },
      ] }]) },
    });
    pick();
    expect(screen.getAllByText(/Product no longer active or not found: Old product/)).toHaveLength(5);
    expect(confirmButton()).toBeDisabled();
    fireEvent.click(confirmButton());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('rechecks the reviewed version and rejects an Enter plus a queued click on that version', () => {
    const { update, onConfirm } = openDialog();
    pick();
    fireEvent.change(acresBox(), { target: { value: '80' } });
    expect(screen.getByText('$145.00')).toBeVisible();
    const oldVersion = screen.getByText('$145.00').closest('[data-preview-version]')?.getAttribute('data-preview-version');
    update({ products: [{ ...product, tier1_price: 8 }] });
    const oldButton = confirmButton();
    act(() => {
      fireEvent.keyDown(acresBox(), { key: 'Enter' });
      fireEvent.click(oldButton);
    });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText('Prices or products changed. Check and confirm again.')).toBeVisible();
    expect(screen.getByText('$160.00').closest('[data-preview-version]')).not.toHaveAttribute('data-preview-version', oldVersion);
    fireEvent.click(confirmButton());
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onConfirm.mock.calls[0][0].sections[0].items[0]).toMatchObject({ total_price: 160, acres_source: 'typed' });
  });

  it('clears acres and refreshes the preview when the customer changes', () => {
    const { update, onConfirm } = openDialog();
    pick();
    fireEvent.change(acresBox(), { target: { value: '80' } });
    update({ customerId: 'other', tier: 2 });
    expect(acresBox()).toHaveValue(null);
    expect(screen.getByText('32 fl oz/acre · $10.00/Gal')).toBeVisible();
    expect(screen.getByText('Prices or products changed. Check and confirm again.')).toBeVisible();
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(acresBox(), { target: { value: '10' } });
    fireEvent.click(confirmButton());
    expect(onConfirm.mock.calls[0][0].sections[0].items[0]).toMatchObject({ acres: 10, total_price: 25 });
  });

  it('shows the new skip when a product becomes inactive before Confirm', () => {
    const { update, onConfirm } = openDialog();
    pick();
    update({ products: [{ ...product, is_active: false }, { ...product, id: 'still-active' }] });
    fireEvent.click(confirmButton());
    expect(screen.getByText(/Row 1 · Product no longer active or not found: Old product/)).toBeVisible();
    expect(confirmButton()).toBeDisabled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('allows retry after a refused append and only one successful append per opening', () => {
    const { update, onConfirm, onClose } = openDialog();
    onConfirm.mockReturnValueOnce(false);
    pick();
    fireEvent.click(confirmButton());
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      fireEvent.keyDown(acresBox(), { key: 'Enter' });
      fireEvent.click(confirmButton());
    });
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledOnce();
    update({ open: false });
    update({ open: true });
    pick();
    fireEvent.click(confirmButton());
    expect(onConfirm).toHaveBeenCalledTimes(3);
  });

  it.each([{ quoteId: 'another-quote' }, { canEdit: false }])('closes and invalidates queued Confirm on %j', (change) => {
    const { update, onConfirm, onClose } = openDialog();
    pick();
    const oldButton = confirmButton();
    update(change);
    fireEvent.click(oldButton);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    update({});
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
