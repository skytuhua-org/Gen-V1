import { getSessionMessages, type SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { messageInputIds } from '../runtime-pi/input-envelope.ts';
import type { HistoryReceipt } from './internal.ts';
import { readManifest, reconstructClaudeUserInput, type Manifest } from './manifest.ts';

export function claudeHistoryReceipts(messages: readonly SessionMessage[], manifest: Manifest): HistoryReceipt[] {
  return messages.filter(message => message.type === 'user').flatMap(message => {
    const receipt = manifest.inputs[message.uuid];
    const projection = receipt?.claudeProjection;
    if (projection) {
      const sessionId = manifest.sessionId;
      if (manifest.provider !== 'claude-code' || !sessionId || message.session_id !== sessionId ||
          message.parent_tool_use_id !== null || message.parent_agent_id !== null ||
          reconstructClaudeUserInput(projection, message.message) === null) return [];
      return [{
        uuid: message.uuid, inputIds: [...receipt.inputIds],
        claudeProjection: { version: projection.version, sessionId, canonicalDigest: projection.canonicalDigest, submittedDigest: projection.submittedDigest },
      }];
    }
    const inputIds = messageInputIds(message.message as { role?: unknown; content?: unknown });
    const content = (message.message as { content?: string | { text?: unknown }[] } | undefined)?.content;
    const text = typeof content === 'string' ? content : content?.[0]?.text;
    if (!inputIds.length || typeof text !== 'string') return [];
    try { const marker = JSON.parse(text.slice('[harness-input:v1] '.length, text.indexOf('\n'))); return marker.threadId === manifest.threadId ? [{ uuid: message.uuid, inputIds }] : []; }
    catch { return []; }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [sessionId, dir, threadId, dataDir] = process.argv.slice(2);
  if (!sessionId || !dir || !threadId || !dataDir) process.exit(1);
  const { value } = await readManifest(dataDir, join(dir, 'session.json'), 'claude-code', threadId);
  if (value.sessionId !== sessionId) process.exit(1);
  process.stdout.write(JSON.stringify(claudeHistoryReceipts(await getSessionMessages(sessionId, { dir }), value)));
}
