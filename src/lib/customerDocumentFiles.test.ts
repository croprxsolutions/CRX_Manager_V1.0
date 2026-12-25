// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  storageFrom: vi.fn(),
  uploadToSignedUrl: vi.fn(),
  createSignedUrl: vi.fn(),
  download: vi.fn(),
  getSession: vi.fn(),
  capture: vi.fn(),
}));

vi.mock('./sentry', () => ({ Sentry: { captureException: mocks.capture } }));

vi.mock('./db', () => ({
  supabase: {
    auth: { getSession: mocks.getSession },
    functions: { invoke: mocks.invoke },
    storage: { from: mocks.storageFrom },
  },
}));

import {
  checkCustomerDocumentFile,
  downloadCustomerDocumentFile,
  uploadCustomerDocumentFile,
} from './customerDocumentFiles';

describe('customerDocumentFiles', () => {
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:customer-document');
  const revokeObjectURL = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.storageFrom.mockReturnValue({
      uploadToSignedUrl: mocks.uploadToSignedUrl,
      createSignedUrl: mocks.createSignedUrl,
      download: mocks.download,
    });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('downloads bytes through the Edge Function, never a Storage signed URL', async () => {
    mocks.invoke.mockResolvedValue({ data: new Blob(['pdf bytes']), error: null });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    await downloadCustomerDocumentFile('doc-1', 'permit.pdf', 'application/pdf');

    expect(mocks.invoke).toHaveBeenCalledWith('customer-document-files', {
      body: { action: 'download', document_id: 'doc-1' },
    });
    expect(mocks.createSignedUrl).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
    const saved = createObjectURL.mock.calls[0]?.[0];
    expect(saved?.type).toBe('application/pdf');
    expect(click).toHaveBeenCalledOnce();
    expect(document.querySelector('a[href="blob:customer-document"]')).toBeNull();

    await vi.runAllTimersAsync();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:customer-document');
  });

  it('shows the server reason and saves nothing when a removed document is refused', async () => {
    const context = new Response(JSON.stringify({ error: 'This document is no longer available.' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
    mocks.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error('non-2xx'), { context }) });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    await expect(downloadCustomerDocumentFile('doc-1', 'permit.pdf', 'application/pdf'))
      .rejects.toThrow('This document is no longer available.');
    expect(click).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('uploads with a server-issued token to the server-chosen path', async () => {
    mocks.invoke.mockResolvedValue({ data: { storage_path: 'cust/u1-map.pdf', token: 'tok' }, error: null });
    mocks.uploadToSignedUrl.mockResolvedValue({ data: { path: 'cust/u1-map.pdf' }, error: null });
    const file = new File(['x'], 'map.pdf', { type: 'application/pdf' });

    await expect(uploadCustomerDocumentFile('cust', file)).resolves.toBe('cust/u1-map.pdf');

    expect(mocks.invoke).toHaveBeenCalledWith('customer-document-files', {
      body: {
        action: 'prepare_upload',
        customer_id: 'cust',
        filename: 'map.pdf',
        mime_type: 'application/pdf',
        size_bytes: 1,
      },
    });
    expect(mocks.storageFrom).toHaveBeenCalledWith('customer-documents');
    expect(mocks.uploadToSignedUrl).toHaveBeenCalledWith('cust/u1-map.pdf', 'tok', file, { contentType: 'application/pdf' });
  });

  describe('checkCustomerDocumentFile', () => {
    const fetchMock = vi.fn();
    const answer = (status: number, error: string) => new Response(JSON.stringify({ error }), { status });

    beforeEach(() => {
      fetchMock.mockReset();
      vi.stubGlobal('fetch', fetchMock);
      mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'jwt', user: { id: 'rep' } } } });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('accepts the download answer without reading the bytes', async () => {
      const response = new Response('pdf bytes');
      fetchMock.mockResolvedValue(response);
      await expect(checkCustomerDocumentFile('doc-1', 'rep')).resolves.toBe('available');
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toMatch(/\/functions\/v1\/customer-document-files$/);
      expect(JSON.parse(init.body)).toEqual({ action: 'download', document_id: 'doc-1' });
      expect(init.headers.Authorization).toBe('Bearer jwt');
      expect(response.bodyUsed).toBe(false);
      expect(init.signal.aborted).toBe(true);
    });

    it('calls a file missing only on the exact missing-file answer', async () => {
      fetchMock.mockResolvedValueOnce(answer(404, 'The document file could not be found.'));
      await expect(checkCustomerDocumentFile('doc-1', 'rep')).resolves.toBe('missing');
      for (const other of [
        answer(404, 'This document is no longer available.'),
        answer(500, 'Unable to complete the document request.'),
        new Response('gateway error', { status: 502 }),
      ]) {
        fetchMock.mockResolvedValueOnce(other);
        await expect(checkCustomerDocumentFile('doc-1', 'rep')).resolves.toBe('unchecked');
      }
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await expect(checkCustomerDocumentFile('doc-1', 'rep')).resolves.toBe('unchecked');
      expect(mocks.capture).toHaveBeenCalledTimes(4);
    });

    it('gives up after 30 seconds', async () => {
      fetchMock.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }));
      const result = checkCustomerDocumentFile('doc-1', 'rep');
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(result).resolves.toBe('unchecked');
    });

    it('gives up after 30 seconds when the sign-in lookup never answers', async () => {
      mocks.getSession.mockReturnValue(new Promise(() => {}));
      const settled = vi.fn();
      void checkCustomerDocumentFile('doc-1', 'rep').then(settled);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(settled).toHaveBeenCalledWith('unchecked');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("never checks with another person's sign-in", async () => {
      mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'jwt', user: { id: 'someone-else' } } } });
      await expect(checkCustomerDocumentFile('doc-1', 'rep')).resolves.toBe('unchecked');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('refuses a malformed prepare response instead of uploading', async () => {
    mocks.invoke.mockResolvedValue({ data: { storage_path: 'cust/u1-map.pdf' }, error: null });
    const file = new File(['x'], 'map.pdf', { type: 'application/pdf' });

    await expect(uploadCustomerDocumentFile('cust', file)).rejects.toThrow('Could not prepare the upload.');
    expect(mocks.uploadToSignedUrl).not.toHaveBeenCalled();
  });
});
