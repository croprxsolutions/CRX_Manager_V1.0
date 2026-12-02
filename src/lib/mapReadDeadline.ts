const MAP_READ_TIMEOUT_MS = 15_000;

/** End the read even if the connection never settles after being aborted. */
export async function withMapReadDeadline<T>(query: {
  abortSignal: (signal: AbortSignal) => PromiseLike<T>;
}): Promise<T> {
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
