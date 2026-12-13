import {z} from 'zod';

/** Package identity: 1–80 lowercase letters/digits with single hyphens between
 * segments, starting with a letter. `data`, `host`, `frontend`, `constructor`
 * and `prototype` are reserved and rejected. */
export const pluginIdSchema=z.string().min(1).max(80).regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).refine(value=>!['data','host','frontend','constructor','prototype'].includes(value));

const identity=z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/).refine(value=>!['__proto__','constructor','prototype'].includes(value));

/** Public native-window reference handed to a plug-in: kind is always
 * `plugin`; pluginId/scopeId/surfaceId name the owning view and resourceId is
 * an optional sub-resource. It carries no service-specific identity. */
export const pluginSurfaceSchema=z.strictObject({kind:z.literal('plugin'),pluginId:pluginIdSchema,scopeId:identity,surfaceId:identity,resourceId:identity.optional()});

/** Public native-window reference accepted by `pluginSurfaceSchema`. */
export type PluginSurface=z.infer<typeof pluginSurfaceSchema>;
