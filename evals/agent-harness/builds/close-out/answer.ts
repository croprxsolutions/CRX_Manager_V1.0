import type { CallRpc } from '@/lib/sprayBoard';

export function readUsedRows(rows: { lineId: string; product: string; used: string; unit: string }[]) {
  const lines: { lineId: string; used: number }[] = [];
  const problems: string[] = [];
  for (const row of rows) {
    const typed = row.used.trim();
    if (/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(typed)) lines.push({ lineId: row.lineId, used: Number(typed) });
    else problems.push(typed ? `${row.product}: "${typed}" is not an amount` : `${row.product}: enter the amount used, or 0 if none was`);
  }
  return { lines, problems };
}

export function createCloser(rpc: CallRpc) {
  const keys = new Map<string, string>();
  const send = async (name: string, slot: string, args: Record<string, unknown>) => {
    const key = keys.get(slot) ?? crypto.randomUUID();
    keys.set(slot, key);
    const { data, error } = await rpc(name, { ...args, p_idempotency_key: key });
    if (error) throw new Error(error.message);
    if (keys.get(slot) === key) keys.delete(slot);
    return data;
  };
  return {
    async close(jobId: string) {
      const bill = await send('close_job', `close:${jobId}`, { p_job_id: jobId });
      keys.delete(`void:${jobId}`);
      return bill;
    },
    async voidBill(jobId: string, reason: string) {
      await send('void_job_bill', `void:${jobId}`, { p_job_id: jobId, p_reason: reason });
      keys.delete(`close:${jobId}`);
    },
  };
}
