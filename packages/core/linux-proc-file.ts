import { closeSync, openSync, readSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { HarnessError } from '../contracts/index.ts';

const limit = () => new HarnessError('RESOURCE_LIMIT', 'Linux process evidence exceeds its byte limit');

/** /proc entries report a zero stat size, so bound the stream itself rather
 * than trusting metadata. The fixed callers only pass kernel-owned proc paths. */
export async function readLinuxProcText(path: string, maxBytes: number): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw limit();
  const file = await open(path, 'r');
  try {
    const chunks: Buffer[] = [];
    let length = 0;
    for (;;) {
      const room = maxBytes + 1 - length;
      if (room <= 0) throw limit();
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, room));
      const part = await file.read(chunk, 0, chunk.length, null);
      if (!part.bytesRead) break;
      length += part.bytesRead;
      if (length > maxBytes) throw limit();
      chunks.push(chunk.subarray(0, part.bytesRead));
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { await file.close(); }
}

export function readLinuxProcTextSync(path: string, maxBytes: number): string {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw limit();
  const fd = openSync(path, 'r');
  try {
    const chunks: Buffer[] = [];
    let length = 0;
    for (;;) {
      const room = maxBytes + 1 - length;
      if (room <= 0) throw limit();
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, room));
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (!count) break;
      length += count;
      if (length > maxBytes) throw limit();
      chunks.push(chunk.subarray(0, count));
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { closeSync(fd); }
}
