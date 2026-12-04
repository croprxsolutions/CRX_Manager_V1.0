import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  job: { data: { id: 'job-1' } as unknown, error: null as unknown },
  kept: { data: [] as unknown[] | null, error: null as unknown },
  keptFilter: [] as unknown[],
  afterKept: () => {},
  history: { data: [] as { product_id: string }[] | null, error: null as unknown },
  historyProduct: vi.fn(),
  historyAfter: vi.fn(),
  historyLimit: vi.fn(),
}));
vi.mock('./db', () => ({
  supabase: {
    from: (table: string) => {
      if (table === 'jobs') return { select: () => ({ eq: () => ({ maybeSingle: async () => db.job }) }) };
      if (table === 'product_label_value_history') {
        return { select: () => ({ eq: (column: string, productId: string) => {
          db.historyProduct(column, productId);
          const ordering: string[] = [];
          const query = {
            gt: (column: string, time: string) => {
              db.historyAfter(column, time);
              return query;
            },
            order: (column: string) => {
              ordering.push(column);
              return query;
            },
            limit: async (size: number) => {
              db.historyLimit(productId, ordering, size);
              return { ...db.history, data: db.history.data?.filter((row) => row.product_id === productId).slice(0, size) ?? null };
            },
          };
          return query;
        } }) };
      }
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

import { applyKeptEpa, jobEpaText } from './jobEpa';
import { normalizeEpaRegistration } from './epaRegistrationStatus';
import { buildProofDraft, renderProofHtml, renderProofText, type JobProofData, type ProofProduct } from './proofNotification';

const label = (epa_registration: string | null, rei_hours: number | null = 48, phi_days: number | null = 21) => ({
  epa_registration, rei_hours, phi_days,
});
const labels = () => new Map([
  ['p-corrected', label('100-9')],
  ['p-none', label('200-2')],
  ['p-old', label('300-9')],
  ['p-open', label('400-4')],
]);
const keptAt = '2027-04-17T09:00:00.123456+00:00';
const historyRow = (epa: string | null, rei: number | null, phi: number | null, id = 'p-corrected') => ({
  product_id: id, ...label(epa, rei, phi), signal_word: null as string | null,
  rei_not_applicable: false, phi_not_applicable: false,
});
const setHistory = (...data: ReturnType<typeof historyRow>[]) => {
  db.history = { data, error: null };
};

describe('EPA identity key used by the label-clear trigger', () => {
  it.each([
    ['524 - 475', '524-475'],
    ['\t524 - 475\r\n', '524-475'],
    [' ab-Cd ', 'AB-CD'],
    ['524–475', '524–475'],
    [' \t\r\n', null],
    [null, null],
  ])('normalizes %j to %j like SQL', (input, expected) => {
    expect(normalizeEpaRegistration(input)).toBe(expected);
  });
});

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
    db.historyProduct.mockClear();
    db.historyAfter.mockClear();
    db.historyLimit.mockClear();
    setHistory();
    db.kept = {
      data: [
        { product_id: 'p-corrected', epa_registration: '100-1', not_recorded: false, recorded_at: keptAt },
        { product_id: 'p-none', epa_registration: null, not_recorded: false, recorded_at: keptAt },
        { product_id: 'p-old', epa_registration: null, not_recorded: true, recorded_at: keptAt },
      ],
      error: null,
    };
  });

  it('uses catalog intervals when there is no history, and looks up only printed products with known kept EPAs', async () => {
    const m = labels();
    await applyKeptEpa('job-1', m);
    expect([...m.values()].map((l) => l.epa_registration)).toEqual(['100-1', '—', 'Not recorded', '400-4']);
    expect(m.get('p-corrected')).toEqual(label('100-1'));
    expect(db.keptFilter).toEqual(['p-corrected', 'p-none', 'p-old', 'p-open']);
    expect(db.historyProduct.mock.calls).toEqual([['product_id', 'p-corrected'], ['product_id', 'p-none']]);
    expect(db.historyAfter.mock.calls).toEqual([['recorded_at', keptAt], ['recorded_at', keptAt]]);
    expect(db.historyLimit.mock.calls).toEqual([
      ['p-corrected', ['recorded_at', 'id'], 1], ['p-none', ['recorded_at', 'id'], 1],
    ]);
  });

  it('uses both historical interval fields when the first change matches the kept EPA, including a null EPA or interval', async () => {
    setHistory(historyRow('100-1', 12, null), historyRow(null, 9, 2, 'p-none'));
    const m = labels();
    await applyKeptEpa('job-1', m);
    expect(m.get('p-corrected')).toEqual(label('100-1', 12, null));
    expect(m.get('p-none')).toEqual(label('—', 9, 2));
    expect(m.get('p-old')).toEqual(label('Not recorded'));
    expect(m.get('p-open')).toEqual(label('400-4'));
  });

  it('uses the first A history when an EPA changes A to B to A and A changes again', async () => {
    setHistory(historyRow('100-1', 12, 7), historyRow('100-9', 24, 14), historyRow('100-1', 48, 21));
    const m = labels();
    m.set('p-corrected', label('100-1'));
    await applyKeptEpa('job-1', m);
    expect(m.get('p-corrected')).toEqual(label('100-1', 12, 7));
  });

  it('keeps blank intervals, the sprayed signal word and flags after a spelling fix and a real change', async () => {
    db.kept.data = [{ product_id: 'p-corrected', epa_registration: '100 - 1', not_recorded: false, recorded_at: keptAt }];
    setHistory({ ...historyRow('100-1', null, null), signal_word: 'Caution', rei_not_applicable: true });
    const m = new Map([['p-corrected', {
      ...label('100-9'), signal_word: 'Danger', rei_not_applicable: false, phi_not_applicable: true,
    }]]);
    await applyKeptEpa('job-1', m);
    expect(m.get('p-corrected')).toEqual({
      ...label('100 - 1', null, null), signal_word: 'Caution', rei_not_applicable: true, phi_not_applicable: false,
    });
  });

  it('uses the catalog intervals if the earliest history EPA differs, even if a later row matches', async () => {
    setHistory(historyRow('100-3', 6, 2), historyRow('100-1', 12, 7));
    const m = labels();
    await applyKeptEpa('job-1', m);
    expect(m.get('p-corrected')).toEqual(label('100-1'));
  });

  it('aborts before changing labels when the history lookup fails or returns no data', async () => {
    const m = labels();
    db.history = { data: null, error: { message: 'history denied' } };
    await expect(applyKeptEpa('job-1', m)).rejects.toEqual({ message: 'history denied' });
    db.history = { data: null, error: null };
    await expect(applyKeptEpa('job-1', m)).rejects.toThrow(/product label history/);
    expect(m).toEqual(labels());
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
