import { Sentry } from './sentry';

type CmpRead = 'list_cmp_options' | 'get_brand_vs_generic' | 'list_cmp_reference_generics';

/**
 * Report that a Brand vs Generic read failed. The server's message can name a product or quote a
 * request, so only the read and its error code leave the browser. A refused or expired login is not a fault.
 */
export function reportCmpFailure(read: CmpRead, error: unknown) {
  const raw = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  const code = typeof raw === 'string' && /^[A-Z0-9]{3,10}$/i.test(raw) ? raw : 'none';
  if (code === '42501' || /^PGRST30[1-3]$/i.test(code)) return;
  Sentry.captureException(new Error('Brand vs Generic read failed'), { tags: { cmp_read: read, cmp_code: code } });
}
