import { describe, expect, it, vi } from 'vitest';

const { mockFrom } = vi.hoisted(() => ({ mockFrom: vi.fn() }));
vi.mock('./db', () => ({ supabaseUntyped: { from: mockFrom } }));

import {
  VEHICLE_CARRIER_DEFAULT_DB_READY,
  applyRigCarrierDefault,
  carrierRateSourceLabel,
  checkRigStillActive,
  loadApplicationServiceRig,
  loadVehicleCarrierDefault,
  serviceRigToFill,
} from './vehicleCarrierDefaults';

function resultChain(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  const method = () => chain;
  for (const name of ['select', 'eq', 'maybeSingle']) chain[name] = method;
  const promise = Promise.resolve(result);
  chain.then = promise.then.bind(promise);
  chain.catch = promise.catch.bind(promise);
  return chain;
}

describe('rig carrier defaults', () => {
  it('is on: the column and every control behind it have shipped', () => {
    expect(VEHICLE_CARRIER_DEFAULT_DB_READY).toBe(true);
  });

  it('reports an unavailable default when the new column is missing', async () => {
    mockFrom.mockReturnValue(resultChain({ data: null, error: { message: 'column default_carrier_gpa does not exist' } }));
    await expect(loadVehicleCarrierDefault('vehicle-1')).resolves.toEqual({ available: false, defaultGpa: null });
  });

  it('fills a blank or auto-filled value and protects a manual value', () => {
    expect(applyRigCarrierDefault('', false, 15)).toEqual({ value: '15', autoFilled: true, origin: 'rig_default' });
    expect(applyRigCarrierDefault('12', true, 15)).toEqual({ value: '15', autoFilled: true, origin: 'rig_default' });
    expect(applyRigCarrierDefault('12', false, 15)).toEqual({ value: '12', autoFilled: false, origin: 'manual' });
  });

  it('clears a previous rig default when the selected rig has no valid default', () => {
    expect(applyRigCarrierDefault('15', true, null)).toEqual({ value: '', autoFilled: false, origin: null });
    expect(applyRigCarrierDefault('12', false, null)).toEqual({ value: '12', autoFilled: false, origin: 'manual' });
    expect(applyRigCarrierDefault('', false, -1)).toEqual({ value: '', autoFilled: false, origin: null });
  });

  it('labels only a value auto-filled in this session as the rig default', () => {
    expect(carrierRateSourceLabel('15', 'rig_default')).toBe('(rig default)');
    expect(carrierRateSourceLabel('15', 'loaded')).toBe("(this job's rate)");
    expect(carrierRateSourceLabel('15', 'manual')).toBe("(this job's rate)");
    expect(carrierRateSourceLabel('', null)).toBeNull();
  });
});

describe('service rig fill (mirrors the 2.3 database rule)', () => {
  it('fills only an empty rig, and only with an active rig', () => {
    expect(serviceRigToFill('', 'rig-1', ['rig-1', 'rig-2'])).toBe('rig-1');
    expect(serviceRigToFill('rig-2', 'rig-1', ['rig-1', 'rig-2'])).toBeNull();
    expect(serviceRigToFill('', 'rig-gone', ['rig-1'])).toBeNull();
    expect(serviceRigToFill('', null, ['rig-1'])).toBeNull();
  });

  it('tells a service with no rig apart from a lookup that failed', async () => {
    mockFrom.mockReturnValueOnce(resultChain({ data: { vehicle_id: 'rig-1', is_active: true }, error: null }));
    await expect(loadApplicationServiceRig('svc-1')).resolves.toEqual({ available: true, rigId: 'rig-1' });
    // A retired service fills no rig.
    mockFrom.mockReturnValueOnce(resultChain({ data: { vehicle_id: 'rig-1', is_active: false }, error: null }));
    await expect(loadApplicationServiceRig('svc-1')).resolves.toEqual({ available: true, rigId: null });
    mockFrom.mockReturnValueOnce(resultChain({ data: { vehicle_id: null, is_active: true }, error: null }));
    await expect(loadApplicationServiceRig('svc-1')).resolves.toEqual({ available: true, rigId: null });
    mockFrom.mockReturnValueOnce(resultChain({ data: null, error: { message: 'denied' } }));
    await expect(loadApplicationServiceRig('svc-1')).resolves.toEqual({ available: false });
    mockFrom.mockReturnValueOnce(resultChain({ data: null, error: null }));
    await expect(loadApplicationServiceRig('svc-1')).resolves.toEqual({ available: false });
    mockFrom.mockImplementationOnce(() => { throw new Error('network down'); });
    await expect(loadApplicationServiceRig('svc-1')).resolves.toEqual({ available: false });
  });
});

describe('rig still in use at save time', () => {
  it.each([
    ['an active rig', { data: { status: 'active' }, error: null }, 'active'],
    ['an inactive rig', { data: { status: 'inactive' }, error: null }, 'retired'],
    ['a rig in maintenance', { data: { status: 'maintenance' }, error: null }, 'retired'],
    ['a deleted rig', { data: null, error: null }, 'retired'],
    ['a failed read', { data: null, error: { message: 'network down' } }, 'unknown'],
  ])('%s', async (_name, result, expected) => {
    mockFrom.mockReturnValueOnce(resultChain(result));
    await expect(checkRigStillActive('rig-1')).resolves.toBe(expected);
  });
});
