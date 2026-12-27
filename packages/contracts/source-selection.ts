import {z} from 'zod';
import { Sha256Hex } from './hashing.ts';

/** Presentation and quoted context only. None of these references is a grant. */
const id = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9:_.-]*$/);
const digest = Sha256Hex;
const revision = z.string().min(1).max(200);
const path = z.string().min(1).max(4096).refine(value => !/[\\:\0]/.test(value) && !value.startsWith('/') && !value.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git'), 'Use a relative source path');
const pointer = z.string().max(4096).refine(value => value === '' || value.startsWith('/') && value.slice(1).split('/').every(part => !/~(?![01])/.test(part) && !['__proto__', 'prototype', 'constructor'].includes(part.replace(/~1/g, '/').replace(/~0/g, '~'))), 'Use a safe JSON pointer');

const logicalOwnerV1Schema = z.strictObject({threadId: id, projectId: id.nullable(), workspaceId: id.nullable()});
export type LogicalOwnerV1 = z.infer<typeof logicalOwnerV1Schema>;

const comparison = z.discriminatedUnion('kind', [z.strictObject({kind: z.literal('local'), scope: z.enum(['staged', 'worktree'])}), z.strictObject({kind: z.literal('pull-request'), number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)})]);
const messageLocator = {kind: z.literal('MESSAGE'), sourceId: id};
const fileLocator = {kind: z.literal('FILE_RANGE'), sourceId: id, path: path.optional()};
const diffLocator = {kind: z.literal('DIFF_HUNK'), sourceId: digest, path, comparison};
const artifactLocator = {kind: z.literal('ARTIFACT_REGION'), sourceId: id, binding: z.string().min(1).max(100)};

const common = {sourceRevision: revision, logicalOwner: logicalOwnerV1Schema, contentDigest: digest, capturedAt: z.string().datetime()};
/** Offsets count UTF-16 code units, start inclusive and end exclusive. The host
 * rejects boundaries inside surrogate pairs and checks the selected UTF-8 hash. */
const messageRange = z.strictObject({encoding: z.literal('UTF16'), start: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), end: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), selectedTextDigest: digest}).refine(value => value.end > value.start, 'The selection must be nonempty');
const fileRange = z.strictObject({encoding: z.literal('LINES_1_BASED'), startLine: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), endLine: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).refine(value => value.endLine >= value.startLine, 'Line ranges are inclusive and ordered');
const diffRange = z.strictObject({encoding: z.literal('DIFF_LINES_1_BASED'), startLine: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), endLine: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).refine(value => value.endLine >= value.startLine, 'Select one complete diff hunk');
export const selectedSourceV1Schema = z.discriminatedUnion('kind', [
  z.strictObject({...messageLocator, ...common, range: messageRange}),
  z.strictObject({...fileLocator, ...common, range: fileRange}),
  z.strictObject({...diffLocator, ...common, range: diffRange}),
  z.strictObject({...artifactLocator, ...common, range: z.strictObject({encoding: z.literal('JSON_POINTER'), pointer})}),
]);
export const sourceRefV1Schema = z.strictObject({captureId: id, source: selectedSourceV1Schema, keepCaptured: z.boolean()});
export type SourceRefV1 = z.infer<typeof sourceRefV1Schema>;
export const sourceRefsV1Schema = z.array(sourceRefV1Schema).max(8).refine(refs => new Set(refs.map(ref => ref.captureId)).size === refs.length, 'A captured source may appear only once');
const sendModeV1Schema = z.enum(['NOW', 'AFTER_CURRENT']);
export type SendModeV1 = z.infer<typeof sendModeV1Schema>;
