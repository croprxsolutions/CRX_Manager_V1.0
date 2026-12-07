import { describe, expect, it } from 'vitest';
import { areSegmentsReady, choiceKey, getSegmentDrafts, isFinishBeforeStart } from './applicatorPhoneFormUtils';

const tankA = { loadId: 'load-a', revisionId: 'rev-a', observedRevisionId: 'rev-a', vehicleId: 'rig-1', label: 'Tank A', tankGallons: null, mixedAt: null };
const tankB = { loadId: 'load-b', revisionId: 'rev-b', observedRevisionId: 'rev-b', vehicleId: 'rig-1', label: 'Tank B', tankGallons: null, mixedAt: null };

describe('load picks', () => {
  it('keep naming the same tank when a re-read list reorders, and lapse when it is gone', () => {
    const segments = [{ choiceKey: choiceKey(tankA), acres: '20' }];
    // Tank B moves to the top: the pick still files Tank A, never whatever is first.
    expect(getSegmentDrafts(segments, [tankB, tankA]).map((draft) => draft.loadId)).toEqual(['load-a']);
    // Tank A's revision changed: the old pick no longer matches, so Save waits for a new pick.
    const revised = { ...tankA, observedRevisionId: 'rev-a2' };
    expect(areSegmentsReady(segments, [tankB, revised])).toBe(false);
    expect(getSegmentDrafts(segments, [tankB, revised])).toEqual([]);
  });

  it('hold one tank per entry', () => {
    const two = [{ choiceKey: choiceKey(tankA), acres: '39' }, { choiceKey: choiceKey(tankB), acres: '1' }];
    expect(areSegmentsReady(two, [tankA, tankB])).toBe(false);
    expect(areSegmentsReady([two[0]], [tankA, tankB])).toBe(true);
  });

  it('allow a finish in the same minute as the start, but not before it', () => {
    expect(isFinishBeforeStart('2026-11-25T07:30', '2026-11-25T07:30')).toBe(false);
    expect(isFinishBeforeStart('2026-11-25T07:30', '2026-11-25T07:29')).toBe(true);
  });
});
