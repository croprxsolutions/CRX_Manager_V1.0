import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockPreview, mockCommit, mockToast } = vi.hoisted(() => ({ mockPreview: vi.fn(), mockCommit: vi.fn(), mockToast: vi.fn() }));
vi.mock('../../lib/productParents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/productParents')>()),
  previewParentRateCutover: mockPreview,
  commitParentRateCutover: mockCommit,
  loadOpenWork: vi.fn().mockResolvedValue([]),
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));

import ParentRateCutoverModal from './ParentRateCutoverModal';
import type { ProductParent } from '../../lib/productParents';

const parent = {
  id: 'par1', name: 'Smart Test', product_form: 'dry', rate_per_acre: '1.8', rate_unit: 'Dry oz', suggested_rate: '1.8 oz',
  parent_version: 4, is_active: true, sizes: [{ product_id: 's1', product_name: 'Smart Test 10 lb' }],
} as unknown as ProductParent;
const prices = (t1: number) => ({ tier1_price_per_acre: t1, tier2_price_per_acre: null, tier3_price_per_acre: null });
const eligible = {
  parent_id: 'par1', direction: 'promote', eligible: true, name: 'Smart Test', rate_source: 'legacy', changes: true,
  current: { rate_per_acre: '1.8', rate_unit: 'Dry oz' },
  target: { rate_per_acre: '1.8', rate_unit: 'Lb', suggested_rate: '1.8 Lb/acre' },
  expected: { parent_version: 4, sizes: [{ product_id: 's1', product_name: 'Smart Test 10 lb', rate_per_acre: '1.8', rate_unit: 'Dry oz',
    suggested_rate: '1.8 oz', prices: prices(35.37), before_prices: prices(2.21) }] },
};
const open = (rateSource: 'legacy' | 'approved' = 'legacy', onSaved = vi.fn()) => {
  render(<ParentRateCutoverModal parent={parent} profileId="u1" rateSource={rateSource} onClose={vi.fn()} onSaved={onSaved} />);
  return onSaved;
};

beforeEach(() => { mockPreview.mockReset(); mockCommit.mockReset(); mockToast.mockReset(); });

