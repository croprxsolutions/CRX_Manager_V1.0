import { describe, it, expect } from 'vitest';
import {
  buildApplicatorSheetData,
  type BuildSheetInput,
  type RawSheetField,
  type RawSheetProduct,
} from './applicatorSheetData';
import { previewAmountText } from './loaderWeights';
import {
  buildMasterMixSummaryData,
  type MasterMixJobInput,
} from './masterMixSummaryData';

const field = (over: Partial<RawSheetField>): RawSheetField => ({
  field_id: 'f',
  field_name: 'Field',
  county: null,
  state: null,
  acres: 0,
  crop: null,
  pest: null,
  sort_order: 0,
  ...over,
});

const product = (over: Partial<RawSheetProduct>): RawSheetProduct => ({
  product_name: 'Product',
  rate_per_acre: null,
  rate_unit: null,
  unit: null,
  total_quantity: null,
  product_form: null,
  rei_hours: null,
  phi_days: null,
  epa_registration: null,
  ...over,
});

const sheet = (over: Partial<BuildSheetInput>) =>
  buildApplicatorSheetData({
    job_number: 'JOB',
    customers: [{ customer_name: 'Acme', account_number: 'A1' }],
    scheduled_date: '2026-06-25',
    scheduled_time: null,
    applicator_name: null,
    vehicle_name: null,
    fields: [],
    products: [],
    loader_comment: null,
    ...over,
  });

/** A master-mix job input from a built sheet, with optional loads inputs (capacity/rate). */
const job = (
  id: string,
  sheetOver: Partial<BuildSheetInput>,
  loads: Partial<Pick<MasterMixJobInput, 'tank_capacity' | 'capacity_unit' | 'carrier_rate_gpa' | 'capacity_source'>> = {},
): MasterMixJobInput => ({
  job_id: id,
  data: sheet(sheetOver),
  tank_capacity: loads.tank_capacity ?? null,
  capacity_unit: loads.capacity_unit ?? 'gal',
  carrier_rate_gpa: loads.carrier_rate_gpa ?? null,
  capacity_source: loads.capacity_source ?? null,
});

