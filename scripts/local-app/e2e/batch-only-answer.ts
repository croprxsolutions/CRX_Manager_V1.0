const TANK_READS = ['/rest/v1/rpc/get_field_job_tank_flags', '/rest/v1/rpc/get_field_job_work'];

/** The refusal the two tank-job reads give for an ordinary job. The screens take it as "not a tank job", so it is no failure. */
export function isBatchOnlyAnswer(path: string, status: number, body: string): boolean {
  if (!TANK_READS.includes(path) || status !== 400) return false;
  try {
    const { message } = JSON.parse(body) as { message?: unknown };
    return typeof message === 'string' && message.startsWith('FIELD_WORK_BATCH_ONLY');
  } catch {
    return false;
  }
}
