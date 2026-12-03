import { z } from 'zod';
import type { ContextToolExposure } from './context-tool-discovery.ts';

export const contextDiscoverArgs = z.strictObject({ query: z.string().max(128) });
export const contextDescribeArgs = z.strictObject({ name: z.string().min(1).max(128) });
export const CONTEXT_DISCOVER_TOOLS = {
  name: 'context_discover_tools',
  description: 'Search admitted tool names and concise descriptions. Discovering a tool does not grant access.',
  parameters: z.toJSONSchema(contextDiscoverArgs) as Record<string, unknown>,
};
export const CONTEXT_DESCRIBE_TOOL = {
  name: 'context_describe_tool',
  description: 'Read an admitted tool schema and include it in the next request. Does not invoke a tool or grant access.',
  parameters: z.toJSONSchema(contextDescribeArgs) as Record<string, unknown>,
};
const deferredReads = new Set(['repository_map', 'repository_status', 'repository_log', 'database_inspect', 'pdf_inspect']);
// Preparation and custom widgets have large schemas and narrow uses. Their
// ordinary operation approval, general UI, and recovery tools stay direct.
const candidateDeferred = new Set(['database_prepare', 'pdf_prepare', 'ui_create_widget']);
const blockedHostNames = new Set(['bash', 'powershell', 'read', 'write', 'edit', 'find', 'grep', 'ls', 'codemode', 'tool_search']);
export function hermesContextExposure(name: string, widgetsEnabled: boolean, candidate = false): ContextToolExposure {
  if (blockedHostNames.has(name) || (name === 'ui_create_widget' && !widgetsEnabled)) return 'HIDDEN';
  return deferredReads.has(name) || (candidate && candidateDeferred.has(name)) ? 'DEFERRED' : 'DIRECT';
}

export const isBoundedContextRead = (name: string) => deferredReads.has(name) || name === 'context_result_read';
