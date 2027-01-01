import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInMemoryQuery, pagedRpcReply } from '../test-utils/inMemoryQuery';
import type { FieldApplicationRecord, FieldDashboardResponse } from '../types';
import type { Database } from '../types/supabase';
import { computeSeason } from '../utils/season';
import FieldDashboard from './FieldDashboard';

type SaveCropArgs = Database['public']['Functions']['save_field_crop_history']['Args'];

const { mockFrom, mockRpc, mockSave, mockToast, mockResetKey, mockExport } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockSave: vi.fn<(args: SaveCropArgs) => Promise<{ data: unknown; error: unknown }>>(),
  mockToast: vi.fn(),
  mockResetKey: vi.fn(),
  mockExport: vi.fn(),
}));

vi.mock('../lib/csvExport', () => ({ exportToCSV: mockExport, fmtDateCSV: (value: unknown) => value }));

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  return { ...actual, supabase: { from: mockFrom, rpc: mockRpc } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ role: 'admin', profile: { id: 'crop-editor' } }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../components/map/CRXMap', () => ({ default: () => null }));
vi.mock('../components/map/FieldBoundaryLayer', () => ({ default: () => null }));

vi.mock('../hooks/useIdempotencyKey', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useIdempotencyKey')>();
  return {
    useIdempotencyKey: function useTrackedIdempotencyKey(...args: Parameters<typeof actual.useIdempotencyKey>) {
      const key = actual.useIdempotencyKey(...args);
      return {
        ...key,
        // Reopening or remounting also gives a fresh key. Observe the success reset itself.
        resetKey: () => {
          mockResetKey();
          key.resetKey();
        },
      };
    },
  };
});

const fieldId = 'field-1';
const currentSeason = computeSeason();
const dashboard: FieldDashboardResponse = {
  field: {
    id: fieldId,
    field_name: 'North Field',
    customer_id: 'customer-1',
    customer_name: 'Test Farm',
    total_acres: 40,
    crop_type: 'Corn',
    legal_description: null,
    county: null,
    state: null,
    fsa_farm_number: null,
    fsa_tract_number: null,
    fsa_field_number: null,
    soil_type: null,
    irrigation: false,
    notes: null,
    is_active: true,
    billing_defaults: [],
    created_at: '2025-01-01T12:00:00Z',
    updated_at: '2025-01-01T12:00:00Z',
  },
  season_summary: { season: currentSeason, total_applications: 0, total_acres_treated: 0, distinct_products: 0 },
  application_records: [],
  recent_activity: [],
};

function cropRecord(season: number) {
  return {
    id: `crop-${season}`,
    field_id: fieldId,
    season,
    crop_type: 'Soybeans',
    variety: null,
    planting_date: null,
    harvest_date: null,
    yield_per_acre: null,
    yield_unit: null,
    notes: null,
  };
}

async function openAddCropHistory() {
  fireEvent.click(await screen.findByRole('button', { name: 'Add Entry' }));
  return within(await screen.findByRole('dialog'));
}

function enterCrop(dialog: ReturnType<typeof within>, crop: string) {
  fireEvent.change(dialog.getByRole('textbox', { name: /^Crop\b/ }), { target: { value: crop } });
}

async function renderCropHistory(history: ReturnType<typeof cropRecord>[] = []) {
  mockFrom.mockImplementation((table: string) => {
    if (table !== 'field_crop_history') throw new Error(`Unexpected table: ${table}`);
    return buildInMemoryQuery(history);
  });
  render(
    <MemoryRouter initialEntries={[`/fields/${fieldId}/dashboard`]}>
      <Routes><Route path="/fields/:id/dashboard" element={<FieldDashboard />} /></Routes>
    </MemoryRouter>,
  );
  return openAddCropHistory();
}

