const MAP_READ_TIMEOUT_MS = 15_000;

/** End the read even if the connection never settles after being aborted. `enabled: false` waits as long as it takes. */
export async function withMapReadDeadline<T>(query: PromiseLike<T> & {
  abortSignal: (signal: AbortSignal) => PromiseLike<T>;
}, enabled = true): Promise<T> {
  if (!enabled) return await query;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Map read timed out'));
      controller.abort();
    }, MAP_READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([query.abortSignal(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
