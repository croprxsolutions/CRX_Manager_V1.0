/**
 * PrintOrderDialog.test.tsx — Print with options (T1.5): Document switch, the Manufacturer chip for this
 * print only, live preview, Download, and closing back to the Print button.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useState } from 'react';

const pdf = vi.hoisted(() => ({
  generateSummary: vi.fn(),
  downloadSummary: vi.fn(),
  generatePick: vi.fn(),
  downloadPick: vi.fn(),
}));
vi.mock('../../lib/orderSummaryPdf', () => ({ generateOrderSummaryPdf: pdf.generateSummary, downloadOrderSummaryPdf: pdf.downloadSummary }));
vi.mock('../../lib/orderPickListPdf', () => ({ generatePickListPdf: pdf.generatePick, downloadPickListPdf: pdf.downloadPick }));
// Each mount gets its own number, so a test can tell a fresh preview from one that kept the last PDF's pages.
const mounts = vi.hoisted(() => ({ n: 0 }));
vi.mock('../quotes/PdfPagePreview', async () => {
  const { useState } = await import('react');
  return {
    default: function MockPreview({ title }: { title: string }) {
      const [mount] = useState(() => ++mounts.n);
      return <div data-testid="pdf-preview" data-mount={mount}>{title}</div>;
    },
  };
});
const toast = vi.hoisted(() => vi.fn());
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
// The dialog never writes Settings: any database call fails this test.
const dbFrom = vi.hoisted(() => vi.fn());
vi.mock('../../lib/db', () => ({ supabase: { from: dbFrom, rpc: dbFrom } }));

import PrintOrderDialog from './PrintOrderDialog';

const SUMMARY = { order_number: 'ORD-2210', items: [] } as never;
const PICK = { order_number: 'ORD-2210', items: [] } as never;
const fakeDoc = { output: () => new Blob(['%PDF']) };

function Harness({ defaultOn = true, getSummaryData = () => Promise.resolve(SUMMARY), getPickListData = () => Promise.resolve(PICK) }: { defaultOn?: boolean; getSummaryData?: (withManufacturer: boolean) => Promise<never>; getPickListData?: (withManufacturer: boolean) => Promise<never> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Print</button>
      <PrintOrderDialog
        open={open}
        onClose={() => setOpen(false)}
        orderNumber="ORD-2210"
        subtitle="ZZ Test Farms (fake) · 6 products"
        defaultShowManufacturer={defaultOn}
        getSummaryData={getSummaryData}
        getPickListData={getPickListData}
      />
    </>
  );
}

function openDialog(defaultOn = true, getSummaryData?: (withManufacturer: boolean) => Promise<never>) {
  render(<Harness defaultOn={defaultOn} getSummaryData={getSummaryData} />);
  const print = screen.getByRole('button', { name: 'Print' });
  print.focus();
  fireEvent.click(print);
  return print;
}

const chip = () => screen.getByRole('button', { name: /^Manufacturer/ });

describe('PrintOrderDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pdf.generateSummary.mockResolvedValue(fakeDoc);
    pdf.generatePick.mockResolvedValue(fakeDoc);
    pdf.downloadSummary.mockResolvedValue(undefined);
    pdf.downloadPick.mockResolvedValue(undefined);
  });

  it('opens titled for the order, with the chip at the Settings value (on)', async () => {
    openDialog(true);
    expect(screen.getByRole('dialog', { name: 'Print ORD-2210' })).toBeInTheDocument();
    expect(screen.getByText('ZZ Test Farms (fake) · 6 products')).toBeInTheDocument();
    expect(chip()).toHaveAttribute('aria-pressed', 'true');
    expect(chip()).toHaveTextContent('Manufacturer · printing');
    expect(screen.getByRole('radio', { name: 'Order summary' })).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(pdf.generateSummary).toHaveBeenCalledWith(SUMMARY, { showManufacturer: true }));
    expect(await screen.findByTestId('pdf-preview')).toBeInTheDocument();
  });

  it('opens at the Settings value when it is off', () => {
    openDialog(false);
    expect(chip()).toHaveAttribute('aria-pressed', 'false');
    expect(chip()).toHaveTextContent('Manufacturer · not printing');
    expect(document.getElementById(chip().getAttribute('aria-describedby')!)).toHaveTextContent(
      'Your Settings default is off. Change it here for this print only.',
    );
  });

  it('the chip toggles aria-pressed, its label and the hint, and rebuilds the preview', async () => {
    openDialog(true);
    const hint = () => document.getElementById(chip().getAttribute('aria-describedby')!);
    expect(hint()).toHaveTextContent('Your Settings default is on. Change it here for this print only.');
    fireEvent.click(chip());
    expect(chip()).toHaveAttribute('aria-pressed', 'false');
    expect(chip()).toHaveTextContent('Manufacturer · not printing');
    expect(hint()).toHaveTextContent('Your Settings default is on. This print only; Settings stay as they are.');
    await waitFor(() => expect(pdf.generateSummary).toHaveBeenLastCalledWith(SUMMARY, { showManufacturer: false }));
    fireEvent.click(chip());
    expect(chip()).toHaveAttribute('aria-pressed', 'true');
  });

  it('Document radiogroup moves with the arrow keys and keeps the chip state', async () => {
    openDialog(true);
    fireEvent.click(chip());
    const summary = screen.getByRole('radio', { name: 'Order summary' });
    summary.focus();
    fireEvent.keyDown(summary, { key: 'ArrowRight' });
    const pick = screen.getByRole('radio', { name: 'Pick list' });
    expect(pick).toHaveAttribute('aria-checked', 'true');
    expect(summary).toHaveAttribute('aria-checked', 'false');
    expect(pick).toHaveFocus();
    expect(chip()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getAllByText('Always printed: Product, Unit, Ordered, Delivered, Remaining, Available, Status.').length).toBeGreaterThan(0);
    await waitFor(() => expect(pdf.generatePick).toHaveBeenCalledWith(PICK, { showManufacturer: false }));
    fireEvent.keyDown(pick, { key: 'ArrowLeft' });
    expect(summary).toHaveAttribute('aria-checked', 'true');
    expect(summary).toHaveFocus();
  });

  it('Download builds the chosen document with the chip value, never writes Settings, then closes', async () => {
    const print = openDialog(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Pick list' }));
    fireEvent.click(chip());
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(pdf.downloadPick).toHaveBeenCalledWith(PICK, { showManufacturer: false }));
    expect(pdf.downloadSummary).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(dbFrom).not.toHaveBeenCalled();
    expect(print).toHaveFocus();
  });

  it('shows "Building PDF…" and holds the dialog open while the download builds', async () => {
    let finish: () => void = () => {};
    pdf.downloadSummary.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    openDialog(true);
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    const busy = await screen.findByRole('button', { name: 'Building PDF…' });
    expect(busy).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    finish();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Cancel and Escape close it and focus returns to the Print button', async () => {
    const print = openDialog(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(print).toHaveFocus();

    fireEvent.click(print);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(print).toHaveFocus();
    expect(dbFrom).not.toHaveBeenCalled();
  });

  it('reopening starts again from the Settings value', () => {
    const print = openDialog(true);
    fireEvent.click(chip());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(print);
    expect(chip()).toHaveAttribute('aria-pressed', 'true');
  });

  it('phones: Show preview toggles the preview in place', () => {
    openDialog(true);
    const toggle = screen.getByRole('button', { name: 'Show preview' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveTextContent('Hide preview');
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).not.toHaveClass('max-md:hidden');
  });

  it('a failed data read does not stick: Try again rereads, and the message never promises Download', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(SUMMARY);
    openDialog(true, read);
    expect(await screen.findByText('The PDF could not be built')).toBeInTheDocument();
    expect(screen.queryByText(/Download still uses/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('pdf-preview')).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('The PDF could not be built')).not.toBeInTheDocument();
  });

  it('after a failed read, Download reads again', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(SUMMARY);
    openDialog(true, read);
    await screen.findByText('The PDF could not be built');
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(pdf.downloadSummary).toHaveBeenCalledWith(SUMMARY, { showManufacturer: true }));
    expect(read).toHaveBeenCalledTimes(2);
  });

  // Luna r1 MED: a print without the column must not need the manufacturer lookup.
  it('with the column off, a failed manufacturer lookup does not block the preview or Download', async () => {
    const read = vi.fn((withManufacturer: boolean) => (withManufacturer ? Promise.reject(new Error('mfr offline')) : Promise.resolve(SUMMARY)));
    openDialog(false, read as never);
    expect(await screen.findByTestId('pdf-preview')).toBeInTheDocument();
    expect(read).toHaveBeenCalledWith(false);
    expect(read).not.toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(pdf.downloadSummary).toHaveBeenCalledWith(SUMMARY, { showManufacturer: false }));
    expect(read).not.toHaveBeenCalledWith(true);
  });

  it('with the column on and the lookup failed, it refuses: load-failed preview and no download', async () => {
    const read = vi.fn((withManufacturer: boolean) => (withManufacturer ? Promise.reject(new Error('mfr offline')) : Promise.resolve(SUMMARY)));
    openDialog(false, read as never);
    await screen.findByTestId('pdf-preview');
    fireEvent.click(chip());
    expect(await screen.findByText('The PDF could not be built')).toBeInTheDocument();
    expect(read).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'Failed to generate PDF'));
    expect(pdf.downloadSummary).not.toHaveBeenCalled();
  });

  // Sol r1 MED 4: Download prints stock as it is at click time, as the one-click print does.
  it('Download reads the pick list data again at click time; the preview read is not reused', async () => {
    const pickRead = vi.fn(() => Promise.resolve(PICK));
    render(<Harness getPickListData={pickRead as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Pick list' }));
    await screen.findByTestId('pdf-preview');
    expect(pickRead).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(pdf.downloadPick).toHaveBeenCalled());
    expect(pickRead).toHaveBeenCalledTimes(2);
  });

  // Sol r1 MED 5: a switch never shows the previous PDF's pages under the new choice.
  it('a new PDF gets a fresh preview, so the previous pages are never drawn under the new choice', async () => {
    openDialog(true);
    const first = (await screen.findByTestId('pdf-preview')).getAttribute('data-mount');
    fireEvent.click(chip());
    await waitFor(() => expect(pdf.generateSummary).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('pdf-preview').getAttribute('data-mount')).not.toBe(first));
    expect(screen.getAllByTestId('pdf-preview')).toHaveLength(1);
  });

  it("hides the old preview while the new one builds, so it can't be read under the new choice", async () => {
    openDialog(true);
    await screen.findByTestId('pdf-preview');
    pdf.generatePick.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('radio', { name: 'Pick list' }));
    expect(await screen.findByText('Building PDF…')).toBeInTheDocument();
    const old = screen.getByTestId('pdf-preview').closest('[aria-hidden="true"]');
    expect(old).not.toBeNull();
    expect(old).toHaveClass('invisible');
  });

  it('Home and End jump to the first and last document', () => {
    openDialog(true);
    const summary = screen.getByRole('radio', { name: 'Order summary' });
    fireEvent.keyDown(summary, { key: 'End' });
    const pick = screen.getByRole('radio', { name: 'Pick list' });
    expect(pick).toHaveAttribute('aria-checked', 'true');
    expect(pick).toHaveFocus();
    fireEvent.keyDown(pick, { key: 'Home' });
    expect(summary).toHaveAttribute('aria-checked', 'true');
    expect(summary).toHaveFocus();
  });
});
