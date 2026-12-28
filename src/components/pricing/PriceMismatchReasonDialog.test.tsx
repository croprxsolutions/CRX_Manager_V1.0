import { useState, type ComponentProps } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PriceMismatchReasonDialog, { type MismatchLine } from './PriceMismatchReasonDialog';

const CLET: MismatchLine = { key: 'k1', productName: 'Clethodim 2EC', chargedCents: 725, quotedCents: 850, quoteNumber: 'Q-1042', unit: 'gal' };
const ATRA: MismatchLine = { key: 'k2', productName: 'Atrazine 4L', chargedCents: 545, quotedCents: 520, quoteNumber: 'Q-1042', unit: 'gal' };
const MESO: MismatchLine = { key: 'k3', productName: 'Mesotrione 4SC', chargedCents: 4800, quotedCents: 4590, quoteNumber: 'Q-1077', unit: 'gal' };

type HostProps = Omit<ComponentProps<typeof PriceMismatchReasonDialog>, 'reasons' | 'onReasonChange'>;
/** The page's hook owns the typed reasons; this stands in for it. */
function Dialog(props: HostProps) {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  return <PriceMismatchReasonDialog {...props} reasons={reasons} onReasonChange={(k, v) => setReasons((r) => ({ ...r, [k]: v }))} />;
}

function renderDialog(lines: MismatchLine[], onSave = vi.fn(), onBack = vi.fn()) {
  render(<Dialog open lines={lines} onSave={onSave} onBack={onBack} />);
  return { onSave, onBack };
}

const flushFocus = () => act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });

describe('PriceMismatchReasonDialog', () => {
  it('names the count in the title, singular and plural', () => {
    renderDialog([CLET]);
    expect(screen.getByRole('heading', { name: '1 price differs from the quote' })).toBeInTheDocument();
  });

  it('lists each line with its prices and an optional one-line reason', () => {
    renderDialog([CLET, ATRA]);
    expect(screen.getByRole('heading', { name: '2 prices differ from the quote' })).toBeInTheDocument();
    expect(screen.getByText('The order saves either way. A short reason helps the office see why; it shows on the Price mismatches report.')).toBeInTheDocument();
    expect(screen.getByText('$7.25 vs quoted $8.50 on Q-1042 (\u2212$1.25/gal)')).toBeInTheDocument();
    expect(screen.getByText('$5.45 vs quoted $5.20 on Q-1042 (+$0.25/gal)')).toBeInTheDocument();
    const field = screen.getByRole('textbox', { name: 'Reason for Clethodim 2EC price' });
    expect(field).toHaveAttribute('placeholder', 'For example: matched a competitor');
    expect(field).not.toBeRequired();
    expect(screen.getAllByText('(one line, optional)')).toHaveLength(2);
  });

  it('the blank-reasons line names one or several blank lines and goes when all are filled', () => {
    renderDialog([CLET, ATRA, MESO]);
    const note = document.getElementById(screen.getByRole('textbox', { name: 'Reason for Clethodim 2EC price' }).getAttribute('aria-describedby')!)!;
    expect(note).toHaveAttribute('aria-live', 'polite');
    expect(note).toHaveTextContent('Clethodim 2EC, Atrazine 4L, Mesotrione 4SC are blank: shows as \u201cNo reason given\u201d on the report.');
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason for Clethodim 2EC price' }), { target: { value: 'Matched co-op price for this grower' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason for Mesotrione 4SC price' }), { target: { value: 'Quote was before the Dec price rise' } });
    expect(note).toHaveTextContent('Atrazine 4L is blank: shows as \u201cNo reason given\u201d on the report.');
    // Only characters nobody can see: the database keeps no such reason, so the line still counts as blank.
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason for Atrazine 4L price' }), { target: { value: '\u200b' } });
    expect(note).toHaveTextContent('Atrazine 4L is blank: shows as \u201cNo reason given\u201d on the report.');
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason for Atrazine 4L price' }), { target: { value: 'x' } });
    expect(note).toHaveTextContent(/^$/);
  });

  it('focus starts on the first empty reason, then the reasons, Back, Save; typed reasons survive Back', async () => {
    function Host() {
      const [open, setOpen] = useState(true);
      return (<>
        <button type="button" onClick={() => setOpen(true)}>Create Order</button>
        <Dialog open={open} lines={[CLET, ATRA]} onSave={() => {}} onBack={() => setOpen(false)} />
      </>);
    }
    render(<Host />);
    await flushFocus();
    expect(screen.getByRole('textbox', { name: 'Reason for Clethodim 2EC price' })).toHaveFocus();
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason for Clethodim 2EC price' }), { target: { value: 'Matched co-op price for this grower' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to the order' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create Order' }));
    await flushFocus();
    expect(screen.getByRole('textbox', { name: 'Reason for Clethodim 2EC price' })).toHaveValue('Matched co-op price for this grower');
    expect(screen.getByRole('textbox', { name: 'Reason for Atrazine 4L price' })).toHaveFocus();
    const order = [...document.querySelectorAll('[role="alertdialog"] input, [role="alertdialog"] button')].map((el) => el.getAttribute('aria-label') ?? el.textContent);
    expect(order).toEqual(['Reason for Clethodim 2EC price', 'Reason for Atrazine 4L price', 'Back to the order', 'Save order']);
  });

  it('typing goes to the page by line; Save runs the save; Back and Esc close without saving', () => {
    const onReasonChange = vi.fn();
    const onSave = vi.fn();
    const onBack = vi.fn();
    render(<PriceMismatchReasonDialog open lines={[CLET, ATRA]} reasons={{ k2: 'Kept from the last try' }} onReasonChange={onReasonChange} onSave={onSave} onBack={onBack} />);
    expect(screen.getByRole('textbox', { name: 'Reason for Atrazine 4L price' })).toHaveValue('Kept from the last try');
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason for Clethodim 2EC price' }), { target: { value: 'Matched co-op price' } });
    expect(onReasonChange).toHaveBeenCalledWith('k1', 'Matched co-op price');
    fireEvent.click(screen.getByRole('button', { name: 'Save order' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Back to the order' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onBack).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('M5: an 18px title, a list that scrolls on its own in an 85% sheet, no empty bordered line, the page\'s save label', () => {
    render(<Dialog open lines={[CLET]} saveLabel="Save changes" onSave={() => {}} onBack={() => {}} />);
    expect(screen.getByRole('heading', { name: '1 price differs from the quote' })).toHaveClass('text-lg', 'font-semibold');
    expect(screen.getByRole('list')).toHaveClass('overflow-y-auto');
    expect(document.querySelector('[data-modal-panel]')).toHaveClass('max-h-[85dvh]');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason for Clethodim 2EC price' }), { target: { value: 'x' } });
    const note = document.getElementById(screen.getByRole('textbox', { name: 'Reason for Clethodim 2EC price' }).getAttribute('aria-describedby')!)!;
    expect(note).not.toHaveClass('border-t');
  });
});
