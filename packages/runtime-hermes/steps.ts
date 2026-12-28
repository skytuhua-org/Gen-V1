import type { MessageStep, StepKind } from '../contracts/index.ts';

type Words = [kind: StepKind, running: string, done: string, target?: string];

/** What each tool does, in the user's words. Prepared changes still need approval, so they are not called finished. */
const TOOL_WORDS: Record<string, Words> = {
  repository_read: ['read', 'Reading', 'Read', 'path'],
  repository_files: ['list', 'Looking through the files', 'Looked through the files', 'path'],
  repository_map: ['list', 'Mapping the project', 'Mapped the project'],
  repository_search: ['search', 'Searching for', 'Searched for', 'query'],
  repository_status: ['git', 'Checking what changed', 'Checked what changed'],
  repository_diff: ['git', 'Comparing the changes', 'Compared the changes', 'path'],
  repository_log: ['git', 'Reading the history', 'Read the history'],
  file_replace_prepare: ['edit', 'Preparing an edit to', 'Prepared an edit to', 'path'],
  file_patch_prepare: ['edit', 'Preparing an edit to', 'Prepared an edit to', 'path'],
  image_save_prepare: ['edit', 'Preparing to save', 'Prepared to save', 'path'],
  repository_test_prepare: ['test', 'Preparing the test', 'Prepared the test', 'testFile'],
  operation_execute: ['run', 'Running the approved action', 'Ran the approved action'],
  text_import: ['read', 'Reading', 'Read', 'path'],
  knowledge_publish: ['note', 'Writing down', 'Wrote down', 'title'],
  database_inspect: ['data', 'Looking into the database', 'Looked into the database', 'table'],
  database_prepare: ['data', 'Preparing a database change', 'Prepared a database change'],
  pdf_inspect: ['read', 'Reading', 'Read', 'path'],
  pdf_prepare: ['edit', 'Preparing the PDF', 'Prepared the PDF', 'outputPath'],
  ui_discover: ['view', 'Choosing how to show it', 'Chose how to show it'],
  ui_inspect: ['view', 'Checking the view', 'Checked the view'],
  ui_present: ['view', 'Building a view', 'Built a view', 'title'],
  ui_create_widget: ['view', 'Building an app', 'Built an app', 'title'],
  ui_arrange: ['view', 'Arranging the view', 'Arranged the view'],
  ui_close: ['view', 'Closing the view', 'Closed the view'],
  ui_request_input: ['ask', 'Asking you', 'Asked you', 'title'],
  plan_update: ['plan', 'Updating the plan', 'Updated the plan'],
  agent_progress: ['plan', 'Reporting progress', 'Reported progress'],
  task_finish: ['plan', 'Finishing up', 'Finished up'],
  task_delegate: ['agents', 'Subagents are working', 'Subagents finished', 'tasks'],
  task_memory: ['note', 'Updating its notes', 'Updated its notes', 'key'],
  skills_list: ['skill', 'Looking for a skill', 'Looked for a skill', 'query'],
  skill_view: ['skill', 'Reading the skill', 'Read the skill', 'name'],
  skill_manage: ['skill', 'Updating its skills', 'Updated its skills'],
  session_search: ['search', 'Searching earlier chats for', 'Searched earlier chats for', 'query'],
  harness_session_search: ['search', 'Searching earlier chats for', 'Searched earlier chats for', 'query'],
  thread_list: ['chat', 'Looking through your chats', 'Looked through your chats', 'query'],
  thread_read: ['chat', 'Reading another chat', 'Read another chat'],
  thread_send: ['chat', 'Writing to another chat', 'Wrote to another chat'],
  context_result_read: ['read', 'Reading an earlier result', 'Read an earlier result'],
  tool_search: ['tool', 'Finding the right tool', 'Found the right tool'],
  tool_describe: ['tool', 'Finding the right tool', 'Found the right tool'],
  context_discover_tools: ['tool', 'Finding the right tool', 'Found the right tool'],
  context_describe_tool: ['tool', 'Finding the right tool', 'Found the right tool'],
};
/** Enough for the host, which keeps one short line of it. */
const TARGET_LIMIT = 400;
/** Errors are short; a long result is what the agent asked for. */
const ERROR_LIMIT = 20_000;

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const parsed = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
};

function targetText(value: unknown): string | undefined {
  // Subagents are named by their tasks.
  const text = Array.isArray(value) ? value.map(item => object(item).name).filter(name => typeof name === 'string').join(', ') : value;
  if (typeof text !== 'string') return undefined;
  return text.slice(0, TARGET_LIMIT).trim() || undefined;
}

/** The engine reaches most tools through its `tool_call` bridge; the user wants to read about the tool behind it. */
function innerCalls(name: string, args: unknown): { name: string; args: Record<string, unknown> }[] {
  const given = object(parsed(args));
  if (name !== 'tool_call') return [{ name, args: given }];
  const calls = (Array.isArray(given.calls) ? given.calls : [given]).map(object)
    .flatMap(call => typeof call.name === 'string' ? [{ name: call.name, args: object(parsed(call.arguments ?? call.args)) }] : []);
  return calls.length ? calls : [{ name, args: given }];
}

function describe({ name, args }: { name: string; args: Record<string, unknown> }): MessageStep {
  const words = Object.hasOwn(TOOL_WORDS, name) ? TOOL_WORDS[name]! : undefined;
  const target = words ? words[3] && targetText(args[words[3]]) : name === 'tool_call' ? 'a tool' : name.slice(0, 80).replaceAll('_', ' ');
  return { kind: words?.[0] ?? 'tool', label: words?.[1] ?? 'Using', ...(target ? { target } : {}), state: 'running' };
}

/** One step per tool the call reaches; `callbackArgs` is the engine's `[callId, name, args]`. */
export function toolSteps(callbackArgs: unknown): MessageStep[] {
  const [, name, args] = Array.isArray(callbackArgs) ? callbackArgs : [];
  return typeof name === 'string' ? innerCalls(name, args).slice(0, 12).map(describe) : [];
}

const ENDED = new Map([['Using', 'Used'], ...Object.values(TOOL_WORDS).map(([, running, done]) => [running, done] as [string, string])]);
export const endedStep = (step: MessageStep, failed: boolean): MessageStep =>
  ({ ...step, label: ENDED.get(step.label) ?? step.label, state: failed ? 'failed' : 'done', endedAt: new Date().toISOString() });

/** Tool results are JSON text; a refused or broken call carries an error. */
export function toolFailed(result: unknown): boolean {
  if (typeof result === 'string' && result.length > ERROR_LIMIT) return false;
  const value = object(parsed(result));
  return value.isError === true || Boolean(value.error) && (typeof value.error === 'string' || typeof object(value.error).message === 'string');
}
