import { Clock, FileDiff, GitBranch, MessageSquare, Server, Users } from 'lucide-react';
import type { ThreadNavigationRow as Thread } from '../../../packages/contracts/shell-read-models';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import { HoverCard } from '../../../packages/ui-shell/Tooltip';
import { displayThreadTitle } from './thread-title';
import { machineName } from './api';
import { useChatContext } from './chat-context';
import { ProviderIcon } from './provider-icons';
import { ProjectIcon, threadAge } from './SidebarThreadRow';
import type { SidebarDetail } from './sidebar-rows';

/** What the pointer rests on, one fact per line, next to the row. */
export function SidebarThreadCard({ item, detail, modelName, anchor, now, preferences }: {
  item: Thread; detail?: SidebarDetail; modelName?: string; anchor: HTMLElement; now: number; preferences: UiPreferences;
}) {
  const context = useChatContext(item);
  const age = threadAge(item.updatedAt, now), provider = item.modelId?.split('/')[0], files = detail?.files.length ?? 0;
  const machine = context?.machineName ?? machineName;
  return (
    <HoverCard anchor={anchor} className="sidebar-thread-card">
      <strong>{displayThreadTitle(item)}</strong>
      <span><ProjectIcon project={item} preferences={preferences} />{item.projectName ?? 'No project'}</span>
      {machine && <span><Server size={14} aria-hidden="true" />{machine}</span>}
      {context?.branch && <span><GitBranch size={14} aria-hidden="true" />{context.branch}</span>}
      {item.modelId && <span>{provider && <ProviderIcon provider={provider} size={14} />}{modelName ?? item.modelId.split('/').at(-1)}</span>}
      {item.group && <span><Users size={14} aria-hidden="true" />{item.group.name}</span>}
      {files > 0 && <span><FileDiff size={14} aria-hidden="true" />{files} {files === 1 ? 'file' : 'files'} changed</span>}
      {Boolean(detail?.messages) && <span><MessageSquare size={14} aria-hidden="true" />{detail!.messages} {detail!.messages === 1 ? 'message' : 'messages'}</span>}
      <span><Clock size={14} aria-hidden="true" />{age === 'now' ? 'Used just now' : `Used ${age} ago`}</span>
    </HoverCard>
  );
}
