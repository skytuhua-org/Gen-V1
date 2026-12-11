import { z } from 'zod';

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const environmentScopeSchema = z.string().regex(/^(?:device|project:[A-Za-z0-9][A-Za-z0-9_.:-]{0,199})$/);
const environmentNameSchema = z.string().min(1).max(100).regex(/^[A-Z][A-Z0-9_]*$/);

/** Browser-facing environment metadata. Stored secret bytes are never part of
 * this response; `configured` is only a disclosure-safe presence marker. */
export const environmentMetadataSchema = z.strictObject({
  revision: count,
  secretStorageAvailable: z.boolean(),
  appliesTo: z.literal('new-project-terminals'),
  entries: z.array(z.strictObject({
    scope: environmentScopeSchema,
    name: environmentNameSchema,
    secret: z.boolean(),
    configured: z.literal(true),
    updatedAt: z.string().datetime(),
  })).max(200),
});
export type EnvironmentMetadataResponse = z.infer<typeof environmentMetadataSchema>;
