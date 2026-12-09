import { useEffect, useState } from 'react';
import {
  loadApplicatorLoadChoices,
  loadCrewMemberChoices,
  type CrewMemberChoice,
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
  const [crewChoices, setCrewChoices] = useState<CrewMemberChoice[]>([]);

  useEffect(() => {
    let active = true;
    setLoadsState('loading');
    // Crew choices load with the load choices: a form that cannot name its crew cannot save, like one without loads.
    Promise.all([loadApplicatorLoadChoices(job.id), loadCrewMemberChoices()]).then(([choices, crew]) => {
      if (!active) return;
      setLoadChoices(choices);
      setCrewChoices(crew);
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
    crewChoices,
    // Re-reads the load choices without leaving the form, so a draft survives a dropped connection.
    retryLoads: () => setLoadsAttempt((attempt) => attempt + 1),
  };
}
