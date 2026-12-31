import { describe, expect, it } from 'vitest';
import { noPlannedAcresWarning } from './noPlannedAcres';

const job = (total: number | null, ...fields: Array<number | null>) => ({
  job_total_acres: total,
  locations: fields.map((acres, i) => ({ job_field_id: `jf${i}`, field_id: `f${i}`, field_name: null, location_acres: acres })),
});
const line = (quantity: number | null, unit: string | null = 'gal', customer_supplied = false) => ({ quantity, unit, customer_supplied });

describe('noPlannedAcresWarning', () => {
  it('names the full amount when the job has product and no planned acres', () => {
    expect(noPlannedAcresWarning(job(0, 0), [line(10)], 20))
      .toBe('No planned acres on this job, so the full 10 gal will be billed. Tell the office if you sprayed less.');
  });

  it('covers every product, and an amount without a unit', () => {
    expect(noPlannedAcresWarning(job(0, 0, 0), [line(10), line(5)], 20)).toContain('the full product amounts will be billed');
    expect(noPlannedAcresWarning(job(0, 0), [line(10, null)], 20)).toContain('the full product amount will be billed');
  });

  it("leaves out the grower's own product, which is never billed", () => {
    expect(noPlannedAcresWarning(job(0, 0), [line(10), line(5, 'gal', true)], 20)).toContain('the full 10 gal will be billed');
    expect(noPlannedAcresWarning(job(0, 0), [line(5, 'gal', true)], 20)).toBeNull();
  });

  it.each([
    ['a planned job', job(40, 40), [line(10)], 20],
    ['a mix of planned and unplanned fields', job(40, 40, 0), [line(10)], 20],
    ["a planned field the sprayer's list does not show", job(40, 0), [line(10)], 20],
    ['no product', job(0, 0), [], 20],
    ['product lines without an amount', job(0, 0), [line(0), line(null)], 20],
    ['products that were not read', job(0, 0), undefined, 20],
    ['a job total that is not known', job(null, 0), [line(10)], 20],
    ['field acres that are not known', job(0, null), [line(10)], 20],
    ['0 acres sprayed, which the server refuses', job(0, 0), [line(10)], 0],
  ])('says nothing for %s', (_case, card, products, sprayed) => {
    expect(noPlannedAcresWarning(card, products, sprayed)).toBeNull();
  });
});
