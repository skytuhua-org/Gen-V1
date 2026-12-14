import { z } from 'zod';
import { Sha256Hex } from './hashing.ts';

/** Shared bounded validation domains for workspace command/publish schemas — drift here is a validation-boundary hazard. */
export const workspaceIdentifier = z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/);
export const workspaceRevision = Sha256Hex;
export const workspaceOid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const workspaceRepo = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
export const unicodeWellFormed = (value: string) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(value)) === value;
export const workspaceText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => !value.includes('\0') && unicodeWellFormed(value));
