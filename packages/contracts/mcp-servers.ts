import { z } from 'zod';

/** An MCP server the user added. The name becomes part of its tool names. */
const mcpServerName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'Use a short name with lowercase letters, numbers and hyphens.');
const mcpServerSchema = z.strictObject({
  name: mcpServerName,
  enabled: z.boolean(),
  /** Ask before each tool that the server does not mark as read-only. */
  ask: z.boolean(),
  /** A command line, or the web address of a streamable HTTP server. */
  target: z.string().trim().min(1).max(4096),
  /** Environment of a command, or headers of a web address. `${NAME}` reads Settings > Environment. */
  variables: z.record(z.string().min(1).max(200), z.string().max(8192)).refine(value => Object.keys(value).length <= 64, 'Use at most 64 variables.'),
});
export type McpServer = z.infer<typeof mcpServerSchema>;
const mcpToolSchema = z.strictObject({ name: z.string().min(1).max(256), description: z.string().max(2000), inputSchema: z.record(z.string(), z.unknown()), readOnly: z.boolean() });
export type McpTool = z.infer<typeof mcpToolSchema>;

const revision = z.number().int().nonnegative();
export const mcpServersDocumentSchema = z.strictObject({ version: z.literal(1), revision, servers: z.array(mcpServerSchema.extend({ tools: z.array(mcpToolSchema).max(128) })).max(32) });
export type McpServersDocument = z.infer<typeof mcpServersDocumentSchema>;
export const mcpSaveSchema = z.strictObject({ server: mcpServerSchema, previousName: mcpServerName.optional(), baseRevision: revision });
export const mcpRemoveSchema = z.strictObject({ name: mcpServerName, baseRevision: revision });
export const mcpCheckSchema = z.strictObject({ name: mcpServerName });
export const mcpServersViewSchema = z.strictObject({ revision, servers: z.array(mcpServerSchema.extend({ tools: z.array(z.string()), error: z.string().optional() })) });
export type McpServersView = z.infer<typeof mcpServersViewSchema>;
