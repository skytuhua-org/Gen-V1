import { z } from 'zod';
import { Sha256Hex } from './hashing.ts';

export const PERSONAL_INSTRUCTIONS_MAX_BYTES = 16 * 1024;
export type PersonalInstructionsStatus = 'OK' | 'ABSENT' | 'EXCLUDED';
export type PersonalInstructionsExclusion = 'SOURCE_TOO_LARGE' | 'SOURCE_NOT_TEXT' | 'UNSUPPORTED_DIRECTIVE' | 'UNAVAILABLE_SOURCE';

const statusSchema = z.enum(['OK', 'ABSENT', 'EXCLUDED']);
const exclusionSchema = z.enum(['SOURCE_TOO_LARGE', 'SOURCE_NOT_TEXT', 'UNSUPPORTED_DIRECTIVE', 'UNAVAILABLE_SOURCE']);
const encoder = new TextEncoder();

export const personalInstructionsViewSchema = z.strictObject({
  text: z.string().max(1024 * 1024),
  digest: Sha256Hex.nullable(),
  bytes: z.number().int().nonnegative().safe(),
  updatedAt: z.iso.datetime().nullable(),
  status: statusSchema,
  reason: exclusionSchema.optional(),
  path: z.string().min(1).max(32767).optional(),
}).superRefine((view, context) => {
  const textBytes = encoder.encode(view.text).byteLength;
  const issue = (message: string) => context.addIssue({ code: 'custom', message });
  if (view.bytes < textBytes) issue('The byte count cannot be smaller than the returned UTF-8 text.');
  if (view.status === 'OK') {
    if (!view.digest || view.updatedAt === null || view.reason !== undefined || view.bytes !== textBytes) issue('OK instructions must carry exact digest, time, byte, and exclusion evidence.');
  } else if (view.status === 'ABSENT') {
    if (view.text !== '' || view.digest !== null || view.bytes !== 0 || view.updatedAt !== null || view.reason !== undefined) issue('Absent instructions cannot carry file evidence.');
  } else if (view.reason === undefined) issue('Excluded instructions must name their exclusion reason.');
  else if (view.reason === 'UNAVAILABLE_SOURCE') {
    if (view.text !== '' || view.digest !== null || view.bytes !== 0 || view.updatedAt !== null) issue('Unavailable instructions cannot carry file evidence.');
  } else {
    if (!view.digest || view.updatedAt === null) issue('Excluded file instructions must carry digest and time evidence.');
    if (view.reason === 'SOURCE_TOO_LARGE' && view.bytes <= PERSONAL_INSTRUCTIONS_MAX_BYTES) issue('An oversized-source exclusion must exceed the source byte limit.');
    if (view.reason === 'SOURCE_NOT_TEXT' && (view.text !== '' || view.bytes === 0)) issue('A non-text exclusion cannot carry decoded text.');
    if (view.reason === 'UNSUPPORTED_DIRECTIVE' && view.bytes !== textBytes) issue('A directive exclusion must carry exact decoded byte evidence.');
  }
});
export type PersonalInstructionsView = z.infer<typeof personalInstructionsViewSchema>;
export interface PersonalInstructionsUpdate { text: string; baseDigest: string | null; }
export interface PersonalInstructionsCapture { text: string; digest: string }
