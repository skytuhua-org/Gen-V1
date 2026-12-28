import type { MessageStep } from '../contracts/index.ts';
import { redactMemorySecrets } from './memory-publication.ts';

const TARGET_LIMIT = 160;
/** A value given to a name like DB_PASSWORD or apiKey, for example in a search. */
const NAMED_SECRET = /((?:key|token|secret|passw(?:or)?d)\w{0,40}["']?\s{0,3}[:=]\s{0,3})\S+/gi;

/** What is kept of a step: one short line without secrets, whatever the runtime sent. */
export function savedStep(value: unknown): { content: string; step: MessageStep } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { target: raw, ...step } = value as MessageStep;
  const line = redactMemorySecrets((raw ?? '').slice(0, 400)).replace(NAMED_SECRET, '$1…').replace(/\s+/g, ' ').trim();
  const target = line.length > TARGET_LIMIT ? line.slice(0, TARGET_LIMIT - 1) + '…' : line;
  return { content: target ? `${step.label} ${target}` : step.label, step: { ...step, ...(target ? { target } : {}) } };
}
