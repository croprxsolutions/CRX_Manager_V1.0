import { describe, expect, it } from 'vitest';
import { areSegmentsReady, choiceKey, getSegmentDrafts, hasMixedRigs, hasRepeatedLoad, isFinishBeforeStart } from './applicatorPhoneFormUtils';

const tankA = { loadId: 'load-a', revisionId: 'rev-a', observedRevisionId: 'rev-a', vehicleId: 'rig-1', label: 'Tank A' };
const tankB = { loadId: 'load-b', revisionId: 'rev-b', observedRevisionId: 'rev-b', vehicleId: 'rig-1', label: 'Tank B' };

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

  it('refuse the same tank on two lines of one entry', () => {
    const twice = [{ choiceKey: choiceKey(tankA), acres: '39' }, { choiceKey: choiceKey(tankA), acres: '1' }];
    expect(hasRepeatedLoad(twice)).toBe(true);
    expect(areSegmentsReady(twice, [tankA, tankB])).toBe(false);
    const each = [{ choiceKey: choiceKey(tankA), acres: '39' }, { choiceKey: choiceKey(tankB), acres: '1' }];
    expect(areSegmentsReady(each, [tankA, tankB])).toBe(true);
    // Two revisions of one physical load are still one tank.
    const tankA2 = { ...tankA, revisionId: 'rev-a2', observedRevisionId: 'rev-a2' };
    expect(hasRepeatedLoad([{ choiceKey: choiceKey(tankA), acres: '1' }, { choiceKey: choiceKey(tankA2), acres: '1' }])).toBe(true);
  });

  it('refuse loads from two rigs in one entry', () => {
    const otherRig = { ...tankB, vehicleId: 'rig-2' };
    const mixed = [{ choiceKey: choiceKey(tankA), acres: '1' }, { choiceKey: choiceKey(otherRig), acres: '1' }];
    expect(hasMixedRigs(mixed, [tankA, otherRig])).toBe(true);
    expect(areSegmentsReady(mixed, [tankA, otherRig])).toBe(false);
  });
  it('allow a finish in the same minute as the start, but not before it', () => {
    expect(isFinishBeforeStart('2026-11-25T07:30', '2026-11-25T07:30')).toBe(false);
    expect(isFinishBeforeStart('2026-11-25T07:30', '2026-11-25T07:29')).toBe(true);
  });
});
