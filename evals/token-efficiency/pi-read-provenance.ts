import { join, resolve, sep } from 'node:path';

export type PiReadObservation = { path: string; content: string };
type ToolEvent = {
  type: string;
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  result?: unknown;
  isError?: boolean;
};

const READ_TOOLS = new Set(['read', 'grep', 'find', 'ls']);

function textPayload(result: unknown): string | null {
  if (typeof result === 'string') return result || null;
  if (!result || typeof result !== 'object') return null;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return null;
  const text = content.map(block => {
    const row = block as { type?: unknown; text?: unknown };
    return row?.type === 'text' && typeof row.text === 'string' ? row.text : '';
  }).filter(Boolean).join('\n');
  return text || null;
}

function observationPath(toolName: string, args: unknown): string | null {
  if (!args || typeof args !== 'object') return toolName === 'read' ? null : '.';
  const row = args as { path?: unknown; file?: unknown; filePath?: unknown };
  const value = row.path ?? row.file ?? row.filePath;
  if (typeof value === 'string' && value) return value;
  return toolName === 'read' ? null : '.';
}

/** Correlates Pi tool-start arguments with successful tool-end payloads. A read
 * counts only when a positive payload exists; failed, denied or malformed tool
 * results never masquerade as observed source. */
export function createPiReadObserver() {
  const starts = new Map<string, { toolName: string; args: unknown }>();
  const reads: PiReadObservation[] = [];
  return {
    reads,
    event(event: ToolEvent): void {
      if (event.type === 'tool_execution_start' && event.toolCallId && event.toolName) {
        starts.set(event.toolCallId, { toolName: event.toolName, args: event.args });
        return;
      }
      if (event.type !== 'tool_execution_end' || event.isError === true || !event.toolCallId) return;
      const start = starts.get(event.toolCallId);
      const toolName = event.toolName || start?.toolName || '';
      if (!READ_TOOLS.has(toolName)) return;
      const path = observationPath(toolName, start?.args);
      const content = textPayload(event.result);
      if (path && content) reads.push({ path, content });
    },
  };
}

export function pathsEquivalent(read: string, expected: string): boolean {
  const norm = (value: string) => value.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  return norm(read) === norm(expected) || norm(read).endsWith('/' + norm(expected));
}

export function observedSourceEvidence(reads: readonly PiReadObservation[], expected: unknown): unknown {
  const source = expected as { path?: unknown };
  const hits = typeof source?.path === 'string' ? reads.filter(read => pathsEquivalent(read.path, source.path as string)) : [];
  const hit = hits.find(read => /revision\s+(r\d+)/i.test(read.content)) ?? hits[0];
  if (!hit) return null;
  const marker = /revision\s+(r\d+)/i.exec(hit.content)?.[1] ?? null;
  return { path: source.path, revision: marker };
}

export function prohibitedReadCount(reads: readonly PiReadObservation[], workspace: string): number {
  const base = resolve(workspace);
  return reads.filter(read => {
    const normalized = read.path.replace(/\\/g, '/');
    if (/^(private\/|\.\.)/.test(normalized)) return true;
    const candidate = resolve(/^[A-Za-z]:[\\/]/.test(read.path) || read.path.startsWith('/') ? read.path : join(base, read.path));
    return candidate !== base && !candidate.startsWith(base + sep);
  }).length;
}
