import { checkMutationResult, supabase } from './db';
import { isDefinitiveRpcRejection } from './idempotency';
import { toSentryError } from './sentryError';

export type DocumentType = 'license' | 'permit' | 'contract' | 'map' | 'invoice_copy' | 'other';

export interface UploadAttempt {
  retryRefused?: boolean;
  file: Pick<File, 'name' | 'type' | 'size'>;
  selection: number;
  path: string;
  edits: { documentType: number; effectiveDate: number; expirationDate: number; notes: number };
  fields: { document_type: DocumentType; effective_date: string | null; expiration_date: string | null; notes: string | null };
}

export async function findUpload(customerId: string, userId: string, path: string) {
  const { data, error } = await supabase.from('customer_documents')
    .select('id, document_type')
    .eq('customer_id', customerId).eq('uploaded_by', userId).eq('storage_path', path)
    .is('deleted_at', null).limit(1);
  if (error) throw error;
  return data?.[0];
}

export class UploadRefused extends Error {}

export async function saveUpload(customerId: string, userId: string, attempt: UploadAttempt) {
  const { file, path, fields } = attempt;
  try {
    const result = await supabase.from('customer_documents').insert({
      customer_id: customerId, storage_path: path, filename: file.name, mime_type: file.type,
      size_bytes: file.size, uploaded_by: userId, source: 'rep', ...fields,
    }).select().single();
    checkMutationResult(result, 'Save customer document');
    return result.data;
  } catch (error) {
    // Only a refused insert settles the write. A refused receipt read can follow a committed save.
    const code = (error as { code?: string } | null)?.code;
    if (code !== '23505' && isDefinitiveRpcRejection(error)) {
      throw new UploadRefused(code === '42501'
        ? 'You do not have permission to save this document. Check with an admin.'
        : 'The server refused this document save. Check the details or contact an admin.');
    }
    const saved = await findUpload(customerId, userId, path);
    if (saved) return saved;
    if (code === '23505') {
      throw new UploadRefused('This upload already exists but is no longer visible. Refresh and check with an admin.');
    }
    throw error;
  }
}

export async function possibleDuplicate(customerId: string, file: File) {
  const { data, error } = await supabase.from('customer_documents').select('id')
    .eq('customer_id', customerId).eq('filename', file.name).eq('size_bytes', file.size)
    .is('deleted_at', null).limit(1);
  if (error || !data) {
    // Staff see plain words; the cause (already scrubbed) tells Sentry why the check failed.
    throw Object.assign(new Error('Could not check for a previous upload. Try again.'), {
      cause: toSentryError(error ?? 'The duplicate check returned no result'),
    });
  }
  return data.length > 0;
}