describe('RT-4a rate cut-over modal', () => {
  it('previews old and new per size, needs a reason, then commits the preview unchanged', async () => {
    mockPreview.mockResolvedValue(eligible);
    mockCommit.mockResolvedValue({ parent_id: 'par1', direction: 'promote', rate_source: 'approved' });
    const onSaved = open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByTestId('rate-cutover-table');
    expect(mockPreview).toHaveBeenCalledWith('par1', 'promote', '');
    expect(screen.getByText('1.8 Lb')).toBeInTheDocument();
    expect(screen.getByText('1.8 Lb/acre')).toBeInTheDocument();
    expect(screen.getByText('$35.37')).toBeInTheDocument();
    expect(screen.getByText(/\$2\.21/)).toBeInTheDocument();
    const go = screen.getByRole('button', { name: 'Switch to approved rate' });
    expect(go).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Reason (required)'), { target: { value: ' pilot ' } });
    fireEvent.click(go);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mockCommit).toHaveBeenCalledWith(eligible, 'pilot', expect.any(String));
  });

  it('shows a refusal in the server\'s words and offers no switch', async () => {
    mockPreview.mockResolvedValue({ parent_id: 'par1', direction: 'promote', eligible: false,
      refusal: 'PRODUCT_PARENT_CUTOVER_LOCK_OFF: turn the rate lock on first' });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Can't switch. Turn the rate lock on first");
    expect(screen.queryByRole('button', { name: 'Switch to approved rate' })).toBeNull();
  });

  it('over the label maximum: asks for an over-label reason, previews with it, and switches with it (#2379)', async () => {
    const above = { ...eligible, over_label_reason: 'trial plot', label_check: { status: 'above',
      above: [{ epa_registration: '100-1', max_label_rate: '32', max_label_rate_unit: 'fl oz/acre' }] } };
    mockPreview
      .mockResolvedValueOnce({ parent_id: 'par1', direction: 'promote', eligible: false,
        refusal: 'PRODUCT_PARENT_CUTOVER_OVER_LABEL: the approved rate is above the current label maximum; type an over-label reason to switch' })
      .mockResolvedValueOnce(above);
    mockCommit.mockResolvedValue({ parent_id: 'par1', direction: 'promote', rate_source: 'approved' });
    const onSaved = open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('type an over-label reason');
    const box = screen.getByLabelText(/Over-label reason/);
    fireEvent.change(box, { target: { value: ' trial plot ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByTestId('rate-cutover-table');
    expect(mockPreview).toHaveBeenLastCalledWith('par1', 'promote', ' trial plot ');
    // The maximum the reason overrides is on screen before the switch (Sol HIGH 2).
    expect(screen.getByTestId('rate-cutover-label-max')).toHaveTextContent('Above the label maximum: EPA 100-1 allows 32 fl oz/acre.');
    // Editing the reason after the preview retires it: preview again with the new text.
    fireEvent.change(box, { target: { value: 'other' } });
    expect(screen.queryByRole('button', { name: 'Switch to approved rate' })).toBeNull();
    fireEvent.change(box, { target: { value: 'trial plot' } });
    fireEvent.change(screen.getByLabelText('Reason (required)'), { target: { value: 'pilot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to approved rate' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mockCommit).toHaveBeenCalledWith(above, 'pilot', expect.any(String));
  });

  it('shows a size maximum and counts the trimmed reason in Unicode code points', async () => {
    const limit = `a${'🌱'.repeat(499)}`;
    mockPreview
      .mockResolvedValueOnce({ parent_id: 'par1', direction: 'promote', eligible: false,
        refusal: 'PRODUCT_PARENT_CUTOVER_OVER_LABEL: type an over-label reason to switch' })
      .mockResolvedValueOnce({ ...eligible, over_label_reason: limit, label_check: { status: 'above',
        above: [{ product_name: 'Smart Test 10 lb', max_label_rate: '1', max_label_rate_unit: 'Lb/acre' }] } });
    open();
    const previewButton = screen.getByRole('button', { name: 'Preview' });
    fireEvent.click(previewButton);
    const box = await screen.findByLabelText(/Over-label reason/);
    expect(box).not.toHaveAttribute('maxLength');
    fireEvent.change(box, { target: { value: `${limit}b` } });
    expect(previewButton).toBeDisabled();
    expect(screen.getByText('Keep the reason to 500 characters.')).toBeInTheDocument();

    fireEvent.change(box, { target: { value: `\u200b${limit}\u200d` } });
    expect(previewButton).toBeEnabled();
    fireEvent.click(previewButton);
    expect(await screen.findByTestId('rate-cutover-label-max'))
      .toHaveTextContent('Above the label maximum: Product size Smart Test 10 lb allows 1 Lb/acre.');
    fireEvent.change(screen.getByLabelText('Reason (required)'), { target: { value: 'pilot' } });
    expect(screen.getByRole('button', { name: 'Switch to approved rate' })).toBeEnabled();
  });

  it('shows the label maximum exactly as the server sent it, unrounded (Sol r2 MED)', async () => {
    mockPreview
      .mockResolvedValueOnce({ parent_id: 'par1', direction: 'promote', eligible: false,
        refusal: 'PRODUCT_PARENT_CUTOVER_OVER_LABEL: the approved rate is above the current label maximum; type an over-label reason to switch' })
      .mockResolvedValueOnce({ ...eligible, over_label_reason: 'trial', label_check: { status: 'above',
        above: [{ epa_registration: '100-1', max_label_rate: '39.999999999999999999', max_label_rate_unit: 'fl oz/acre' }] } });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.change(await screen.findByLabelText(/Over-label reason/), { target: { value: 'trial' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByTestId('rate-cutover-label-max'))
      .toHaveTextContent('Above the label maximum: EPA 100-1 allows 39.999999999999999999 fl oz/acre.');
  });

  it('asks for a reason and names a size whose label maximum cannot be compared (Mason 2026-12-06)', async () => {
    mockPreview
      .mockResolvedValueOnce({ parent_id: 'par1', direction: 'promote', eligible: false,
        refusal: 'PRODUCT_PARENT_CUTOVER_OVER_LABEL: the label maximum on product size "Smart Test 50 lb" (0.05 ton/acre) cannot be compared with the approved rate of "Smart Test"; fix its unit in Product Setup or type an over-label reason to switch' })
      .mockResolvedValueOnce({ ...eligible, over_label_reason: 'checked label', label_check: { status: 'above',
        above: [{ product_name: 'Smart Test 50 lb', max_label_rate: '0.05', max_label_rate_unit: 'ton/acre', why: 'max_unit_not_comparable' }] } });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('product size "Smart Test 50 lb"');
    fireEvent.change(screen.getByLabelText(/Over-label reason/), { target: { value: 'checked label' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByTestId('rate-cutover-label-max'))
      .toHaveTextContent('Above the label maximum: Product size Smart Test 50 lb allows 0.05 ton/acre (this unit cannot be compared with the rate).');
  });

  it('a rate to re-approve is shown as the refusal, with no reason box (#1813)', async () => {
    mockPreview.mockResolvedValue({ parent_id: 'par1', direction: 'promote', eligible: false,
      refusal: 'PRODUCT_PARENT_CUTOVER_REAPPROVE: the form or rate basis of "Smart Test" changed since its rate was approved (label per_100_gal: basis not confirmed); re-approve this rate in Rate Review' });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('re-approve this rate in Rate Review');
    expect(screen.queryByLabelText(/Over-label reason/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Switch to approved rate' })).toBeNull();
  });

  it('switches back with restore when the group is on its approved rate', async () => {
    const restore = { ...eligible, direction: 'restore', rate_source: 'approved',
      target: { rate_per_acre: null, rate_unit: 'Dry oz', suggested_rate: null } };
    mockPreview.mockResolvedValue(restore);
    mockCommit.mockResolvedValue({ parent_id: 'par1', direction: 'restore', rate_source: 'legacy' });
    const onSaved = open('approved');
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const back = await screen.findByRole('button', { name: 'Switch back to old rate' });
    expect(mockPreview).toHaveBeenCalledWith('par1', 'restore', '');
    expect(screen.getByText('none (Dry oz)')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Reason (required)'), { target: { value: 'undo pilot' } });
    fireEvent.click(back);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mockCommit).toHaveBeenCalledWith(restore, 'undo pilot', expect.any(String));
  });

  it('retries a lost reply with the same key, and a stale refusal asks for a new preview', async () => {
    mockPreview.mockResolvedValue(eligible);
    mockCommit.mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockRejectedValueOnce(new Error('PRODUCT_PARENT_CUTOVER_STALE: "Smart Test" changed since the preview; preview again'));
    const onSaved = open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.change(await screen.findByLabelText('Reason (required)'), { target: { value: 'pilot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to approved rate' }));
    await waitFor(() => expect(mockCommit).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Switch to approved rate' }));
    await waitFor(() => expect(mockCommit).toHaveBeenCalledTimes(2));
    expect(mockCommit.mock.calls[1][2]).toBe(mockCommit.mock.calls[0][2]);
    expect(await screen.findByRole('button', { name: 'Preview' })).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('a switch that changes no rate shows the saved prices staying, not a recomputed price', async () => {
    mockPreview.mockResolvedValue({ ...eligible, direction: 'restore', changes: false,
      target: { rate_per_acre: '1.8', rate_unit: 'Dry oz', suggested_rate: '1.8 oz' } });
    open('approved');
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByTestId('rate-cutover-table');
    expect(screen.queryByText('$35.37')).toBeNull();
    expect(screen.getByTestId('rate-cutover-table').querySelectorAll('tbody td')[3]).toHaveTextContent('$2.21 → $2.21');
  });

  it('a database refusal on Switch retires the preview', async () => {
    mockPreview.mockResolvedValue(eligible);
    mockCommit.mockRejectedValue(new Error('PRODUCT_PARENT_CUTOVER_LOCK_OFF: turn the rate lock on first'));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.change(await screen.findByLabelText('Reason (required)'), { target: { value: 'pilot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to approved rate' }));
    expect(await screen.findByRole('button', { name: 'Preview' })).toBeInTheDocument();
    expect(mockToast).toHaveBeenCalledWith('error', 'Nothing was saved. Turn the rate lock on first');
  });

  it('reloads when another admin already switched the group', async () => {
    mockPreview.mockResolvedValue(eligible);
    mockCommit.mockRejectedValue(new Error('PRODUCT_PARENT_CUTOVER_ALREADY_APPROVED: "Smart Test" already uses its approved rate'));
    const onSaved = open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.change(await screen.findByLabelText('Reason (required)'), { target: { value: 'pilot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to approved rate' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mockToast).toHaveBeenCalledWith('info', '"Smart Test" already uses its approved rate; page reloaded');
    expect(mockToast).not.toHaveBeenCalledWith('error', expect.anything());
  });

  it('keeps Switch off when an old price shown is not an exact amount', async () => {
    mockPreview.mockResolvedValue({ ...eligible, expected: { ...eligible.expected,
      sizes: [{ ...eligible.expected.sizes[0], before_prices: prices(2.215) }] } });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.change(await screen.findByLabelText('Reason (required)'), { target: { value: 'pilot' } });
    expect(screen.getByRole('button', { name: 'Switch to approved rate' })).toBeDisabled();
  });

  it('shows the database refusing old values that could not be switched back', async () => {
    mockPreview.mockResolvedValue({ parent_id: 'par1', direction: 'promote', eligible: false,
      refusal: 'PRODUCT_PARENT_CUTOVER_NOT_RESTORABLE: "Smart Test" cannot switch: its old unit "fl oz" would not be accepted back on Smart Test 10 lb, so it could not be switched back; correct its rates first' });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('its old unit "fl oz" would not be accepted back');
    expect(screen.queryByRole('button', { name: 'Switch to approved rate' })).toBeNull();
  });

  it('a preview held for one group is not sent for another', async () => {
    mockPreview.mockResolvedValue(eligible);
    const { rerender } = render(<ParentRateCutoverModal parent={parent} profileId="u1" rateSource="legacy" onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByTestId('rate-cutover-table');
    rerender(<ParentRateCutoverModal parent={{ ...parent, id: 'par2' }} profileId="u1" rateSource="legacy" onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByTestId('rate-cutover-table')).toBeNull();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeInTheDocument();
    rerender(<ParentRateCutoverModal parent={parent} profileId="u1" rateSource="approved" onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByTestId('rate-cutover-table')).toBeNull();
    expect(mockCommit).not.toHaveBeenCalled();
  });

  it('a preview refused because the group was already switched reloads the page', async () => {
    mockPreview.mockResolvedValue({ parent_id: 'par1', direction: 'promote', eligible: false,
      refusal: 'PRODUCT_PARENT_CUTOVER_ALREADY_APPROVED: "Smart Test" already uses its approved rate' });
    const onSaved = open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('a switch that changes no rate says so in the success message', async () => {
    mockPreview.mockResolvedValue({ ...eligible, changes: false });
    mockCommit.mockResolvedValue({ parent_id: 'par1', direction: 'promote', rate_source: 'approved' });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.change(await screen.findByLabelText('Reason (required)'), { target: { value: 'pilot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to approved rate' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Smart Test now uses its approved rate on all 1 size(s); rate and prices unchanged'));
  });
});
