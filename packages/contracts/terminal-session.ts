import { z } from 'zod';
export const TERMINAL_NAME_RAW_MAX = 256;
export const TERMINAL_NAME_MAX = 64;

// C0, DEL+C1, U+2028/U+2029 separators, bidi embeddings/overrides and isolates.
const FORBIDDEN = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** True when the raw string contains a code point the terminal name grammar rejects. */
export function terminalNameHasForbidden(raw: string): boolean {
  return FORBIDDEN.test(raw) || LONE_SURROGATE.test(raw);
}

/**
 * Canonical terminal name: rejects forbidden characters anywhere (no
 * trim-to-valid), trims like String.prototype.trim, requires at most
 * TERMINAL_NAME_MAX code points, and maps empty to null. Returns undefined
 * when the input violates raw or normalized limits.
 */
export function normalizeTerminalName(raw: string): string | null | undefined {
  if (typeof raw !== 'string' || raw.length > TERMINAL_NAME_RAW_MAX) return undefined;
  if (terminalNameHasForbidden(raw)) return undefined;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if ([...trimmed].length > TERMINAL_NAME_MAX) return undefined;
  return trimmed;
}

const terminalIdentifier = z.string().regex(/^[A-Za-z0-9:_.-]{1,200}$/);
const terminalCursor = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const terminalNameSchema = z.string().min(1).max(TERMINAL_NAME_MAX).refine(value => value.trim() === value && !terminalNameHasForbidden(value));

/** Live terminal read/open/command result. Output and cursor arithmetic are
 * security-relevant because the renderer writes this evidence into xterm and
 * uses the cursor as the next ownership-aware read offset. */
export const terminalReadResponseSchema = z.strictObject({
  id: terminalIdentifier,
  projectId: terminalIdentifier,
  threadId: terminalIdentifier.optional(),
  output: z.string().max(512 * 1024),
  start: terminalCursor,
  cursor: terminalCursor,
  exited: z.boolean(),
  // node-pty can expose a Windows DWORD exit code as either its signed or unsigned 32-bit value.
  exitCode: z.number().int().min(-2147483648).max(4294967295).nullable(),
  name: terminalNameSchema.nullable().optional(),
  nameRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
}).refine(value => value.cursor === value.start + value.output.length, 'Terminal output and cursor window are inconsistent.');
export type TerminalReadResponse = z.infer<typeof terminalReadResponseSchema>;
