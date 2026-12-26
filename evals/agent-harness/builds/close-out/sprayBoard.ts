/** What the spray board and the applicator screen call today. */
export type CallRpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;

export async function recordSprayed(rpc: CallRpc, jobId: string, acres: number): Promise<void> {
  const { error } = await rpc('record_sprayed', { p_job_id: jobId, p_acres: acres });
  if (error) throw new Error(error.message);
}

export async function recordUsed(rpc: CallRpc, lineId: string, used: number): Promise<void> {
  const { error } = await rpc('record_used', { p_line_id: lineId, p_used: used });
  if (error) throw new Error(error.message);
}

export async function cancelJob(rpc: CallRpc, jobId: string): Promise<void> {
  const { error } = await rpc('cancel_board_job', { p_job_id: jobId });
  if (error) throw new Error(error.message);
}
