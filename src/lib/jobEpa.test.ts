import { beforeEach, describe, expect, it, vi } from 'vitest';

// The two reads applyKeptEpa makes: the job (still visible?) and its kept rows for the printed products.
const db = vi.hoisted(() => ({
  job: { data: { id: 'job-1' } as unknown, error: null as unknown },
  kept: { data: [] as unknown[] | null, error: null as unknown },
  keptFilter: [] as unknown[],
  afterKept: () => {},
}));
vi.mock('./db', () => ({
  supabase: {
    from: (table: string) => {
      if (table === 'jobs') return { select: () => ({ eq: () => ({ maybeSingle: async () => db.job }) }) };
      return {
        select: () => ({
          eq: () => ({
            in: async (_column: string, ids: unknown[]) => {
              db.keptFilter = ids;
              const answer = db.kept;
              db.afterKept();
              return answer;
            },
          }),
        }),
      };
    },
  },
}));

import { applyKeptEpa, jobEpaText, overlayKeptLabel, readKeptLabels, stricterMax } from './jobEpa';
import { buildProofDraft, renderProofHtml, renderProofText, type JobProofData, type ProofProduct } from './proofNotification';

const labels = () =>
  new Map([
    ['p-corrected', { epa_registration: '100-9' as string | null }],
    ['p-none', { epa_registration: '200-2' as string | null }],
    ['p-old', { epa_registration: '300-9' as string | null }],
    ['p-open', { epa_registration: '400-4' as string | null }],
  ]);

describe('jobEpaText', () => {
  it('kept number, kept with no number, not recorded, else the catalog', () => {
    expect(jobEpaText({ epa_registration: '100-1', not_recorded: false }, '100-9')).toBe('100-1');
    expect(jobEpaText({ epa_registration: null, not_recorded: false }, '200-2')).toBe('—');
    expect(jobEpaText({ epa_registration: '  ', not_recorded: false }, '200-2')).toBe('—');
    expect(jobEpaText({ epa_registration: null, not_recorded: true }, '300-9')).toBe('Not recorded');
    expect(jobEpaText({ epa_registration: '9-9', not_recorded: true }, '300-9')).toBe('Not recorded');
    expect(jobEpaText(undefined, '400-4')).toBe('400-4');
    expect(jobEpaText(undefined, null)).toBeNull();
  });
});

describe('applyKeptEpa', () => {
  beforeEach(() => {
    db.job = { data: { id: 'job-1' }, error: null };
    db.kept = {
      data: [
        { product_id: 'p-corrected', epa_registration: '100-1', not_recorded: false },
        { product_id: 'p-none', epa_registration: null, not_recorded: false },
        { product_id: 'p-old', epa_registration: null, not_recorded: true },
      ],
      error: null,
    };
  });

  it('replaces the catalog number with the kept one and asks only for the printed products', async () => {
    const m = labels();
    await applyKeptEpa('job-1', m);
    expect([...m.values()].map((l) => l.epa_registration)).toEqual(['100-1', '—', 'Not recorded', '400-4']);
    expect(db.keptFilter).toEqual(['p-corrected', 'p-none', 'p-old', 'p-open']);
  });

  it('aborts when the job stops being visible during the kept read (the read may have come back empty)', async () => {
    const m = labels();
    const visible = [{ data: { id: 'job-1' }, error: null }, { data: null, error: null }];
    db.job = { get data() { return visible[0].data; }, error: null } as never;
    db.kept = { data: [], error: null };
    db.afterKept = () => { visible.shift(); };
    await expect(applyKeptEpa('job-1', m)).rejects.toThrow(/no longer be opened/);
    expect([...m.values()].map((l) => l.epa_registration)).toEqual(['100-9', '200-2', '300-9', '400-4']);
    db.afterKept = () => {};
  });

  it('aborts (never prints the catalog) when the job is no longer visible or the kept rows cannot be read', async () => {
    db.job = { data: null, error: null };
    await expect(applyKeptEpa('job-1', labels())).rejects.toThrow(/no longer be opened/);
    db.job = { data: { id: 'job-1' }, error: null };
    db.kept = { data: null, error: { message: 'boom' } };
    await expect(applyKeptEpa('job-1', labels())).rejects.toEqual({ message: 'boom' });
  });

  it('#2952: kept label values win over a corrected catalog, a kept blank included; no label_source reads the catalog', async () => {
    db.kept = {
      data: [
        { ...KEPT, product_id: 'p-corrected', epa_registration: '100-1', not_recorded: false },
        { ...KEPT, product_id: 'p-none', epa_registration: null, not_recorded: false, rei_hours: null, signal_word: null },
        { ...KEPT, product_id: 'p-old', epa_registration: null, not_recorded: true, label_source: null },
      ],
      error: null,
    };
    const catalog = { rei_hours: 48 as number | null, phi_days: 30 as number | null, signal_word: 'Danger' as string | null };
    const m = new Map([
      ['p-corrected', { epa_registration: '100-9' as string | null, ...catalog }],
      ['p-none', { epa_registration: '200-2' as string | null, ...catalog }],
      ['p-old', { epa_registration: '300-9' as string | null, ...catalog }],
      ['p-open', { epa_registration: '400-4' as string | null, ...catalog }],
    ]);
    await applyKeptEpa('job-1', m);
    expect(m.get('p-corrected')).toEqual({ epa_registration: '100-1', rei_hours: 12, phi_days: 7, signal_word: 'Caution' });
    expect(m.get('p-none')).toEqual({ epa_registration: '—', rei_hours: null, phi_days: 7, signal_word: null });
    expect(m.get('p-old')).toEqual({ epa_registration: 'Not recorded', ...catalog });
    expect(m.get('p-open')).toEqual({ epa_registration: '400-4', ...catalog });
    // Keys the reader never carried are not added.
    expect('max_label_rate' in (m.get('p-corrected') as object)).toBe(false);
  });
});

