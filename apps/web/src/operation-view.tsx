import type { ReactNode } from 'react';
import { Database, FilePen, FileText, FlaskConical, ImageDown, MessageCircleMore, Plug, ShieldQuestion } from 'lucide-react';
import type { Operation } from '../../../packages/contracts';

export interface OperationView { icon: ReactNode; title: string; done: string; detail?: string; note?: string; action: string }
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** Descriptions are written for the agent too, so hashes and ids are replaced before a person reads them. */
const plain = (description: string) => description
  .replace(/\s+(?:and\s+)?(?:resource\s+)?version\s+[a-f0-9]{64}\b/gi, '')
  .replace(/\bSHA-256\s+[a-f0-9]{64}\b/gi, 'its recorded SHA-256')
  .replace(/\b[a-f0-9]{64}\b/gi, 'its recorded hash')
  .replace(/(?<![\\/])\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, 'the recorded operation');

/** What an action does, in the words of the person who approves it. */
export function operationView({ kind, args, description }: Operation): OperationView {
  const caption = plain(description), path = text(args.path), fallback = { title: caption, done: caption, action: 'Approve' };
  if (kind === 'thread.message' && text(args.title)) return { icon: <MessageCircleMore/>, title: `Message to ${text(args.title)}`, done: `Message sent to ${text(args.title)}`, detail: text(args.message), note: args.reply === true ? 'The answer comes back to this chat.' : undefined, action: 'Send' };
  if (kind === 'integration.mcp' && text(args.tool)) return { icon: <Plug/>, title: `Use ${text(args.tool)}`, done: `Used ${text(args.tool)}`, detail: `From your MCP server ${text(args.server)}`, action: 'Approve' };
  if (kind === 'file.replace') return { ...fallback, icon: <FilePen/>, ...(path ? { title: `Edit ${path}`, done: `Edited ${path}` } : {}), detail: text(args.changeSummary) };
  const binding = args.executionBinding as { executable?: { path?: unknown }; cwd?: { path?: unknown }; argv?: unknown; runtime?: { foregroundWaitMs?: unknown } } | undefined, file = text(args.testFile);
  const program = text(binding?.executable?.path), folder = text(binding?.cwd?.path), wait = Number(binding?.runtime?.foregroundWaitMs);
  // The whole command and its folder stay in sight: this is what the person approves.
  if (kind === 'repository.test' && file && program && folder && Array.isArray(binding?.argv)) return { icon: <FlaskConical/>, title: `Run the test ${file}`, done: `Ran the test ${file}`, detail: `Command: ${[program, ...binding.argv].join(' ')}\nFolder: ${folder}`, note: Number.isFinite(wait) ? `Stops by itself after ${wait / 1000} seconds.` : undefined, action: 'Approve' };
  const icon = kind.startsWith('integration.') ? <Plug/> : kind === 'repository.test' ? <FlaskConical/> : kind.startsWith('database.') ? <Database/> : kind.startsWith('pdf.') ? <FileText/> : kind.startsWith('image.') ? <ImageDown/> : <ShieldQuestion/>;
  return { ...fallback, icon };
}
