/** Rejects with Error('settings-load-timeout') when `promise` does not settle within `ms`.
 * Optional `signal` cancels the timer early (component unmount) and rejects with 'settings-load-cancelled'. */
export function withTimeout<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    function settle(complete: () => void) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      complete();
    }

    const cancel = () => settle(() => reject(new Error('settings-load-cancelled')));
    const timer = setTimeout(() => settle(() => reject(new Error('settings-load-timeout'))), ms);
    signal?.addEventListener('abort', cancel, { once: true });
    promise.then(
      value => settle(() => resolve(value)),
      cause => settle(() => reject(cause)),
    );
  });
}
