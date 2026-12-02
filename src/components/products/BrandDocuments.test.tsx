import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { BrandDocumentLink } from '../../types';
import BrandDocuments from './BrandDocuments';

const hooks = vi.hoisted(() => ({ mutate: vi.fn(), history: vi.fn(), toast: vi.fn() }));
vi.mock('../../lib/brandDocuments', async (actual) => ({
  ...await actual<typeof import('../../lib/brandDocuments')>(),
  changeBrandDocumentLinks: hooks.mutate,
  readBrandDocumentHistory: hooks.history,
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: hooks.toast }) }));

const target = { id: 'brand-1', parent_brand: true, brand_version: 2 };
const label: BrandDocumentLink = {
  id: 'link-1', legacy_brand_id: null, parent_brand_id: target.id, document_kind: 'specimen',
  url: 'https://www.syngenta-us.com/current-label/dual_ii_magnum', state_code: null, expires_on: null,
  row_version: 1, hidden_at: null, reported_at: null,
};

describe('Brand documents on Product Detail', () => {
  it('shows who changed a link and lets admins open older history', async () => {
    const event = {
      id: 'recent', link_id: label.id, action: 'saved', changed_by: 'editor',
      created_at: '2026-11-24T14:00:00Z', before_value: { url: label.url, expires_on: '2027-01-01' },
      after_value: { url: label.url, expires_on: '2027-12-31' },
    };
    hooks.history.mockResolvedValueOnce({ events: [event], hasOlder: true, names: new Map([['editor', 'Pat Editor']]) })
      .mockResolvedValueOnce({ events: [{ ...event, id: 'older', reason: 'Old report was verified' }], hasOlder: false, names: new Map() });
    render(<BrandDocuments target={target} brandName="Dual II Magnum" links={[label]}
      canEdit userId="admin" onReload={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Manage documents for Dual II Magnum' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show history' }));
    expect(await screen.findByText(/Pat Editor/)).toBeVisible();
    expect(screen.getByText('Expires · 2027-01-01 → 2027-12-31')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Older changes' }));
    expect(await screen.findByText('Old report was verified')).toBeVisible();
    expect(hooks.history).toHaveBeenCalledWith(target, 0);
    expect(hooks.history).toHaveBeenCalledWith(target, 1);
  });

  it('opens manufacturer documents and shows an expired supplement without an active link', () => {
    const sds: BrandDocumentLink = {
      ...label, id: 'link-2', document_kind: 'sds', url: 'https://www.syngenta-us.com/sds-label/dual_ii_magnum',
    };
    const expired: BrandDocumentLink = {
      ...label, id: 'link-3', document_kind: 'supplemental', state_code: 'IA', expires_on: '2001-01-01',
    };
    render(<BrandDocuments target={target} brandName="Dual II Magnum" links={[label, sds, expired]}
      canEdit={false} userId="staff" onReload={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'Specimen label' })).toHaveAttribute('href', label.url);
    expect(screen.getByRole('link', { name: 'SDS' })).toHaveAttribute('href', sds.url);
    expect(screen.getByText('Supplemental / 24(c) · IA · Expired')).toBeVisible();
    expect(screen.queryByRole('link', { name: /Supplemental/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Manage documents/ })).not.toBeInTheDocument();
  });

  it('reports the displayed link and its exact version on the ordinary staff path', async () => {
    hooks.mutate.mockResolvedValue(undefined);
    const reload = vi.fn();
    render(<BrandDocuments target={target} brandName="Dual II Magnum" links={[label]}
      canEdit={false} userId="staff" onReload={reload} />);
    fireEvent.click(screen.getByRole('button', { name: /Report broken link for Dual II Magnum/ }));
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(hooks.mutate).toHaveBeenCalledWith(target, [{ action: 'report', id: label.id, version: label.row_version }], expect.any(String));
  });

  it.each(['BRAND_CHANGED', 'BRAND_DOCUMENT_CHANGED'])('refreshes the brand and links after %s', async (code) => {
    hooks.mutate.mockRejectedValueOnce({ message: code + ': reload before changing' });
    const reload = vi.fn();
    render(<BrandDocuments target={target} brandName="Dual II Magnum" links={[label]}
      canEdit={false} userId="staff" onReload={reload} />);
    fireEvent.click(screen.getByRole('button', { name: /Report broken link for Dual II Magnum/ }));
    await waitFor(() => expect(reload).toHaveBeenCalledWith(true));
    expect(hooks.toast).toHaveBeenCalledWith('error', 'This brand or link changed. Review it and try again.');
  });

  it('tells an admin their link edit was refused before refreshing the brand', async () => {
    hooks.toast.mockClear();
    hooks.mutate.mockRejectedValueOnce({ message: 'BRAND_DOCUMENT_CHANGED: reload before changing' });
    const reload = vi.fn();
    render(<BrandDocuments target={target} brandName="Dual II Magnum" links={[label]}
      canEdit userId="admin" onReload={reload} />);
    fireEvent.click(screen.getByRole('button', { name: 'Manage documents for Dual II Magnum' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit link' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }));
    await waitFor(() => expect(reload).toHaveBeenCalledWith(true));
    expect(hooks.toast).toHaveBeenCalledExactlyOnceWith('error', 'This brand or link changed. Review it and try again.');
  });

  it('edits an existing supplemental expiration from Product Detail', async () => {
    const supplement: BrandDocumentLink = { ...label, document_kind: 'supplemental',
      state_code: 'IA', expires_on: '2027-01-01' };
    hooks.mutate.mockClear().mockResolvedValueOnce(undefined);
    const reload = vi.fn();
    render(<BrandDocuments target={target} brandName="Dual II Magnum" links={[supplement]}
      canEdit userId="admin" onReload={reload} />);
    fireEvent.click(screen.getByRole('button', { name: 'Manage documents for Dual II Magnum' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit link' }));
    fireEvent.change(screen.getByLabelText('Expiration date'), { target: { value: '2027-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }));
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(hooks.mutate).toHaveBeenCalledExactlyOnceWith(target, [{ action: 'save', kind: 'supplemental',
      id: supplement.id, version: supplement.row_version, url: supplement.url, state: 'IA', expires_on: '2027-12-31',
    }], expect.any(String));
  });

  it('retries an unconfirmed supplemental create with its original target, payload and key', async () => {
    hooks.mutate.mockReset().mockRejectedValueOnce(new Error('Connection closed before the response'))
      .mockResolvedValueOnce(undefined);
    const reload = vi.fn();
    const { rerender } = render(<BrandDocuments target={target} brandName="Dual II Magnum" links={[]}
      canEdit userId="admin" onReload={reload} />);
    fireEvent.click(screen.getByRole('button', { name: 'Manage documents for Dual II Magnum' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Supplemental / 24(c)' }));
    fireEvent.change(screen.getByLabelText('Supplemental / 24(c) link'), { target: { value: label.url } });
    fireEvent.change(screen.getByLabelText('State code'), { target: { value: 'IA' } });
    fireEvent.change(screen.getByLabelText('Expiration date'), { target: { value: '2027-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }));
    expect(await screen.findByRole('button', { name: 'Retry save' })).toBeEnabled();
    expect(screen.getByLabelText('Supplemental / 24(c) link')).toBeDisabled();
    expect(screen.getByLabelText('State code')).toBeDisabled();
    expect(screen.getByLabelText('Expiration date')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled();

    rerender(<BrandDocuments target={{ ...target, brand_version: 3 }} brandName="Dual II Magnum" links={[]}
      canEdit userId="admin" onReload={reload} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(hooks.mutate).toHaveBeenCalledTimes(2);
    expect(hooks.mutate.mock.calls[0]).toEqual([
      target, [{ action: 'save', kind: 'supplemental', url: label.url, state: 'IA', expires_on: '2027-12-31' }],
      expect.any(String),
    ]);
    expect(hooks.mutate.mock.calls[1]).toEqual(hooks.mutate.mock.calls[0]);
    expect(screen.getByRole('button', { name: 'Add Supplemental / 24(c)' })).toBeEnabled();
  });

  it.each(['Supplemental / 24(c)', 'SDS'])('retires a refused %s create and refreshes the brand', async (kind) => {
    hooks.toast.mockClear();
    hooks.mutate.mockReset().mockRejectedValueOnce(new Error('Connection closed before the response'))
      .mockRejectedValueOnce({ message: 'BRAND_DOCUMENT_HIDDEN: reload the brand' })
      .mockResolvedValueOnce(undefined);
    const reload = vi.fn();
    render(<BrandDocuments target={target} brandName="Dual II Magnum" links={[]}
      canEdit userId="admin" onReload={reload} />);
    fireEvent.click(screen.getByRole('button', { name: 'Manage documents for Dual II Magnum' }));

    function fillCreate() {
      fireEvent.click(screen.getByRole('button', { name: `Add ${kind}` }));
      fireEvent.change(screen.getByLabelText(`${kind} link`), { target: { value: label.url } });
      if (kind === 'Supplemental / 24(c)') {
        fireEvent.change(screen.getByLabelText('State code'), { target: { value: 'IA' } });
        fireEvent.change(screen.getByLabelText('Expiration date'), { target: { value: '2027-12-31' } });
      }
    }

    fillCreate();
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }));
    const retryName = kind === 'Supplemental / 24(c)' ? 'Retry save' : 'Save link';
    expect(await screen.findByText('Connection closed before the response')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: retryName }));
    await waitFor(() => expect(reload).toHaveBeenCalledExactlyOnceWith(true));
    expect(hooks.mutate.mock.calls[1]).toEqual(hooks.mutate.mock.calls[0]);
    expect(hooks.toast).toHaveBeenCalledExactlyOnceWith('error',
      'An admin hid this web address after you first tried to save it. Reload to see the current links.');
    expect(screen.queryByRole('button', { name: 'Retry save' })).not.toBeInTheDocument();

    fillCreate();
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    expect(hooks.mutate.mock.calls[2].slice(0, 2)).toEqual(hooks.mutate.mock.calls[0].slice(0, 2));
    expect(hooks.mutate.mock.calls[2][2]).not.toBe(hooks.mutate.mock.calls[0][2]);
  });

  it('allows correcting a supplemental URL after the server refuses it', async () => {
    hooks.mutate.mockReset().mockRejectedValueOnce({ message: 'BRAND_DOCUMENT_URL_INVALID: enter an HTTPS document link' });
    render(<BrandDocuments target={target} brandName="Dual II Magnum" links={[]}
      canEdit userId="admin" onReload={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Manage documents for Dual II Magnum' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Supplemental / 24(c)' }));
    const url = screen.getByLabelText('Supplemental / 24(c) link');
    fireEvent.change(url, { target: { value: label.url } });
    fireEvent.change(screen.getByLabelText('State code'), { target: { value: 'IA' } });
    fireEvent.change(screen.getByLabelText('Expiration date'), { target: { value: '2027-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('enter an HTTPS document link');
    expect(url).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Retry save' })).not.toBeInTheDocument();
  });
});
