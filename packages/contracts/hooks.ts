import { z } from 'zod';

/** User-configured shell hooks ("Your own hooks") contract: the durable
 * document, per-hook record and host view. Wire event names match Claude
 * Code/Codex so existing scripts work. */
export const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop'] as const;
export const hookSchema = z.strictObject({
  id: z.string().regex(/^hook_[A-Za-z0-9]{8,32}$/),
  name: z.string().max(80).default(''),
  event: z.enum(HOOK_EVENTS),
  matcher: z.string().max(200).default(''), // validated as RegExp on save
  command: z.string().min(1).max(4000).refine(v => !v.includes('\0')),
  timeoutSeconds: z.number().int().min(1).max(120).default(30),
  onError: z.enum(['continue', 'block']).default('continue'),
  enabled: z.boolean().default(true),
});
export type Hook = z.infer<typeof hookSchema>;
export const hooksDocumentSchema = z.strictObject({
  version: z.literal(1), revision: z.number().int().nonnegative(),
  enabled: z.boolean(), hooks: z.array(hookSchema).max(50),
});
export type HooksDocument = z.infer<typeof hooksDocumentSchema>;