describe('buildMasterMixSummaryData — combined per-product mix (criterion 2 + 5)', () => {
  it('keeps a seed quantity without a gallon or pound display', () => {
    const out = buildMasterMixSummaryData([job('j1', { products: [
      product({ product_name: 'Seed', unit: 'Lb', total_quantity: 50, product_form: 'seed' }),
    ] })]);
    expect(out.rows[0]).toMatchObject({ total_quantity: 50, gl_lb_display: '—' });
  });
  it('a single job produces that job’s mix totals verbatim', () => {
    // 2 pt/ac × 100 ac = 200 pt; 200 pt → 25 gal (8 pt per gal).
    const j = job('j1', {
      job_number: 'JOB-1',
      fields: [field({ field_name: 'A', acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    });
    const out = buildMasterMixSummaryData([j]);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]).toMatchObject({
      product_name: 'Roundup',
      unit: 'pt',
      total_quantity: 200,
      total_quantity_display: '200 pt',
      gl_lb_display: '25 gal',
      job_count: 1,
    });
    expect(out.included_jobs.map((r) => r.job_number)).toEqual(['JOB-1']);
    expect(out.excluded_jobs).toEqual([]);
  });

  it('combined mix total = the SUM of each job’s product quantity (criterion 5)', () => {
    // Job 1: 2 pt/ac × 100 ac = 200 pt. Job 2: 3 pt/ac × 80 ac = 240 pt. Sum = 440 pt.
    // 440 pt → 55 gal — RE-DERIVED from the summed 440, not 25+30.
    const j1 = job('j1', {
      job_number: 'JOB-1',
      fields: [field({ field_name: 'A', acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    });
    const j2 = job('j2', {
      job_number: 'JOB-2',
      fields: [field({ field_name: 'B', acres: 80, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 3, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    });
    const out = buildMasterMixSummaryData([j1, j2]);
    const roundup = out.rows.find((r) => r.product_name === 'Roundup')!;
    expect(roundup.total_quantity).toBe(440);
    expect(roundup.total_quantity).toBe(200 + 240); // hand-verified sum
    expect(roundup.total_quantity_display).toBe('440 pt');
    expect(roundup.gl_lb_display).toBe('55 gal'); // re-derived from the combined sum
    expect(roundup.job_count).toBe(2);
  });

  it('keeps the SAME product in DIFFERENT units on separate lines (never mixes units)', () => {
    const j1 = job('j1', {
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Atrazine', rate_per_acre: 1, rate_unit: 'qt', unit: 'qt', product_form: 'liquid' })], // 100 qt
    });
    const j2 = job('j2', {
      fields: [field({ acres: 10, sort_order: 0 })],
      products: [product({ product_name: 'Atrazine', rate_per_acre: 2, rate_unit: 'gal', unit: 'gal', product_form: 'liquid' })], // 20 gal
    });
    const out = buildMasterMixSummaryData([j1, j2]);
    const lines = out.rows.filter((r) => r.product_name === 'Atrazine');
    expect(lines).toHaveLength(2);
    expect(lines.find((r) => r.unit === 'qt')!.total_quantity).toBe(100);
    expect(lines.find((r) => r.unit === 'gal')!.total_quantity).toBe(20);
  });

  it('re-derives a DRY product’s lb-equivalent from the combined sum', () => {
    // 200 lb + 120 lb = 320 lb.
    const j1 = job('j1', { fields: [field({ acres: 40, sort_order: 0 })], products: [product({ product_name: 'AMS', rate_per_acre: 5, rate_unit: 'lb', unit: 'lb', product_form: 'dry' })] });
    const j2 = job('j2', { fields: [field({ acres: 60, sort_order: 0 })], products: [product({ product_name: 'AMS', rate_per_acre: 2, rate_unit: 'lb', unit: 'lb', product_form: 'dry' })] });
    const out = buildMasterMixSummaryData([j1, j2]);
    const ams = out.rows.find((r) => r.product_name === 'AMS')!;
    expect(ams.total_quantity).toBe(320);
    expect(ams.gl_lb_display).toBe('320 lb');
  });

  it('omits gal/lb (—) on a product_form conflict (null treated as distinct) but still sums', () => {
    const liquidJob = job('j1', { fields: [field({ acres: 100, sort_order: 0 })], products: [product({ product_name: 'Mystery', rate_per_acre: 1, rate_unit: 'oz', unit: 'oz', product_form: 'liquid' })] }); // 100 oz
    const nullJob = job('j2', { fields: [field({ acres: 100, sort_order: 0 })], products: [product({ product_name: 'Mystery', rate_per_acre: 16, rate_unit: 'oz', unit: 'oz', product_form: null })] }); // 1600 oz
    const out = buildMasterMixSummaryData([liquidJob, nullJob]);
    const m = out.rows.find((r) => r.product_name === 'Mystery')!;
    expect(m.total_quantity).toBe(1700);
    expect(m.gl_lb_display).toBe('—');
  });
});

describe('buildMasterMixSummaryData — per-capacity loads grouping (criterion 3 + 6)', () => {
  it('SAME-capacity + same-rate jobs combine into ONE loads block (criterion 3)', () => {
    // Two jobs, both 1000-gal tank @ 10 gal/ac. Job1: 100 ac → 1000 gal spray (1 load).
    // Job2: 100 ac → 1000 gal spray. Combined 200 ac → 2000 gal → 2 loads in ONE group.
    const j1 = job('j1', {
      job_number: 'JOB-1',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })], // 200 pt
    }, { tank_capacity: 1000, carrier_rate_gpa: 10, capacity_source: 'Sprayer A' });
    const j2 = job('j2', {
      job_number: 'JOB-2',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })], // 200 pt
    }, { tank_capacity: 1000, carrier_rate_gpa: 10, capacity_source: 'Sprayer A' });

    const out = buildMasterMixSummaryData([j1, j2]);
    expect(out.mixed_capacities).toBe(false);
    expect(out.load_groups).toHaveLength(1);
    const g = out.load_groups[0];
    expect(g.tank_capacity).toBe(1000);
    expect(g.carrier_rate_gpa).toBe(10);
    expect(g.total_acres).toBe(200);
    expect(g.worksheet.valid).toBe(true);
    expect(g.worksheet.spray_volume).toBe(2000);
    expect(g.worksheet.loads_count).toBe(2);
    expect(g.job_numbers).toEqual(['JOB-1', 'JOB-2']);
    // The group's combined product total = the sum of both jobs (200 + 200 = 400 pt),
    // and the per-load split sums back to that total.
    const loadSum = g.worksheet.loads.reduce((s, l) => s + (l.products[0]?.amount ?? 0), 0);
    expect(Math.round(loadSum * 10000) / 10000).toBe(400);
  });

  it('DIFFERENT capacities are GROUPED separately and NEVER averaged (criterion 6)', () => {
    const big = job('j1', {
      job_number: 'JOB-1',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'P', rate_per_acre: 1, rate_unit: 'gal', unit: 'gal', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const small = job('j2', {
      job_number: 'JOB-2',
      fields: [field({ acres: 50, sort_order: 0 })],
      products: [product({ product_name: 'P', rate_per_acre: 1, rate_unit: 'gal', unit: 'gal', product_form: 'liquid' })],
    }, { tank_capacity: 500, carrier_rate_gpa: 10 });

    const out = buildMasterMixSummaryData([big, small]);
    // Combined mix is still ONE sum across both jobs.
    expect(out.rows.find((r) => r.product_name === 'P')!.total_quantity).toBe(150);
    // But loads are TWO groups — one per capacity — never averaged into a fake 750.
    expect(out.mixed_capacities).toBe(true);
    expect(out.load_groups).toHaveLength(2);
    const caps = out.load_groups.map((g) => g.tank_capacity).sort((a, b) => a - b);
    expect(caps).toEqual([500, 1000]);
    // No group's capacity is the average (750) of the two distinct capacities.
    expect(out.load_groups.every((g) => g.tank_capacity !== 750)).toBe(true);
    // Each group covers only its own job.
    const g1000 = out.load_groups.find((g) => g.tank_capacity === 1000)!;
    const g500 = out.load_groups.find((g) => g.tank_capacity === 500)!;
    expect(g1000.job_numbers).toEqual(['JOB-1']);
    expect(g500.job_numbers).toEqual(['JOB-2']);
  });

  it('DIFFERENT carrier rates at the SAME capacity also group separately', () => {
    const a = job('j1', { job_number: 'JOB-1', fields: [field({ acres: 100, sort_order: 0 })], products: [product({ product_name: 'P', rate_per_acre: 1, rate_unit: 'gal', unit: 'gal', product_form: 'liquid' })] }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const b = job('j2', { job_number: 'JOB-2', fields: [field({ acres: 100, sort_order: 0 })], products: [product({ product_name: 'P', rate_per_acre: 1, rate_unit: 'gal', unit: 'gal', product_form: 'liquid' })] }, { tank_capacity: 1000, carrier_rate_gpa: 20 });
    const out = buildMasterMixSummaryData([a, b]);
    expect(out.load_groups).toHaveLength(2);
    expect(out.mixed_capacities).toBe(true);
  });

  it('same capacity+rate but DIFFERENT recipes do NOT merge — separate groups, no cross-contamination (Codex P1)', () => {
    // Both jobs: 1000 gal @ 10 gal/ac, 100 ac → 1000 gal → 1 load each. But Job A carries
    // ONLY Roundup and Job B carries ONLY Atrazine. Merging would split BOTH products across
    // both loads, telling the loader to put Atrazine in Job A's tank. They must stay separate.
    const a = job('jA', {
      job_number: 'JOB-A',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const b = job('jB', {
      job_number: 'JOB-B',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Atrazine', rate_per_acre: 1, rate_unit: 'qt', unit: 'qt', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });

    const out = buildMasterMixSummaryData([a, b]);
    // Combined MIX still sums both jobs into one table (each its own product line).
    expect(out.rows.map((r) => r.product_name).sort()).toEqual(['Atrazine', 'Roundup']);
    // But loads are TWO groups (different recipes), each covering only its own job, and each
    // group carries ONLY its own product — never the other job's.
    expect(out.load_groups).toHaveLength(2);
    expect(out.mixed_capacities).toBe(true);
    const gA = out.load_groups.find((g) => g.job_numbers.includes('JOB-A'))!;
    const gB = out.load_groups.find((g) => g.job_numbers.includes('JOB-B'))!;
    expect(gA.job_numbers).toEqual(['JOB-A']);
    expect(gB.job_numbers).toEqual(['JOB-B']);
    // Group A's only product across its loads is Roundup; group B's is Atrazine.
    expect(new Set(gA.worksheet.loads.flatMap((l) => l.products.map((p) => p.product_name)))).toEqual(new Set(['Roundup']));
    expect(new Set(gB.worksheet.loads.flatMap((l) => l.products.map((p) => p.product_name)))).toEqual(new Set(['Atrazine']));
  });

  it('same capacity+rate AND identical recipe DO merge into one combined plan (the real master-mix win)', () => {
    const a = job('jA', {
      job_number: 'JOB-A',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const b = job('jB', {
      job_number: 'JOB-B',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const out = buildMasterMixSummaryData([a, b]);
    expect(out.load_groups).toHaveLength(1);
    expect(out.mixed_capacities).toBe(false);
    expect(out.load_groups[0].job_numbers).toEqual(['JOB-A', 'JOB-B']);
  });

  it('same capacity+rate+product but DIFFERENT per-acre rate do NOT merge (per-load split would smear)', () => {
    const a = job('jA', {
      job_number: 'JOB-A',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const b = job('jB', {
      job_number: 'JOB-B',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 3, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const out = buildMasterMixSummaryData([a, b]);
    expect(out.load_groups).toHaveLength(2);
  });

  it('QUANTITY-ONLY lines (rate_per_acre null) split by EFFECTIVE per-acre concentration (Codex P2)', () => {
    // Both jobs carry Roundup as a HAND-ENTERED total (rate_per_acre null) on 100 ac, but
    // Job A's total is 100 pt (1 pt/ac effective) and Job B's is 200 pt (2 pt/ac effective).
    // A naive rate-only signature collapses both null rates to "na" and merges them, smearing
    // 300 pt across both loads as two 150-pt loads. The effective-rate signature keeps them
    // in SEPARATE groups (1 pt/ac vs 2 pt/ac), each with its own correct per-load amount.
    const a = job('jA', {
      job_number: 'JOB-A',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: null, total_quantity: 100, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const b = job('jB', {
      job_number: 'JOB-B',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: null, total_quantity: 200, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const out = buildMasterMixSummaryData([a, b]);
    // Combined mix still sums to 300 pt across both jobs.
    expect(out.rows.find((r) => r.product_name === 'Roundup')!.total_quantity).toBe(300);
    // But loads are TWO groups (different effective concentration), each with its own total.
    expect(out.load_groups).toHaveLength(2);
    const gA = out.load_groups.find((g) => g.job_numbers.includes('JOB-A'))!;
    const gB = out.load_groups.find((g) => g.job_numbers.includes('JOB-B'))!;
    const totalIn = (g: typeof gA) => g.worksheet.loads.reduce((s, l) => s + (l.products[0]?.amount ?? 0), 0);
    expect(Math.round(totalIn(gA) * 10000) / 10000).toBe(100); // Job A's own 100 pt
    expect(Math.round(totalIn(gB) * 10000) / 10000).toBe(200); // Job B's own 200 pt
  });

  /** One 1,000 gal tank; the total is in gallons while the rate is in fluid ounces, as the job screen saves it. */
  const gallonJob = (name: string, acres: number, rate: number, total: number, rate_unit = 'fl oz/ac', driver?: 'rate' | 'qty') => job(name, {
    job_number: name,
    fields: [field({ acres })],
    products: [product({ product_name: 'Trace', rate_per_acre: rate, rate_unit, driver, total_quantity: total, unit: 'gal', product_form: 'liquid' })],
  }, { tank_capacity: 1000, carrier_rate_gpa: 10 });

  it('STOCK: small ounce rates totalled in gallons stay apart, so neither tank gets the average', () => {
    const out = buildMasterMixSummaryData([gallonJob('A', 100, 0.52, 0.4063), gallonJob('B', 100, 0.53, 0.4141)]);
    expect(out.load_groups.map((g) => g.worksheet.loads[0].products[0].amount)).toEqual([0.4063, 0.4141]);
  });

  it('jobs at one rate combine: made from a quote with 2-decimal totals, a small one, or on long acreage', () => {
    const groups = (...jobs: ReturnType<typeof gallonJob>[]) => buildMasterMixSummaryData(jobs).load_groups.length;
    expect(groups(gallonJob('A', 33, 22, 5.67), gallonJob('B', 50, 22, 8.59))).toBe(1);
    expect(groups(gallonJob('A', 6, 0.25, 0.0117, 'fl oz/ac', 'rate'), gallonJob('B', 100, 0.25, 0.1953, 'fl oz/ac', 'rate'))).toBe(1);
    expect(groups(gallonJob('A', 33.33333, 20, 666.6666, 'gal/ac', 'rate'), gallonJob('B', 80, 20, 1600, 'gal/ac', 'rate'))).toBe(1);
    // Only a 2-decimal total can be a quote's: these two really differ by 1.8%.
    expect(groups(gallonJob('A', 4, 16, 0.4955), gallonJob('B', 4, 16, 0.5045))).toBe(2);
    // A total typed by the office is still compared as the total it is.
    expect(groups(gallonJob('A', 33, 22, 5.67, 'fl oz/ac', 'qty'), gallonJob('B', 50, 22, 8.59, 'fl oz/ac', 'qty'))).toBe(2);
  });

  it('STOCK: a job whose saved total is over half a percent from its rate loads on its own', () => {
    // 1 fl oz/ac on 0.1 ac is saved as 0.0008 gal. Sharing a tank with 9.9 ac it would get 0.00078.
    const out = buildMasterMixSummaryData([gallonJob('A', 0.1, 1, 0.0008, 'fl oz/ac', 'rate'), gallonJob('B', 9.9, 1, 0.0773, 'fl oz/ac', 'rate')]);
    expect(out.load_groups.map((g) => g.job_numbers)).toEqual([['A'], ['B']]);
  });

  it('STOCK: two jobs whose saved totals are off their rate by the same share still load on their own', () => {
    const out = buildMasterMixSummaryData([gallonJob('A', 0.1, 1, 0.0008, 'fl oz/ac', 'rate'), gallonJob('B', 0.2, 1, 0.0016, 'fl oz/ac', 'rate')]);
    expect(out.load_groups.map((g) => g.job_numbers)).toEqual([['A'], ['B']]);
    // The office typed these totals, so the same amount per acre is the same mix.
    const typed = buildMasterMixSummaryData([gallonJob('A', 0.1, 1, 0.0008, 'fl oz/ac', 'qty'), gallonJob('B', 0.2, 1, 0.0016, 'fl oz/ac', 'qty')]);
    expect(typed.load_groups.map((g) => g.job_numbers)).toEqual([['A', 'B']]);
  });

  it('two half-sprayed jobs from one quote still combine by their same amount per acre, near their rate but not to 2 decimals', () => {
    // 5.67 gal quoted for 33 ac at 22 fl oz/ac, half of it sprayed.
    const half = (name: string) => gallonJob(name, 16.5, 22, 2.835);
    expect(buildMasterMixSummaryData([half('A'), half('B')]).load_groups).toHaveLength(1);
  });

  it('STOCK: an older total with more than 4 decimals reaches the loads as it was saved', () => {
    const [group] = buildMasterMixSummaryData([gallonJob('A', 5, 0.1011, 0.00395, 'fl oz/ac', 'qty')]).load_groups;
    // Printed, the load would read 0.004: 1.27% over, which the job's own worksheet refuses.
    expect(previewAmountText(group.worksheet, 0, group.worksheet.loads[0])).toBe('Too small per load');
    // Two of them add up to a total that rounds well, but neither job's own dose does.
    const two = buildMasterMixSummaryData([gallonJob('A', 5, 0.1011, 0.00395, 'fl oz/ac', 'qty'), gallonJob('B', 10, 0.1011, 0.0079, 'fl oz/ac', 'qty')]);
    expect(two.load_groups.map((g) => g.job_numbers)).toEqual([['A'], ['B']]);
    // The total to mix adds the totals as saved, as the loads do, not ten times 0.004.
    const ten = buildMasterMixSummaryData(Array.from({ length: 10 }, (_, i) => gallonJob(`J${i}`, 5, 0.1011, 0.00395, 'fl oz/ac', 'qty')));
    expect(ten.rows[0].total_quantity).toBe(0.0395);
    const [boundary] = buildMasterMixSummaryData([gallonJob('A', 5, 80, 3.14124999996, 'fl oz/ac', 'qty')]).load_groups;
    expect(previewAmountText(boundary.worksheet, 0, boundary.worksheet.loads[0])).toBe('3.1412');
    const [normal] = buildMasterMixSummaryData([gallonJob('A', 5, 12.8, 0.50004, 'fl oz/ac', 'qty')]).load_groups;
    expect(previewAmountText(normal.worksheet, 0, normal.worksheet.loads[0])).toBe('0.5');
  });

  it('STOCK: two typed totals that differ only past the ninth digit per acre stay apart', () => {
    const out = buildMasterMixSummaryData([gallonJob('A', 200, 19.9111, 31.1099, 'fl oz/ac', 'qty'), gallonJob('B', 201.82, 19.9103, 31.393, 'fl oz/ac', 'qty')]);
    expect(out.load_groups).toHaveLength(2);
    // The same totals per acre to 13 digits, but not the same.
    const close = buildMasterMixSummaryData([gallonJob('A', 1000.0001, 128, 1000.0002, 'fl oz/ac', 'qty'), gallonJob('B', 1000.0002, 128, 1000.0003, 'fl oz/ac', 'qty')]);
    expect(close.load_groups).toHaveLength(2);
    const same = buildMasterMixSummaryData([gallonJob('A', 30, 12.8, 3, 'fl oz/ac', 'qty'), gallonJob('B', 70, 12.8, 7, 'fl oz/ac', 'qty')]);
    expect(same.load_groups).toHaveLength(1);
  });

  it('the same ounce rate on different acres still combines, although its gallon totals are rounded', () => {
    const out = buildMasterMixSummaryData([gallonJob('A', 100, 0.52, 0.4063), gallonJob('B', 37, 0.52, 0.1503)]);
    expect(out.load_groups.map((g) => g.job_numbers)).toEqual([['A', 'B']]);
  });

  it('STOCK: tiny totals whose worked-out rates round alike stay apart', () => {
    const tiny = (name: string, total: number) => gallonJob(name, 5, 0.0002, total, 'qt/ac');
    expect(buildMasterMixSummaryData([tiny('A', 0.0002), tiny('B', 0.0003)]).load_groups).toHaveLength(2);
  });

  it('STOCK: two typed totals stay apart although both work out to the same rounded rate', () => {
    // 1.5149 and 1.5151 gal on 300 ac are both 0.6464 fl oz/ac. Combined, each tank would get 1.5150.
    const typed = (name: string, total: number) => gallonJob(name, 300, 0.6464, total, 'fl oz/ac', 'qty');
    const out = buildMasterMixSummaryData([typed('A', 1.5149), typed('B', 1.5151), typed('C', 1.5149)]);
    expect(out.load_groups.map((g) => g.job_numbers)).toEqual([['A', 'C'], ['B']]);
  });

  it('a partly sprayed job, whose total is rounded twice, still combines with the same rate', () => {
    // 0.4063 gal for 52 acres, 26 of them sprayed: 0.2032 gal, where 1 fl oz/ac gives 0.203125.
    const out = buildMasterMixSummaryData([gallonJob('A', 26, 1, 0.2032), gallonJob('B', 100, 1, 0.7813)]);
    expect(out.load_groups.map((g) => g.job_numbers)).toEqual([['A', 'B']]);
  });

  it('STOCK: a rate that does not account for its total is ignored, so the loads follow the totals', () => {
    const out = buildMasterMixSummaryData([gallonJob('A', 100, 0.52, 0.4063), gallonJob('B', 100, 0.52, 0.8126)]);
    expect(out.load_groups).toHaveLength(2);
  });

  it('QUANTITY-ONLY lines with the SAME effective concentration DO merge (one valid batch)', () => {
    // Both hand-entered 100 pt on 100 ac (1 pt/ac each) → same effective concentration → merge.
    const a = job('jA', { job_number: 'JOB-A', fields: [field({ acres: 100, sort_order: 0 })], products: [product({ product_name: 'Roundup', rate_per_acre: null, total_quantity: 100, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })] }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const b = job('jB', { job_number: 'JOB-B', fields: [field({ acres: 100, sort_order: 0 })], products: [product({ product_name: 'Roundup', rate_per_acre: null, total_quantity: 100, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })] }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const out = buildMasterMixSummaryData([a, b]);
    expect(out.load_groups).toHaveLength(1);
    expect(out.load_groups[0].job_numbers).toEqual(['JOB-A', 'JOB-B']);
  });

  it('a job MISSING a tank capacity is noted (loads not planned) but its mix is STILL counted', () => {
    const withCap = job('j1', {
      job_number: 'JOB-1',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })], // 200 pt
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const noCap = job('j2', {
      job_number: 'JOB-2',
      fields: [field({ acres: 50, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })], // 100 pt
    }, { tank_capacity: null, carrier_rate_gpa: 10 });

    const out = buildMasterMixSummaryData([withCap, noCap]);
    // The combined mix INCLUDES the no-capacity job (200 + 100 = 300 pt).
    expect(out.rows.find((r) => r.product_name === 'Roundup')!.total_quantity).toBe(300);
    expect(out.rows.find((r) => r.product_name === 'Roundup')!.job_count).toBe(2);
    // The no-capacity job is in the no-load list (NOT silently in a load group).
    expect(out.no_load_jobs.map((j) => j.job_number)).toEqual(['JOB-2']);
    expect(out.no_load_jobs[0].reason).toMatch(/capacity/i);
    // The capacity'd job still has its own loads group, covering only itself.
    expect(out.load_groups).toHaveLength(1);
    expect(out.load_groups[0].job_numbers).toEqual(['JOB-1']);
  });

  it('a job whose capacity could NOT be READ is noted "could not read" (not "enter capacity")', () => {
    // Codex P2: a failed capacity/rate read must NOT masquerade as the user leaving it
    // blank. The mix is still summed; the no-load reason says it could not be read.
    const unreadable = job('j1', {
      job_number: 'JOB-1',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'P', rate_per_acre: 1, rate_unit: 'gal', unit: 'gal', product_form: 'liquid' })],
    }, { tank_capacity: null, carrier_rate_gpa: null });
    unreadable.loads_unreadable = true;
    const out = buildMasterMixSummaryData([unreadable]);
    expect(out.rows.find((r) => r.product_name === 'P')!.total_quantity).toBe(100); // mix still counted
    expect(out.load_groups).toHaveLength(0);
    expect(out.no_load_jobs).toHaveLength(1);
    expect(out.no_load_jobs[0].reason).toMatch(/could not read/i);
    expect(out.no_load_jobs[0].reason).not.toMatch(/enter the sprayer/i);
  });

  it('a job MISSING a carrier rate is noted (loads need a rate) but mix still counted', () => {
    const noRate = job('j1', {
      job_number: 'JOB-1',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'P', rate_per_acre: 1, rate_unit: 'gal', unit: 'gal', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: null });
    const out = buildMasterMixSummaryData([noRate]);
    expect(out.rows.find((r) => r.product_name === 'P')!.total_quantity).toBe(100);
    expect(out.load_groups).toHaveLength(0);
    expect(out.no_load_jobs.map((j) => j.job_number)).toEqual(['JOB-1']);
    expect(out.no_load_jobs[0].reason).toMatch(/carrier rate/i);
  });
});

describe('buildMasterMixSummaryData — product/unit key collisions (Codex P2)', () => {
  it('does NOT collapse "Roundup fl"+"oz" with "Roundup"+"fl oz" (space in name/unit)', () => {
    // A space-joined key would make both produce "roundup fl oz" and silently sum two
    // different products. The NUL-delimited key keeps them on separate lines.
    const j = job('j1', {
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [
        product({ product_name: 'Roundup fl', rate_per_acre: 1, rate_unit: 'oz', unit: 'oz', product_form: 'liquid' }), // "Roundup fl" + "oz"
        product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'fl oz', unit: 'fl oz', product_form: 'liquid' }), // "Roundup" + "fl oz"
      ],
    });
    const out = buildMasterMixSummaryData([j]);
    // Two DISTINCT lines, not one collapsed sum.
    expect(out.rows).toHaveLength(2);
    const a = out.rows.find((r) => r.product_name === 'Roundup fl' && r.unit === 'oz')!;
    const b = out.rows.find((r) => r.product_name === 'Roundup' && r.unit === 'fl oz')!;
    expect(a.total_quantity).toBe(100); // 1 × 100
    expect(b.total_quantity).toBe(200); // 2 × 100
  });
});

describe('buildMasterMixSummaryData — included/excluded accounting (never undercount)', () => {
  it('lists excluded jobs separately and never folds them into the totals', () => {
    const j1 = job('j1', {
      job_number: 'JOB-1',
      fields: [field({ acres: 100, sort_order: 0 })],
      products: [product({ product_name: 'Roundup', rate_per_acre: 2, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })],
    }, { tank_capacity: 1000, carrier_rate_gpa: 10 });
    const out = buildMasterMixSummaryData(
      [j1],
      [{ job_id: 'jX', job_number: 'JOB-9', reason: 'Could not resolve billed customers' }],
    );
    expect(out.included_jobs.map((r) => r.job_number)).toEqual(['JOB-1']);
    expect(out.excluded_jobs).toHaveLength(1);
    expect(out.excluded_jobs[0]).toMatchObject({ job_number: 'JOB-9', reason: 'Could not resolve billed customers' });
    expect(out.rows.find((r) => r.product_name === 'Roundup')!.job_count).toBe(1);
  });

  it('carries customer labels and summed batch acres for the included-jobs list', () => {
    const j1 = job('j1', { job_number: 'JOB-1', customers: [{ customer_name: 'Green Acres', account_number: 'G1' }], fields: [field({ acres: 30, sort_order: 0 })], products: [product({ product_name: 'P', rate_per_acre: 1, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })] }, { tank_capacity: 500, carrier_rate_gpa: 10 });
    const j2 = job('j2', { job_number: 'JOB-2', customers: [{ customer_name: 'Sunrise', account_number: 'S1' }], fields: [field({ acres: 70, sort_order: 0 })], products: [product({ product_name: 'P', rate_per_acre: 1, rate_unit: 'pt', unit: 'pt', product_form: 'liquid' })] }, { tank_capacity: 500, carrier_rate_gpa: 10 });
    const out = buildMasterMixSummaryData([j1, j2]);
    expect(out.total_acres).toBe(100);
    expect(out.included_jobs.map((r) => r.customer_label)).toEqual(['Green Acres', 'Sunrise']);
  });

  it('empty selection yields no rows, no loads, no totals (caller guards the no-selection case)', () => {
    const out = buildMasterMixSummaryData([]);
    expect(out.rows).toEqual([]);
    expect(out.load_groups).toEqual([]);
    expect(out.no_load_jobs).toEqual([]);
    expect(out.included_jobs).toEqual([]);
    expect(out.distinct_product_lines).toBe(0);
    expect(out.total_acres).toBe(0);
    expect(out.mixed_capacities).toBe(false);
  });
});

describe('buildMasterMixSummaryData — DM-2 product weights (sheet 4.3)', () => {
  const units = {
    factors: { lb: { kind: 'weight' as const, factor: 1 }, gal: { kind: 'volume' as const, factor: 1 }, qt: { kind: 'volume' as const, factor: 0.25 } },
    ambiguous: [],
  };
  const density = (lb: number) => ({ kind: 'density' as const, lb_per_unit: lb, per_unit: 'Gal', product_form: 'liquid' as const });
  const weights = { byProductId: { p1: density(10), p2: density(8) }, units };
  const capacity = { tank_capacity: 100, carrier_rate_gpa: 10 };
  const liquid = (over: Partial<RawSheetProduct>) => product({ product_form: 'liquid', ...over });

  it('weighs each job line on its own and adds them; a product in two units stays two rows', () => {
    const out = buildMasterMixSummaryData([
      job('j1', { products: [liquid({ product_id: 'p1', product_name: 'Alpha', unit: 'Gal', total_quantity: 2 })] }),
      job('j2', { products: [liquid({ product_id: 'p1', product_name: 'Alpha', unit: 'gal', total_quantity: 3 }),
        liquid({ product_id: 'p1', product_name: 'Alpha', unit: 'Qt', total_quantity: 4 })] }),
    ], [], weights);
    expect(out.rows.map((r) => [r.unit, r.total_quantity, r.weight_text])).toEqual([['Gal', 5, '50.00 lb'], ['Qt', 4, '10.00 lb']]);
    expect(out.weights_caption).toBe('Weights use the current approved weights.');
  });

  it('combines by product, so two products sharing a name stay separate rows with their own weights', () => {
    const out = buildMasterMixSummaryData([
      job('j1', { fields: [field({ acres: 10 })], products: [liquid({ product_id: 'p1', product_name: 'Same', unit: 'gal', total_quantity: 1 })] }, capacity),
      job('j2', { fields: [field({ acres: 10 })], products: [liquid({ product_id: 'p2', product_name: 'Same', unit: 'gal', total_quantity: 1 })] }, capacity),
    ], [], weights);
    expect(out.rows.map((r) => r.weight_text).sort()).toEqual(['10.00 lb', '8.00 lb']);
    // The printout tells the two apart, in the totals table and in the load table.
    expect(out.rows.map((r) => r.product_name).sort()).toEqual(['Same (product 1)', 'Same (product 2)']);
    // Same name, unit and rate but different products: separate load groups, never mixed in one tank.
    expect(out.load_groups).toHaveLength(2);
    for (const g of out.load_groups) {
      expect(g.worksheet.loads.every((l) => l.products.length === 1)).toBe(true);
      expect(g.job_numbers).toHaveLength(1);
    }
  });

  it('names a product with no weight and withholds its load total; the amounts still print', () => {
    const noWeight = { byProductId: { p1: { kind: 'none' as const, none_reason: 'no_parent' as const } }, units };
    const out = buildMasterMixSummaryData([job('j1', { fields: [field({ acres: 20 })],
      products: [liquid({ product_id: 'p1', product_name: 'Alpha', unit: 'gal', total_quantity: 4 })] }, capacity)], [], noWeight);
    expect(out.rows[0]).toMatchObject({ total_quantity: 4, weight_text: 'Not shown: put Alpha in a parent to record its weight' });
    const loads = out.load_groups[0].weights!.loads;
    expect(loads).toHaveLength(2);
    expect(loads[0].cells[0].amountCell).toBe('2');
    expect(loads[0].totalLb).toBeNull();
  });

  it('weighs older totals as saved, the same amounts the row adds up', () => {
    const out = buildMasterMixSummaryData(Array.from({ length: 10 }, (_, i) =>
      job(`j${i}`, { products: [liquid({ product_id: 'p1', product_name: 'Alpha', unit: 'Gal', total_quantity: 0.0395 / 10 })] })), [], weights);
    // Ten lots of 0.00395 Gal at 10 lb per Gal; rounded first, they would weigh 0.400 lb.
    expect(out.rows[0]).toMatchObject({ total_quantity: 0.0395, weight_text: '0.395 lb' });
  });

  it('gives each load its product weight through the loader helper', () => {
    const out = buildMasterMixSummaryData([
      job('j1', { fields: [field({ acres: 10 })], products: [liquid({ product_id: 'p1', product_name: 'Alpha', unit: 'gal', total_quantity: 3 })] }, capacity),
      job('j2', { fields: [field({ acres: 10 })], products: [liquid({ product_id: 'p1', product_name: 'Alpha', unit: 'gal', total_quantity: 3 })] }, capacity),
    ], [], weights);
    expect(out.load_groups).toHaveLength(1);
    const loads = out.load_groups[0].weights!.loads;
    // 20 ac × 10 gal/ac = 200 gal in 2 loads of 100; 6 gal of Alpha → 3 gal (30 lb) per load.
    expect(loads.map((l) => [l.cells[0].amountCell, l.cells[0].weightText, l.totalLb])).toEqual([['3', '30.00 lb', 30], ['3', '30.00 lb', 30]]);
    expect(out.rows[0].weight_text).toBe('60.00 lb');
  });

  it('prints the reason in every weight row when weights could not be read, keeping amounts and loads', () => {
    const out = buildMasterMixSummaryData([job('j1', { fields: [field({ acres: 20 })],
      products: [liquid({ product_id: 'p1', product_name: 'Alpha', unit: 'gal', total_quantity: 4 })] }, capacity)], [],
    { unavailable: 'Too many products to weigh at once: select fewer jobs' });
    expect(out.rows[0]).toMatchObject({ total_quantity: 4, weight_text: 'Too many products to weigh at once: select fewer jobs' });
    expect(out.weights_caption).toBe('Too many products to weigh at once: select fewer jobs');
    expect(out.load_groups[0].worksheet.loads_count).toBe(2);
    expect(out.load_groups[0].weights).toBeUndefined();
  });

  it('leaves the summary as it was when no weights are passed', () => {
    const out = buildMasterMixSummaryData([job('j1', { products: [liquid({ product_id: 'p1', unit: 'gal', total_quantity: 1 })] })]);
    expect(out.rows[0].weight_text).toBeUndefined();
    expect(out.weights_caption).toBeNull();
  });
});
