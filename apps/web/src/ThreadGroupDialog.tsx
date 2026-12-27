import { useRef, useState } from 'react';
import { Folder, Plus } from 'lucide-react';
import type { ThreadGroup } from '../../../packages/contracts';
import { Dialog } from './app-panels';

/** Pick a group for a chat, type a new one, or give a group another name. */
export function ThreadGroupDialog({ title, rename, groups, current, close, choose }: {
  title: string;
  rename?: ThreadGroup;
  groups: { group: ThreadGroup; count: number }[];
  /** The group the chat is in now. */
  current?: string;
  close: () => void;
  choose: (group: ThreadGroup) => void;
}) {
  const [name, setName] = useState(rename?.name ?? ''), input = useRef<HTMLInputElement>(null);
  const typed = name.replace(/\s+/g, ' ').trim(), same = groups.find(({ group }) => group.name.toLowerCase() === typed.toLowerCase() && group.id !== rename?.id);
  const shown = rename ? [] : groups.filter(({ group }) => group.id !== current && group.name.toLowerCase().includes(typed.toLowerCase()));
  return (
    <Dialog title={rename ? 'Rename group' : title} initialFocusRef={input} close={close}>
      <form className="group-form" onSubmit={event => {
        event.preventDefault();
        if (typed) choose(rename ? { id: rename.id, name: typed } : same?.group ?? { id: crypto.randomUUID(), name: typed });
      }}>
        <input ref={input} aria-label="Group name" placeholder={groups.length ? 'Find a group or type a new name' : 'Group name'} value={name} maxLength={60} onFocus={event => event.target.select()} onChange={event => setName(event.target.value)} />
        {rename && same && <p role="status" className="error-text">Another group already has this name.</p>}
        {shown.length > 0 && <ul aria-label="Groups">
          {shown.map(({ group, count }) => <li key={group.id}><button type="button" onClick={() => choose(group)}><Folder size={14} aria-hidden="true" /><span>{group.name}</span><small>{count}</small></button></li>)}
        </ul>}
        <footer className="dialog-actions">
          <button type="button" className="quiet" onClick={close}>Cancel</button>
          <button className="primary" disabled={!typed || Boolean(rename && same) || same?.group.id === current && Boolean(current)}>{rename ? 'Save name' : same ? `Add to ${same.group.name}` : <><Plus size={13} aria-hidden="true" />Create group</>}</button>
        </footer>
      </form>
    </Dialog>
  );
}
