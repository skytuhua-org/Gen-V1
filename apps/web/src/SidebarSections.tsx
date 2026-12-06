import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronRight, MoreHorizontal } from 'lucide-react';
import type { SidebarSectionV1 } from '../../../packages/contracts/sidebar-sections';
import type { ThreadNavigationRow as Thread } from '../../../packages/contracts/shell-read-models';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { ariaKeyShortcuts, chordFor } from './keyboard-bindings';
import { matchesShortcut } from './shell-layout';

const isWorking = (item: Thread) => Boolean(item.runId) || item.status === 'working' || item.status === 'awaiting_input';

/** Members of each user section in R04 precedence order, sorted for display. */
export function useSidebarSections(sections: SidebarSectionV1[] | undefined, rows: Thread[], showWorking: boolean) {
  return useMemo(() => {
    const map = new Map<string, Thread[]>();
    if (!sections) return map;
    const members = (section: SidebarSectionV1) => rows
      .filter(item => !item.presentation?.pinned && item.presentation?.sectionId === section.id && !(showWorking && isWorking(item)) && !item.presentation?.settled)
      .sort((a, b) => (a.presentation?.order ?? 0) - (b.presentation?.order ?? 0) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    for (const section of sections) map.set(section.id, members(section));
    return map;
  }, [sections, rows, showWorking]);
}

/** Inline name field shared by the rename state and the New section ghost row. */
export function SectionNameField({ initial, error, onCommit, onCancel }: { initial: string; error: string; onCommit: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(initial), composing = useRef(false);
  return (
    <span className="sidebar-section-name">
      <input
        autoFocus aria-label="Section name" value={name} maxLength={60}
        aria-invalid={Boolean(error) || undefined} aria-describedby={error ? 'sidebar-section-name-error' : undefined}
        onFocus={event => event.currentTarget.select()}
        onChange={event => setName(event.target.value)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={event => {
          if (composing.current) return;
          if (event.key === 'Enter') { event.preventDefault(); onCommit(name); }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel(); }
        }}
        onBlur={() => { if (!composing.current) onCommit(name); }}
      />
      {error && <span id="sidebar-section-name-error" className="sidebar-section-name-error" aria-live="polite">{error}</span>}
    </span>
  );
}

export function SectionHeader({ section, count, expanded, menuOpen, onMenuOpenChange, onToggle, onRename, onMove, onDelete, canMoveUp, canMoveDown, editing, nameError, onSubmitName, onCancelName }: {
  section: SidebarSectionV1; count: number; expanded: boolean;
  menuOpen: boolean; onMenuOpenChange: (open: boolean) => void;
  onToggle: () => void; onRename: () => void; onMove: (delta: -1 | 1) => void; onDelete: () => void;
  canMoveUp: boolean; canMoveDown: boolean;
  editing: boolean; nameError: string; onSubmitName: (name: string) => void; onCancelName: () => void;
}) {
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (matchesShortcut(event, chordFor('section-rename'))) {
      event.preventDefault();
      onRename();
      return;
    }
    const delta = matchesShortcut(event, chordFor('section-move-up')) ? -1 : matchesShortcut(event, chordFor('section-move-down')) ? 1 : null;
    if (delta !== null) {
      event.preventDefault();
      if ((delta === -1 && canMoveUp) || (delta === 1 && canMoveDown)) onMove(delta);
    }
  };
  const shortcuts = ariaKeyShortcuts([
    'section-rename',
    ...(canMoveUp ? ['section-move-up'] : []),
    ...(canMoveDown ? ['section-move-down'] : []),
  ]);
  return (
    <h2 data-section-header={`section:${section.id}`} aria-expanded={expanded}>
      {editing ? (
        <span className="sidebar-section-edit-row">
          <ChevronRight size={11} />
          <SectionNameField initial={section.name} error={nameError} onCommit={onSubmitName} onCancel={onCancelName} />
        </span>
      ) : (
        <button type="button" aria-expanded={expanded} onClick={onToggle} onKeyDown={keyDown} aria-keyshortcuts={shortcuts} aria-label={`${section.name}, ${count} ${count === 1 ? 'thread' : 'threads'}`}>
          <ChevronRight size={11} />
          <span title={section.name}>{section.name}</span>
          <small className="sidebar-section-count">{count}</small>
        </button>
      )}
      <span className="sidebar-section-actions">
        <ActionMenu label={`Options for section ${section.name}`} icon={<MoreHorizontal size={14} aria-hidden="true" />} iconOnly
          open={menuOpen} onOpenChange={onMenuOpenChange}
          items={[
            { id: 'rename', label: 'Rename', onSelect: onRename },
            { id: 'move-up', label: 'Move up', disabled: !canMoveUp, onSelect: () => onMove(-1) },
            { id: 'move-down', label: 'Move down', disabled: !canMoveDown, onSelect: () => onMove(1) },
            { id: 'delete', label: 'Delete section', onSelect: onDelete },
          ]} />
      </span>
    </h2>
  );
}
