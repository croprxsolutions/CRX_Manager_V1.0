import { describe, expect, it } from 'vitest';
import { prepayOriginKey, prepayOriginLabel, type PrepayOriginFields, type PrepaySourcePayment } from './prepayOrigin';

const SET = '11111111-2222-4333-8444-555555555555';
const payment = (over: Partial<PrepaySourcePayment> = {}): PrepaySourcePayment =>
  ({ customer_id: 'c1', payment_method: 'check', check_number: '4417', reference_number: null, payment_date: '2027-01-01', ...over });
const credit = (over: Partial<PrepayOriginFields> = {}): PrepayOriginFields =>
  ({ id: 'k1', customer_id: 'c1', reference_number: null, source_type: 'overpayment', source_reference: 'From payment 4417', allocation_set_id: SET, payment: payment(), ...over });

describe('where a prepay credit came from', () => {
  it.each([
    ['its own check number', credit({ reference_number: '88', source_type: 'check', payment: null, allocation_set_id: null }), 'Check #88'],
    ['money left over from a numbered check', credit(), 'Left over from check #4417, received 1/1/2027'],
    ['a check whose number was typed as its reference', credit({ payment: payment({ check_number: null, reference_number: 'R-9' }) }), 'Left over from check #R-9, received 1/1/2027'],
    ['a check with no number', credit({ payment: payment({ check_number: null }) }), 'Left over from a check with no number, received 1/1/2027'],
    ['an ACH, never called a check', credit({ payment: payment({ payment_method: 'ach', check_number: null, reference_number: 'T-5' }) }), 'Left over from an ACH payment (ref T-5), received 1/1/2027'],
    ['cash', credit({ payment: payment({ payment_method: 'cash', check_number: null, payment_date: null }) }), 'Left over from a cash payment'],
    ['a payment that cannot be read, by its saved number', credit({ payment: null }), 'Left over from payment 4417'],
    ['an unnumbered payment that cannot be read, never by its internal id', credit({ payment: null, source_reference: `From payment ${SET}` }), 'Left over from a payment with no number'],
    ['leftover ACH money with a filing reference typed on it, still an ACH', credit({ reference_number: 'FILE-3', payment: payment({ payment_method: 'ach', check_number: null, reference_number: 'T-5' }) }), 'Left over from an ACH payment (ref T-5), received 1/1/2027 · Reference FILE-3'],
    ['a reference that only contains an id', credit({ payment: null, source_reference: `From payment ACH-${SET}` }), `Left over from payment ACH-${SET}`],
    ['a credit that did not come in as a check', credit({ reference_number: 'W-1', payment_method: 'wire', source_type: null, payment: null, allocation_set_id: null }), 'Reference W-1'],
    ['an opening balance', credit({ source_type: 'opening_balance', source_reference: null, payment: null, allocation_set_id: null }), 'Opening balance credit'],
    ['nothing recorded', credit({ source_type: null, source_reference: null, payment: null, allocation_set_id: null }), 'No check number recorded'],
  ])('%s', (_name, row, label) => expect(prepayOriginLabel(row)).toBe(label));

  it("never names another customer's payment", () => {
    expect(prepayOriginLabel(credit({ source_reference: null, payment: payment({ customer_id: 'c2' }) }))).toBe('Left over from a payment with no number');
  });

  it('keeps two unnumbered payments apart and the parts of one check together', () => {
    const other = '99999999-2222-4333-8444-555555555555';
    expect(prepayOriginKey(credit())).not.toBe(prepayOriginKey(credit({ allocation_set_id: other })));
    expect(prepayOriginKey(credit({ reference_number: '88', allocation_set_id: null }))).toBe(prepayOriginKey(credit({ reference_number: '88 ', allocation_set_id: null, id: 'k2' })));
  });
});
