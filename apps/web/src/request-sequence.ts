export type RequestSequence = { current: number };
export type RequestAbort = { current: AbortController | null };

/** Linearizes overlapping async loads: each call invalidates the previous
 *  request's controller and returns a strictly newer sequence number so stale
 *  completions can be recognized and dropped by the caller. */
export const nextRequest = (sequence: RequestSequence, abort: RequestAbort) => {
  sequence.current += 1;
  abort.current?.abort();
  const controller = new AbortController();
  abort.current = controller;
  return { request: sequence.current, signal: controller.signal };
};
