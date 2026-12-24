export const JOB_SERVICE_OWNER_ONLY_MESSAGE = 'Only the sales rep who made this job, or an admin, can change its application service.';

/** Mirrors the database rule (20270419180000 _copy_job_application_service): the job's own rep or an admin. */
export function canChangeJobService(
  job: { isNew: boolean; createdBy: string | null | undefined },
  actor: { isAdmin: boolean; id: string | undefined },
): boolean {
  if (job.isNew || actor.isAdmin) return true;
  return !!actor.id && job.createdBy === actor.id;
}

/** The database copies a service onto a job, and fills an empty vehicle from it, only when the service is new to the job. */
export function serviceIsNewToJob(isNew: boolean, savedServiceId: string | null, serviceId: string | null): boolean {
  return serviceId !== null && (isNew || serviceId !== savedServiceId);
}
