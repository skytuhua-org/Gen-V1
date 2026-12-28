/** The host reads at most 128 KB per request and a control character takes six bytes in JSON. */
const MAX_INPUT_CHARS = 16 * 1024;

export interface TerminalInputTarget {
  send: (data: string) => Promise<unknown>;
  onSent: () => void;
  onError: (error: unknown) => void;
  /** What waits is dropped once the terminal has ended. */
  ended: () => boolean;
}
interface Lane { waiting: string; sending: boolean; target: TerminalInputTarget }
/** One per terminal, not per view: typed text goes on after its view closes, and a new view queues behind it. */
const lanes = new Map<string, Lane>();

/** Sends typed text one request at a time, because parallel requests can arrive in another order. */
export function sendTerminalInput(terminalId: string, data: string, target: TerminalInputTarget) {
  const lane = lanes.get(terminalId) ?? { waiting: '', sending: false, target };
  lanes.set(terminalId, lane);
  lane.waiting += data;
  lane.target = target;
  if (!lane.sending) void drain(terminalId, lane);
}

async function drain(terminalId: string, lane: Lane) {
  lane.sending = true;
  while (lane.waiting && !lane.target.ended()) {
    let end = Math.min(lane.waiting.length, MAX_INPUT_CHARS);
    const last = lane.waiting.charCodeAt(end - 1);
    if (end < lane.waiting.length && last >= 0xd800 && last <= 0xdbff) end--;
    const data = lane.waiting.slice(0, end);
    lane.waiting = lane.waiting.slice(end);
    try { await lane.target.send(data); lane.target.onSent(); }
    catch (error) { lane.waiting = ''; lane.target.onError(error); } // The rest of a broken command must not run.
  }
  lanes.delete(terminalId);
}
