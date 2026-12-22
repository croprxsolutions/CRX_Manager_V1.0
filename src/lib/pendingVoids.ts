/**
 * Payment voids still running in this tab, by staff id. Payment History and the Accounts Receivable
 * totals wait for them before reading, so neither shows amounts from before the void, even when staff
 * leave and come back or its reply is lost. Only share completion, never payment details.
 * These promises never reject (see runCriticalAction).
 */
export const pendingVoids = new Map<string, Promise<unknown>>();
