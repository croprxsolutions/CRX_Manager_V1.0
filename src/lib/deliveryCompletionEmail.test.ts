import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RECEIPT_COMPLETED_BY_EARLIER_ATTEMPT_MESSAGE,
  RECEIPT_NO_EMAIL_ON_FILE_MESSAGE,
} from './deliveryCompletionEmail';

describe('delivery completion receipt messages', () => {
  it('keeps the agreed no-email receipt wording', () => {
    expect(RECEIPT_NO_EMAIL_ON_FILE_MESSAGE).toBe(
      'No customer email was found here. If none is on file, no receipt is sent and it goes on the office list to follow up.',
    );
  });

  it('keeps the agreed earlier-attempt receipt wording', () => {
    expect(RECEIPT_COMPLETED_BY_EARLIER_ATTEMPT_MESSAGE).toBe(
      'This delivery is completed (an earlier attempt went through). If that attempt asked for a receipt, the server sends it; check "Customer receipts to check" before using Email Confirmation.',
    );
  });

  it.each([
    ['DeliveryDetail', 'forThisDelivery'],
    ['FieldStop', 'forThisStop'],
  ])('uses the shared wording in the %s completion toasts', (page, messageForRecord) => {
    const source = readFileSync(resolve(__dirname, '../pages', `${page}.tsx`), 'utf8');
    expect(source).toContain("toast('warning', RECEIPT_NO_EMAIL_ON_FILE_MESSAGE)");
    expect(source).toContain(`toast('error', ${messageForRecord}(RECEIPT_COMPLETED_BY_EARLIER_ATTEMPT_MESSAGE))`);
  });
});
