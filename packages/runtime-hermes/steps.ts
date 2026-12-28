import type { MessageStep } from '../contracts/index.ts';
import { TOOL_WORDS } from '../contracts/tool-words.ts';

/** Enough for the host, which keeps one short line of it. */
const TARGET_LIMIT = 400;
/** Errors are short; a long result is what the agent asked for. */
const ERROR_LIMIT = 20_000;

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const parsed = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
};

function targetText(value: unknown): string | undefined {
  // Subagents are named by their tasks.
  const text = Array.isArray(value) ? value.map(item => object(item).name).filter(name => typeof name === 'string').join(', ') : value;
  if (typeof text !== 'string') return undefined;
  return text.slice(0, TARGET_LIMIT).trim() || undefined;
}

/** The engine reaches most tools through its `tool_call` bridge; the user wants to read about the tool behind it. */
function innerCalls(name: string, args: unknown): { name: string; args: Record<string, unknown> }[] {
  const given = object(parsed(args));
  if (name !== 'tool_call') return [{ name, args: given }];
  const calls = (Array.isArray(given.calls) ? given.calls : [given]).map(object)
    .flatMap(call => typeof call.name === 'string' ? [{ name: call.name, args: object(parsed(call.arguments ?? call.args)) }] : []);
  return calls.length ? calls : [{ name, args: given }];
}

function describe({ name, args }: { name: string; args: Record<string, unknown> }): MessageStep {
  const words = Object.hasOwn(TOOL_WORDS, name) ? TOOL_WORDS[name]! : undefined;
  const target = words ? words[3] && targetText(args[words[3]]) : name === 'tool_call' ? 'a tool' : name.slice(0, 80).replaceAll('_', ' ');
  return { kind: words?.[0] ?? 'tool', label: words?.[1] ?? 'Using', ...(target ? { target } : {}), state: 'running' };
}

/** One step per tool the call reaches; `callbackArgs` is the engine's `[callId, name, args]`. */
export function toolSteps(callbackArgs: unknown): MessageStep[] {
  const [, name, args] = Array.isArray(callbackArgs) ? callbackArgs : [];
  return typeof name === 'string' ? innerCalls(name, args).slice(0, 12).map(describe) : [];
}

const ENDED = new Map([['Using', 'Used'], ...Object.values(TOOL_WORDS).map(([, running, done]) => [running, done] as [string, string])]);
export const endedStep = (step: MessageStep, failed: boolean): MessageStep =>
  ({ ...step, label: ENDED.get(step.label) ?? step.label, state: failed ? 'failed' : 'done', endedAt: new Date().toISOString() });

/** Tool results are JSON text; a refused or broken call carries an error. */
export function toolFailed(result: unknown): boolean {
  if (typeof result === 'string' && result.length > ERROR_LIMIT) return false;
  // The engine may add a hint after the JSON of a call that keeps failing.
  const value = object(typeof result === 'string' ? parsed(result) ?? parsed(result.slice(0, result.lastIndexOf('}') + 1)) : result);
  return value.isError === true || Boolean(value.error) && (typeof value.error === 'string' || typeof object(value.error).message === 'string');
}
