import {z} from 'zod';
import {skillReferenceSchema} from '../../../packages/contracts/skill-catalog';

export interface CommandToken {start: number; end: number; query: string}
export function commandToken(text: string, caret: number, selectionEnd = caret): CommandToken | null {
  if (selectionEnd !== caret || caret < 0 || caret > text.length) return null;
  const match = /(?:^|\s)(\/[^\s/\\]*)$/u.exec(text.slice(0, caret));
  if (!match || match[1].length > 201) return null;
  const start = caret - match[1].length;
  const tail = /^[^\s/\\]*/u.exec(text.slice(caret))![0];
  const end = caret + tail.length;
  if (text[end] === '/' || text[end] === '\\') return null;
  return {start, end, query: match[1].slice(1)};
}
export function replaceCommandToken(text: string, token: CommandToken) {
  if (token.start < 0 || token.end > text.length || !/^\/[^\s/\\]*$/u.test(text.slice(token.start, token.end))) throw Error('The command token changed.');
  const head = text.slice(0, token.start), tail = text.slice(token.end);
  const collapse = tail.startsWith(' ') && (head.endsWith(' ') || head === '');
  return {text: head + (collapse ? tail.slice(1) : tail), caret: token.start};
}
export type CommandMode = 'plan' | 'build';
/** Commands that need a chat with messages. */
export type ChatCommand = 'side' | 'compact' | 'learn';
export interface BuiltinCommand {id: 'model' | 'plan' | 'build' | ChatCommand; description: string; alias?: string}
const chatCommands: Record<ChatCommand, Omit<BuiltinCommand, 'id'>> = {
  side: {description: 'Ask a side question while the main work continues', alias: 'btw'},
  compact: {description: 'Shorten the context: the model gets a summary of the older messages'},
  learn: {description: 'Save what worked in this chat as a skill'},
};
export function builtinCommands(): BuiltinCommand[] {
  return [{id: 'model', description: 'Choose a model'}, {id: 'plan', description: 'Switch to Plan'}, {id: 'build', description: 'Switch to Build'}];
}
/** The already-active mode's command is a no-op: /plan maps to 'plan', /build to Build. */
export function builtinOptions(query: string, mode?: CommandMode, chat: readonly ChatCommand[] = []): BuiltinCommand[] {
  const activeModeId = mode === 'plan' ? 'plan' : mode === 'build' ? 'build' : null;
  return [...builtinCommands(), ...chat.map(id => ({id, ...chatCommands[id]}))].filter(item => (item.id.includes(query.toLowerCase()) || item.alias?.startsWith(query.toLowerCase())) && item.id !== activeModeId);
}
export const skillBindingSchema = z.strictObject({
  id: z.string().uuid(), name: z.string().min(1).max(240), source: z.string().min(1).max(240),
  ref: skillReferenceSchema.refine(ref => ref.scope.kind === 'personal'),
});
export const skillBindingsSchema = z.array(skillBindingSchema).max(8).refine(items => new Set(items.map(item => item.id)).size === items.length);
export type SkillBinding = z.infer<typeof skillBindingSchema>;

/** Conservative pixel allowances matching the popover's non-option rows in composer-commands.css. */
const commandPaletteMetrics = {cap: 352, minimum: 110, row: 42, hint: 26, status: 29, sourceRow: 17, sourcesCap: 76, sourcesBase: 19, more: 30, padding: 16} as const;
export interface CommandPaletteLayout {options: number; loading: boolean; error: boolean; skillStatus: boolean; unavailableSources: number; nextCursor: boolean}
/** Option rows plus exactly the footer/status blocks the JSX renders for the same state. */
export function commandPaletteHeight(layout: CommandPaletteLayout) {
  const m = commandPaletteMetrics;
  const status = (layout.loading ? m.status : 0) + (layout.error ? m.status : 0)
    + (!layout.loading && !layout.error && !layout.options && !layout.unavailableSources ? m.status : 0)
    + (layout.skillStatus ? m.status : 0);
  const sources = layout.unavailableSources ? Math.min(m.sourcesCap, layout.unavailableSources * m.sourceRow + m.sourcesBase) : 0;
  const chrome = m.hint + status + sources + (layout.nextCursor ? m.more : 0) + m.padding;
  return Math.min(m.cap, Math.max(layout.options ? m.minimum : 0, sources + status + m.hint + m.padding + (layout.options ? m.row : 0), layout.options * m.row + chrome));
}
