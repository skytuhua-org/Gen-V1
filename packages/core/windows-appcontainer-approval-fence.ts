import {HarnessError} from '../contracts/index.ts';
import {checkApprovalCurrentness, type ApprovalCurrentness, type ApprovalCurrentnessState, type ApprovalTrustAnchor} from './windows-appcontainer-approval-verifier.ts';

/** Live revocation fence for one composed windows-appcontainer-v1 approval.
 *
 * - `assertCurrent()` is synchronous and cheap (no I/O): it throws
 *   APPROVAL_LAPSED once the fence latched, or when `now` is past the
 *   statement's notAfter (inclusive: valid while now <= notAfter, as in the
 *   verifier). Owners call it before every launch and every frame dispatch.
 * - Trust-anchor currentness is re-read asynchronously every `intervalMs`
 *   (never overlapping; a read that exceeds `readTimeoutMs` is UNKNOWN).
 * - Expiry has its own timer, re-armed in chunks so a 30-day window never
 *   overflows setTimeout.
 * - The first REVOKED or UNKNOWN result latches forever and runs every lapse
 *   handler once. UNKNOWN (anchor unreadable, reader failure or timeout) fails
 *   closed like REVOKED. A lapsed approval is never revived: only a new host
 *   composition with a freshly verified statement creates a new fence.
 * Worst-case revocation latency after an HKLM change is intervalMs +
 * readTimeoutMs (default 60 s + 30 s); expiry is enforced on the next
 * assertCurrent() call and by the expiry timer. */
export type ApprovalLapse = Exclude<ApprovalCurrentnessState, {state: 'CURRENT'}>;
export interface ApprovalFence {
  readonly state: ApprovalCurrentnessState;
  assertCurrent(): void;
  onLapse(handler: (lapse: ApprovalLapse) => void): () => void;
  revoke(state: ApprovalLapse): void;
  /** One asynchronous currentness check; resolves to the resulting state. */
  check(): Promise<ApprovalCurrentnessState>;
  start(): void;
  stop(): void;
}
export interface ApprovalFenceOptions {
  now?: () => Date;
  intervalMs?: number;
  readTimeoutMs?: number;
  maxTimerMs?: number;
  setTimer?: (fn: () => void, ms: number) => {cancel(): void};
}
const defaultTimer = (fn: () => void, ms: number) => { const timer = setTimeout(fn, ms); timer.unref?.(); return {cancel: () => clearTimeout(timer)}; };

export function approvalLapsedError(lapse: ApprovalLapse): HarnessError {
  return new HarnessError('APPROVAL_LAPSED', `The windows-appcontainer-v1 approval is no longer current (${lapse.state}): ${lapse.reason}`, {state: lapse.state});
}

export function createApprovalFence(current: ApprovalCurrentness, readAnchor: () => Promise<ApprovalTrustAnchor>, options: ApprovalFenceOptions = {}): ApprovalFence {
  const now = options.now ?? (() => new Date()), setTimer = options.setTimer ?? defaultTimer;
  const intervalMs = options.intervalMs ?? 60_000, readTimeoutMs = options.readTimeoutMs ?? 30_000, maxTimerMs = options.maxTimerMs ?? 24 * 60 * 60 * 1000;
  const notAfter = Date.parse(current.notAfter);
  const handlers = new Set<(lapse: ApprovalLapse) => void>();
  let state: ApprovalCurrentnessState = {state: 'CURRENT'}, running = false, inFlight: Promise<ApprovalCurrentnessState> | null = null;
  let poll: {cancel(): void} | null = null, expiry: {cancel(): void} | null = null;
  const halt = () => { running = false; poll?.cancel(); expiry?.cancel(); poll = expiry = null; };
  const latch = (lapse: ApprovalLapse) => {
    if (state.state !== 'CURRENT') return;
    state = lapse; halt();
    for (const handler of [...handlers]) { try { handler(lapse); } catch { /* latched regardless */ } }
  };
  const expired = () => !(now().getTime() <= notAfter);
  const assertCurrent = () => {
    if (state.state === 'CURRENT' && expired()) latch({state: 'REVOKED', reason: 'The statement expired.'});
    if (state.state !== 'CURRENT') throw approvalLapsedError(state);
  };
  const check = (): Promise<ApprovalCurrentnessState> => {
    if (state.state !== 'CURRENT') return Promise.resolve(state);
    return inFlight ??= (async () => {
      let next: ApprovalCurrentnessState;
      let timer: {cancel(): void} | undefined;
      try {
        const anchor = await Promise.race([readAnchor(), new Promise<never>((_, reject) => { timer = setTimer(() => reject(new Error(`trust-anchor read exceeded ${readTimeoutMs} ms`)), readTimeoutMs); })]);
        next = checkApprovalCurrentness(current, anchor, now());
      } catch (cause) { next = {state: 'UNKNOWN', reason: `Currentness check failed: ${(cause as Error).message}`}; }
      finally { timer?.cancel(); }
      if (next.state !== 'CURRENT') latch(next);
      return state;
    })().finally(() => { inFlight = null; });
  };
  const schedulePoll = () => { if (running) poll = setTimer(() => { void check().then(schedulePoll); }, intervalMs); };
  const scheduleExpiry = () => {
    if (!running) return;
    const remaining = notAfter - now().getTime();
    if (!(remaining >= 0)) { latch({state: 'REVOKED', reason: 'The statement expired.'}); return; }
    expiry = setTimer(() => { if (expired()) latch({state: 'REVOKED', reason: 'The statement expired.'}); else scheduleExpiry(); }, Math.min(remaining + 1, maxTimerMs));
  };
  return {
    get state() { return state; },
    assertCurrent,
    onLapse(handler) { handlers.add(handler); if (state.state !== 'CURRENT') { try { handler(state); } catch { /* reported once */ } } return () => { handlers.delete(handler); }; },
    revoke: latch,
    check,
    start() { if (running || state.state !== 'CURRENT') return; running = true; scheduleExpiry(); schedulePoll(); },
    stop: halt,
  };
}
