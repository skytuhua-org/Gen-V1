import type { RunContext } from "../contracts/index.ts";

export const sameRunContext = (left: RunContext, right: RunContext) =>
  left.threadId === right.threadId && left.runId === right.runId && left.epoch === right.epoch;

const retryDelaysMs = [25, 100] as const;

export const pause = (ms: number) => new Promise<void>(resolve => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
});

/** Best-effort async cleanup with bounded retry; failure is reported, never thrown. */
export const retryCleanup = async (operation: () => Promise<void>): Promise<boolean> => {
  for (let attempt = 0; ; attempt++) {
    try {
      await operation();
      return true;
    } catch {
      const delay = retryDelaysMs[attempt];
      if (delay === undefined) return false;
      await pause(delay);
    }
  }
};
