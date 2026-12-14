import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { HarnessError } from '../contracts/index.ts';

import { sha256Hex as leafSha256Hex } from '../contracts/digest.ts';
export const sha256Hex = (bytes: Uint8Array | string) => leafSha256Hex(bytes);
export const sha256Json = (value: unknown) => sha256Hex(JSON.stringify(value));

// Explicit JSON digest semantics: canonical digests sort object keys
// recursively (structurally equal values digest identically regardless of
// insertion order) and delegate to the pure contracts leaf; raw digests
// serialize insertion order as-is. Callers must choose deliberately — the two
// disagree whenever key order differs, and approval commitments depend on the
// choice staying fixed.
import { digest as canonicalDigest } from '../contracts/digest.ts';
export { canonicalJson } from '../contracts/digest.ts';
export const canonicalJsonSha256Hex = (value: unknown) => canonicalDigest(value);
export const rawJsonSha256Hex = (value: unknown) => sha256Hex(JSON.stringify(value));

export async function sha256File(path: string, maxBytes?: number, limitMessage = 'File exceeds the digest size limit'): Promise<string> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += (chunk as Buffer).length;
    if (maxBytes !== undefined && bytes > maxBytes) throw new HarnessError('RESOURCE_LIMIT', limitMessage);
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}