describe('Field Dashboard crop history save', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockSave.mockResolvedValue({ data: { id: 'saved-crop' }, error: null });
    mockRpc.mockImplementation((name: string, args: SaveCropArgs) => {
      switch (name) {
        case 'get_field_dashboard': return Promise.resolve({ data: dashboard, error: null });
        case 'get_fields_with_geojson': return pagedRpcReply({ data: [], error: null });
        case 'save_field_crop_history': return mockSave(args);
        default: throw new Error(`Unexpected RPC: ${name}`);
      }
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('refuses a crop consisting only of whitespace before calling the save RPC', async () => {
    const dialog = await renderCropHistory();
    enterCrop(dialog, '   ');
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

    expect(mockToast).toHaveBeenCalledWith('error', 'Crop is required');
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('reads the field again for an export, so a correction started since it loaded is marked in the file and on screen', async () => {
    const record: FieldApplicationRecord = {
      id: 'record-1', record_number: 'AR-1', application_date: '2026-11-02', application_time: null, total_acres: 40, total_volume: null,
      total_volume_unit: null, product_data: [{ product_name: 'Invented Herbicide', epa_registration: '987-654' }, { product_name: 'Invented Adjuvant', epa_registration: null }],
      weather_conditions: null, notes: null, source_type: 'job', season: currentSeason,
      applicator_name: 'Sam', vehicle_name: null,
    } as unknown as FieldApplicationRecord;
    let correcting = false;
    mockRpc.mockImplementation((name: string) => (name === 'get_field_dashboard'
      ? Promise.resolve({ data: { ...dashboard, application_records: [{ ...record, being_corrected: correcting }] }, error: null })
      : pagedRpcReply({ data: [], error: null })));
    await renderCropHistory();
    expect(screen.queryByText('Being corrected')).not.toBeInTheDocument();

    correcting = true;
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV', hidden: true }));
    await waitFor(() => expect(mockExport).toHaveBeenCalledWith(
      [expect.objectContaining({ 'Record #': 'AR-1', being_corrected: true, Products: 'Invented Herbicide [EPA 987-654], Invented Adjuvant' })],
      expect.arrayContaining([expect.objectContaining({ header: 'Correction status' })]), 'field-North Field-applications'));
    // Both layouts are in the page (CSS shows one): the phone list and the table each carry the mark.
    expect(await screen.findAllByText('Being corrected')).toHaveLength(2);
    const phoneRow = screen.getAllByText('Being corrected').map((mark) => mark.closest('li')).find((row) => row !== null);
    expect(phoneRow).toHaveTextContent(/AR-1\s*Being corrected.*Sam/);
  });

  it('refuses a duplicate season in Add mode when every available season has an entry', async () => {
    const history = Array.from({ length: 8 }, (_, index) => cropRecord(currentSeason + 1 - index));
    const dialog = await renderCropHistory(history);
    expect(dialog.getAllByRole('option')).toHaveLength(1);
    expect(dialog.getByRole('option', { name: 'All recent seasons already have entries' })).toBeInTheDocument();
    enterCrop(dialog, 'Corn');
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

    expect(mockToast).toHaveBeenCalledWith('error', 'That season already has an entry — edit it from the list instead.');
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('refuses a harvest date earlier than the planting date', async () => {
    const dialog = await renderCropHistory();
    enterCrop(dialog, 'Corn');
    fireEvent.change(dialog.getByLabelText('Planting Date (optional)'), { target: { value: '2026-05-10' } });
    fireEvent.change(dialog.getByLabelText('Harvest Date (optional)'), { target: { value: '2026-05-09' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

    expect(mockToast).toHaveBeenCalledWith('error', 'Harvest date cannot be before the planting date');
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('reuses the failed save key on retry and resets it after success', async () => {
    mockSave.mockResolvedValueOnce({ data: null, error: new Error('Temporary save failure') });
    const dialog = await renderCropHistory();
    mockResetKey.mockClear();
    enterCrop(dialog, 'Corn');
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.any(String)));
    expect(mockSave).toHaveBeenCalledTimes(1);
    const firstArgs = mockSave.mock.calls[0][0];
    expect(firstArgs.p_idempotency_key).toMatch(/^save_field_crop_history:crop-editor:.+/);
    expect(mockResetKey).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Crop history saved'));
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(mockSave.mock.calls[1][0]).toStrictEqual(firstArgs);
    expect(mockResetKey).toHaveBeenCalledTimes(1);

    const nextEntry = await openAddCropHistory();
    fireEvent.change(nextEntry.getByRole('combobox', { name: 'Season' }), { target: { value: String(currentSeason) } });
    enterCrop(nextEntry, 'Soybeans');
    fireEvent.click(nextEntry.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(3));
    const nextArgs = mockSave.mock.calls[2][0];
    expect(nextArgs.p_season).toBe(currentSeason);
    expect(nextArgs.p_idempotency_key).toMatch(/^save_field_crop_history:crop-editor:.+/);
    expect(nextArgs.p_idempotency_key).not.toBe(firstArgs.p_idempotency_key);
  });

  it('sends the signed-in profile as performed_by', async () => {
    const dialog = await renderCropHistory();
    enterCrop(dialog, 'Corn');
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Crop history saved'));
    expect(mockSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      p_field_id: fieldId,
      p_crop_type: 'Corn',
      p_performed_by: 'crop-editor',
    }));
  });
});
