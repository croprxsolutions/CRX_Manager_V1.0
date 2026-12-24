import { describe, expect, it } from 'vitest';
import { canChangeJobService, JOB_SERVICE_OWNER_ONLY_MESSAGE, serviceIsNewToJob } from './jobServiceRules';
import { jobSaveErrorMessage } from './jobSourcedFrom';

describe('who may change a job service', () => {
  const rep = { isAdmin: false, id: 'rep-1' };
  it.each([
    ['a new job', { isNew: true, createdBy: null }, rep, true],
    ["a rep's own job", { isNew: false, createdBy: 'rep-1' }, rep, true],
    ["another rep's job", { isNew: false, createdBy: 'rep-2' }, rep, false],
    ['a job with no recorded rep', { isNew: false, createdBy: null }, rep, false],
    ['an admin on any job', { isNew: false, createdBy: 'rep-2' }, { isAdmin: true, id: 'admin-1' }, true],
    ['nobody signed in', { isNew: false, createdBy: undefined }, { isAdmin: false, id: undefined }, false],
  ])('%s', (_name, job, actor, allowed) => {
    expect(canChangeJobService(job, actor)).toBe(allowed);
  });

  it('says the same thing in plain words when the database refuses', () => {
    expect(jobSaveErrorMessage({ message: "APPLICATION_SERVICE_OWNER_ONLY: only the job's rep or an admin can change its application service" }))
      .toBe(`Nothing was saved. ${JOB_SERVICE_OWNER_ONLY_MESSAGE}`);
  });
});

describe('when the database copies a service onto a job', () => {
  it.each([
    [true, null, 'svc-1', true],
    [false, 'svc-1', 'svc-2', true],
    [false, null, 'svc-1', true],
    [false, 'svc-1', 'svc-1', false],
    [false, 'svc-1', null, false],
    [true, null, null, false],
  ])('new job %s, saved %s, picked %s: %s', (isNew, saved, picked, expected) => {
    expect(serviceIsNewToJob(isNew, saved, picked)).toBe(expected);
  });
});