const KEPT = {
  label_source: 'captured' as string | null,
  rei_hours: 12 as number | null,
  phi_days: 7 as number | null,
  rei_not_applicable: false,
  phi_not_applicable: false,
  signal_word: 'Caution' as string | null,
  max_label_rate: '2.5' as string | null,
  max_label_rate_unit: 'pt' as string | null,
};

describe('applyKeptEpa oneSourcePerRow (#2952 Sol r1)', () => {
  beforeEach(() => {
    db.job = { data: { id: 'job-1' }, error: null };
  });

  it('keeps a cutover_epa_differs product wholly on the catalog (never old number beside new values)', async () => {
    db.kept = {
      data: [
        { ...KEPT, product_id: 'p-moved', epa_registration: '500-1', not_recorded: false, label_source: 'cutover_epa_differs' },
        { ...KEPT, product_id: 'p-kept', epa_registration: '100-1', not_recorded: false },
        { ...KEPT, product_id: 'p-nocopy', epa_registration: '600-1', not_recorded: false, label_source: null },
      ],
      error: null,
    };
    const catalog = { rei_hours: 48 as number | null, phi_days: 30 as number | null, signal_word: 'Danger' as string | null };
    const make = () => new Map([
      ['p-moved', { epa_registration: '500-9' as string | null, ...catalog }],
      ['p-kept', { epa_registration: '100-9' as string | null, ...catalog }],
      ['p-nocopy', { epa_registration: '600-9' as string | null, ...catalog }],
    ]);
    const sheet = make();
    await applyKeptEpa('job-1', sheet, true, { oneSourcePerRow: true });
    expect(sheet.get('p-moved')).toEqual({ epa_registration: '500-9', ...catalog });
    expect(sheet.get('p-nocopy')).toEqual({ epa_registration: '600-9', ...catalog });
    expect(sheet.get('p-kept')).toEqual({ epa_registration: '100-1', rei_hours: 12, phi_days: 7, signal_word: 'Caution' });
    const report = make();
    await applyKeptEpa('job-1', report);
    expect(report.get('p-moved')).toEqual({ epa_registration: '500-1', rei_hours: 12, phi_days: 7, signal_word: 'Caution' });
  });
});

describe('readKeptLabels / overlayKeptLabel (#2952)', () => {
  beforeEach(() => {
    db.job = { data: { id: 'job-1' }, error: null };
  });

  it('returns only products whose row kept label values, max rate as a number', async () => {
    db.kept = {
      data: [
        { ...KEPT, product_id: 'p-a', epa_registration: '1-1', not_recorded: false },
        { ...KEPT, product_id: 'p-b', epa_registration: '2-2', not_recorded: false, label_source: null },
      ],
      error: null,
    };
    const kept = await readKeptLabels('job-1', ['p-a', 'p-b', 'p-a', 'p-c']);
    expect(db.keptFilter).toEqual(['p-a', 'p-b', 'p-c']);
    expect([...kept.keys()]).toEqual(['p-a']);
    expect(kept.get('p-a')).toMatchObject({ rei_hours: 12, max_label_rate: 2.5, max_label_rate_unit: 'pt' });
  });

  it('asks nothing for no products, and aborts when the rows cannot be read', async () => {
    db.keptFilter = ['untouched'];
    expect((await readKeptLabels('job-1', [])).size).toBe(0);
    expect(db.keptFilter).toEqual(['untouched']);
    db.kept = { data: null, error: { message: 'boom' } };
    await expect(readKeptLabels('job-1', ['p-a'])).rejects.toEqual({ message: 'boom' });
  });

  it('moves the max rate and its unit as one pair, a kept blank pair included', () => {
    const kept = { ...KEPT, max_label_rate: null, max_label_rate_unit: null };
    const onlyRate = overlayKeptLabel({ max_label_rate: 4 as number | null }, kept as never);
    expect(onlyRate).toEqual({ max_label_rate: null, max_label_rate_unit: null });
    const untouched = { max_label_rate: 4 as number | null, max_label_rate_unit: 'qt' as string | null };
    expect(overlayKeptLabel(untouched, undefined)).toEqual({ max_label_rate: 4, max_label_rate_unit: 'qt' });
  });
});

