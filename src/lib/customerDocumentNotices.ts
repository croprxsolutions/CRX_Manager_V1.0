import { checkCustomerDocumentFile } from './customerDocumentFiles';

type UploadOutcome = 'saved' | 'missing' | 'unchecked' | 'stopped' | 'unconfirmed';

type FileCheck = 'available' | 'missing' | 'unchecked';

/** How one upload ended, for the person who sent it, in the customer record they sent it from. */
export interface UploadNotice {
  outcome: UploadOutcome;
  documentId?: string;
}

export const UPLOAD_STOPPED = 'Upload stopped when the customer page closed. The document was not saved.';
export const RETRY_STOPPED = 'Document retry stopped when the customer page closed. Check Documents before uploading again.';
export const LATE_FAILURE = 'A document upload did not finish after its customer page closed. Check that customer\'s Documents before uploading again.';
export const CHANGED_FILE = 'The file was changed during the check, so nothing was uploaded. Check the selected file and upload again.';

// Pop-ups name no file: one can outlast a change of user. The page's own rows show the names.
export function noticeToast(outcome: UploadOutcome): ['success' | 'warning' | 'error', string] {
  switch (outcome) {
    case 'saved': return ['success', 'Your earlier document upload was saved.'];
    case 'missing': return ['error', 'The document was recorded, but its file is missing. See Documents to fix it.'];
    case 'unchecked': return ['warning', 'The document was saved, but its file could not be checked. See Documents to check it again.'];
    case 'stopped': return ['warning', 'A document was not saved because the page closed during the upload. Upload it again.'];
    case 'unconfirmed': return ['warning', 'Could not confirm that a document was saved. Check Documents before uploading it again.'];
  }
}

export function fileCheckToast(result: FileCheck): ['success' | 'warning' | 'error', string] {
  switch (result) {
    case 'available': return ['success', 'The document file is available'];
    case 'missing': return ['error', 'The document file is still missing'];
    case 'unchecked': return ['warning', 'Could not check the document file. Try again.'];
  }
}

type Listener = (notice: UploadNotice) => void;

// In memory for this tab only: a reload also ends any upload still running.
const waiting = new Map<string, UploadNotice[]>();
const listeners = new Map<string, Listener>();
// PostgreSQL returns lowercase ids; a route parameter may not be.
const keyFor = (userId: string, customerId: string) => `${userId}:${customerId}`.toLowerCase();

/** Gives a late result to that person's open form for that customer, or keeps it until they return. True if shown now. */
export function deliverUploadNotice(userId: string, customerId: string, notice: UploadNotice): boolean {
  const key = keyFor(userId, customerId);
  const listener = listeners.get(key);
  if (typeof listener === 'function') {
    listener(notice);
    return true;
  }
  waiting.set(key, [...(waiting.get(key) ?? []), notice]);
  return false;
}

/** Receives results for exactly this person and customer, starting with any that finished while they were away. */
export function listenForUploadNotices(userId: string, customerId: string, listener: Listener): () => void {
  const key = keyFor(userId, customerId);
  listeners.set(key, listener);
  const late = waiting.get(key) ?? [];
  waiting.delete(key);
  late.forEach(listener);
  return () => { if (listeners.get(key) === listener) listeners.delete(key); };
}

export type FileProblems = ReadonlyMap<string, 'missing' | 'unchecked'>;

// Kept here, not in the form: the customer page remounts the form while it loads.
const fileProblems = new Map<string, FileProblems>();
const NO_PROBLEMS: FileProblems = new Map();
const problemListeners = new Set<() => void>();
// Each document's latest clear answer, so a check that started before it cannot overrule it.
const clearAnswers = new Map<string, { result: 'available' | 'missing' }>();
const answerKey = (userId: string, customerId: string, documentId: string) => `${keyFor(userId, customerId)}:${documentId}`;

/** Saved documents, by id, whose stored file was missing or could not be checked for this person and customer. */
export const fileProblemsFor = (userId: string, customerId: string): FileProblems => (
  fileProblems.get(keyFor(userId, customerId)) ?? NO_PROBLEMS
);

/** Tells an open form when any file problem is recorded or cleared, so it always shows the latest. */
export function onFileProblemsChange(listener: () => void): () => void {
  problemListeners.add(listener);
  return () => { problemListeners.delete(listener); };
}

/** Records whether one document's file was found for this person and customer. */
export function recordFileCheck(userId: string, customerId: string, documentId: string, result: FileCheck): void {
  const next = new Map(fileProblemsFor(userId, customerId));
  if (result === 'available') next.delete(documentId);
  else next.set(documentId, result);
  if (result !== 'unchecked') clearAnswers.set(answerKey(userId, customerId, documentId), { result });
  fileProblems.set(keyFor(userId, customerId), next);
  problemListeners.forEach((listener) => listener());
}

/** Checks a saved document's file and records the answer, even if its page has closed. A clear answer from a download meanwhile wins. */
export async function checkSavedFile(userId: string, customerId: string, documentId: string): Promise<FileCheck> {
  const key = answerKey(userId, customerId, documentId);
  const before = clearAnswers.get(key);
  const answer = await checkCustomerDocumentFile(documentId, userId);
  const newer = clearAnswers.get(key);
  const result = newer && newer !== before ? newer.result : answer;
  recordFileCheck(userId, customerId, documentId, result);
  return result;
}
