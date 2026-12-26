import { ChevronRight, Webhook } from 'lucide-react';
import type { Message, TurnTimingV1 } from '../../../packages/contracts';
import { Markdown } from './Markdown';
import { CopyButton } from './CopyButton';
import type { TimeFormat } from './time-format';
import { turnSummary } from './TurnDuration';

export function groupWorkActivity(messages: Message[], artifactMessageIds: Set<string>) {
  const rows: { message: Message; updates?: Message[] }[] = [];
  let updates: Message[] | undefined;
  for (const message of messages) {
    const hasArtifact = artifactMessageIds.has(message.id);
    if (message.role === 'assistant' && !message.content.trim() && !hasArtifact) continue;
    if (message.role === 'activity' && !hasArtifact) {
      if (!updates) { updates = []; rows.push({ message, updates }); }
      updates.push(message);
    } else {
      updates = undefined;
      rows.push({ message, ...(message.role === 'activity' ? { updates: [message] } : {}) });
    }
  }
  return rows;
}

/** One fold per stretch of work. A finished turn names its duration on its first fold. */
export function WorkActivity({ updates, timing, timeFormat = 'system' }: { updates: Message[]; timing?: TurnTimingV1; timeFormat?: TimeFormat }) {
  const turn = timing && turnSummary(timing, timeFormat);
  return <details className="activity">
    <summary title={turn?.title}><ChevronRight size={14} aria-hidden="true" />{turn ? <span>{turn.label} <time dateTime={turn.iso}>{turn.duration}</time></span> : <span>{updates.length} {updates.length === 1 ? 'step' : 'steps'}</span>}</summary>
    <ol aria-label="Activity updates">{updates.map(update => {
      if (update.activityKind !== 'hook') return <li key={update.id}><Markdown text={update.content} /><CopyButton text={update.content} label="Copy update"/></li>;
      const boundary = update.content.indexOf('\n'), line = boundary < 0 ? update.content : update.content.slice(0, boundary), output = boundary < 0 ? '' : update.content.slice(boundary + 1);
      return <li key={update.id} className="activity-hook"><Webhook size={13} aria-hidden="true"/><div className="activity-hook-body"><Markdown text={line} />{output && <details className="activity-hook-output"><summary>Hook output</summary><pre>{output}</pre></details>}</div><CopyButton text={update.content} label="Copy update"/></li>;
    })}</ol>
  </details>;
}
