import { useEffect, useState } from 'react';
import {
  loadApplicatorLoadChoices,
  nextLoadProposalFor,
  type ApplicatorLoadChoice,
  type ApplicatorPhoneField,
  type ApplicatorPhoneJob,
} from './applicatorPhoneApi';
import type { ResourceState } from './applicatorPhoneFormUtils';

export default function useApplicatorWorkEntryResources(job: ApplicatorPhoneJob, field: ApplicatorPhoneField) {
  const [loadChoices, setLoadChoices] = useState<ApplicatorLoadChoice[]>([]);
  const [loadsState, setLoadsState] = useState<ResourceState>('loading');
  const [loadsAttempt, setLoadsAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoadsState('loading');
    loadApplicatorLoadChoices(job.id).then((choices) => {
      if (!active) return;
      setLoadChoices(choices);
      setLoadsState('ready');
    }, () => {
      if (active) setLoadsState('failed');
    });
    return () => { active = false; };
  }, [job.id, loadsAttempt]);

  return {
    // Saved entries, prompts and the proposal come with the job's field work, read when the job list loads.
    savedEntries: job.entries.filter((entry) => entry.fieldId === field.fieldId),
    restrictedFields: field.restrictedUsePrompts ?? [],
    // Null prompts mean the reader cannot say which questions this state asks, so saving stays closed.
    restrictedState: (field.restrictedUsePrompts === null ? 'pending' : 'ready') as ResourceState,
    nextLoadProposal: nextLoadProposalFor(job, field),
    loadChoices,
    loadsState,
    // Re-reads the load choices without leaving the form, so a draft survives a dropped connection.
    retryLoads: () => setLoadsAttempt((attempt) => attempt + 1),
  };
}
