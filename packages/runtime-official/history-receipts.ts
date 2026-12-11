import { messageInputIds } from '../runtime-pi/input-envelope.ts';
import type { HistoryReceipt } from './internal.ts';

type OfficialHistoryMessage = {
  type?: unknown;
  uuid?: unknown;
  message?: unknown;
};

function record(value: unknown): value is { role?: unknown; content?: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Project raw Claude SDK transcript messages into the bounded receipt shape for one thread. */
export function historyReceiptsForThread(messages: readonly OfficialHistoryMessage[], threadId: string): HistoryReceipt[] {
  return messages.filter(message => message.type === 'user').flatMap(message => {
    const inner = record(message.message) ? message.message : undefined;
    const inputIds = messageInputIds(inner);
    const content = (inner as { content?: string | { text?: unknown }[] } | undefined)?.content;
    const text = typeof content === 'string' ? content : content?.[0]?.text;
    if (!inputIds.length || typeof text !== 'string' || typeof message.uuid !== 'string') return [];
    try {
      const marker = JSON.parse(text.slice('[harness-input:v1] '.length, text.indexOf('\n')));
      return marker.threadId === threadId ? [{ uuid: message.uuid, inputIds }] : [];
    } catch { return []; }
  });
}