describe('proof email EPA line (KI-195)', () => {
  const product = (name: string, extra: Partial<ProofProduct>): ProofProduct => ({
    product_name: name,
    rate_per_acre: 1,
    rate_unit: 'pt',
    rei_hours: null,
    phi_days: null,
    signal_word: null,
    epa_registration: null,
    sort_order: 0,
    ...extra,
  });
  const data = (products: ProofProduct[]): JobProofData => ({
    job_id: 'job-1',
    job_number: 'J-1',
    status: 'completed',
    application_date: '2026-11-20',
    applicator_name: null,
    fields: [],
    products,
    weather: null,
  });

  it('prints the kept number, a dash for no number, Not recorded and an unlocked catalog number in the HTML and text', () => {
    const draft = buildProofDraft(
      data([
        product('Kept', { epa_registration: '100-1', epa_kept: true, epa_not_recorded: false }),
        product('NoNumber', { epa_registration: null, epa_kept: true, epa_not_recorded: false }),
        product('Old & <Co>', { epa_registration: null, epa_kept: true, epa_not_recorded: true }),
        product('Open', { epa_registration: '400-4', epa_kept: false, epa_not_recorded: false }),
        product('OpenBlank', { epa_registration: '  ', epa_kept: false, epa_not_recorded: false }),
      ]),
    );
    expect(draft.products.map((p) => p.epa)).toEqual(['100-1', '—', 'Not recorded', '400-4', null]);
    const html = renderProofHtml({ customerName: 'Farm', draft });
    for (const t of ['EPA Reg. No. 100-1', 'EPA Reg. No. —', 'EPA Reg. No. Not recorded', 'EPA Reg. No. 400-4']) {
      expect(html).toContain(t);
    }
    expect(html.match(/EPA Reg\. No\./g)).toHaveLength(4);
    const text = renderProofText({ customerName: 'Farm', draft });
    expect(text).toContain('    EPA Reg. No. 100-1');
    expect(text).toContain('    EPA Reg. No. —');
    expect(text).toContain('    EPA Reg. No. Not recorded');
    expect(html + text).not.toContain('Unknown');
  });

  it('prints no EPA line from a database that does not yet send epa_kept', () => {
    const draft = buildProofDraft(data([product('Kept', { epa_registration: '100-9' })]));
    expect(draft.products[0].epa).toBeNull();
    expect(renderProofHtml({ customerName: 'Farm', draft })).not.toContain('EPA Reg. No.');
  });
});

describe('stricterMax (#2952 Sol r4/r5)', () => {
  const pair = (max_label_rate: number | null, max_label_rate_unit: string | null) => ({ max_label_rate, max_label_rate_unit });

  it('same unit: the lower max wins, so remaining work cannot pass a stricter corrected max', () => {
    expect(stricterMax(pair(1, 'pt'), pair(2, 'pt'))).toEqual(pair(1, 'pt'));
    expect(stricterMax(pair(2, 'pt'), pair(1, 'pt'))).toEqual(pair(1, 'pt'));
  });

  it('a kept zero, blank or invalid max never replaces a usable catalog max', () => {
    expect(stricterMax(pair(2, 'pt'), pair(0, 'pt'))).toEqual(pair(2, 'pt'));
    expect(stricterMax(pair(2, 'pt'), pair(null, null))).toEqual(pair(2, 'pt'));
    expect(stricterMax(pair(2, 'pt'), pair(Number.NaN, 'pt'))).toEqual(pair(2, 'pt'));
    expect(stricterMax(pair(2, 'pt'), undefined)).toEqual(pair(2, 'pt'));
  });

  it('a usable kept max applies when the catalog has none usable; different units keep the catalog pair', () => {
    expect(stricterMax(pair(null, null), pair(2, 'pt'))).toEqual(pair(2, 'pt'));
    expect(stricterMax(pair(0, 'pt'), pair(2, 'pt'))).toEqual(pair(2, 'pt'));
    expect(stricterMax(pair(3, 'qt'), pair(1, 'pt'))).toEqual(pair(3, 'qt'));
  });
});
