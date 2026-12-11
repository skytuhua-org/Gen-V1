import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Folder, FolderPlus, Palette, Search } from 'lucide-react';
import type { ProjectSummary, WorkspaceAuthority } from '../../../packages/contracts/workspace';
import { projectColorSchema } from '../../../packages/contracts/preferences';
import { Modal } from '../../../packages/ui-shell/Modal';
import { Popover } from '../../../packages/ui-shell/Popover';
import { isComposing } from '../../../packages/ui-shell/list-navigation';
import { PROJECT_PALETTE, projectColor, projectColorKey } from './project-colors';
import './project-picker.css';
import {ErrorState} from '../../../packages/ui-shell/Feedback';

export interface ProjectPickerProps {
  open: boolean;
  /** Dialog title; defaults to "Select project". Launchers may pass intent copy such as "Connect project". */
  title?: string;
  authority: WorkspaceAuthority;
  projects: readonly ProjectSummary[];
  selectedProjectId?: string;
  overview?: ReactNode;
  initialActiveProjectId?: string;
  recentProjectIds?: readonly string[];
  colors: Record<string, string>;
  busy?: boolean;
  error?: string;
  onClose: () => void;
  onSelect: (project: ProjectSummary | null) => void | Promise<void>;
  onAddProject: () => void | Promise<void>;
  onColorChange: (project: ProjectSummary, color: string | null) => void | Promise<void>;
}

// Controllers supply authorized projects and own creation, connection and persistence.
export function ProjectPicker(props: ProjectPickerProps) {
  return props.open ? <ProjectPickerDialog {...props} /> : null;
}

function ProjectPickerDialog({ authority, projects, selectedProjectId, overview, initialActiveProjectId = selectedProjectId, recentProjectIds = [], colors, busy = false, error,
  title = 'Select project', onClose, onSelect, onAddProject, onColorChange }: ProjectPickerProps) {
  const id = useId(), search = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const colorAnchor = useRef<HTMLButtonElement>(null), colorInput = useRef<HTMLInputElement>(null), dialogRef = useRef<HTMLElement | null>(null);
  const restoreColorFocus = useRef(false);
  const pending = useRef(false);
  const [working, setWorking] = useState(false), [failure, setFailure] = useState('');
  const [query, setQuery] = useState(''), [activeKey, setActiveKey] = useState(initialActiveProjectId ? projectColorKey(authority, initialActiveProjectId) : '');
  const [colorKey, setColorKey] = useState<string | null>(null), [custom, setCustom] = useState(''), [colorError, setColorError] = useState('');
  const locked = busy || working;
  const choices = useMemo(() => {
    const scoped = projects.filter(project =>
      projectColorKey(project.authority, project.id) === projectColorKey(authority, project.id) &&
      (authority.kind !== 'local' || Boolean(project.rootPath)));
    const rank = (project: ProjectSummary) => { const index = recentProjectIds.indexOf(project.id); return index < 0 ? Infinity : index; };
    const ordered = [...scoped].sort((a, b) => rank(a) - rank(b));
    const all: (ProjectSummary | null)[] = authority.kind === 'local' ? [null, ...ordered] : ordered;
    const terms = query.trim().toLowerCase().split(/\s+/);
    return all.filter(project => terms.every(term => `${project?.name ?? 'No project'} ${project?.rootPath ?? ''} ${project?.repository ?? ''}`.toLowerCase().includes(term)));
  }, [projects, authority, recentProjectIds, query]);
  const keyOf = (project: ProjectSummary | null) => project ? projectColorKey(project.authority, project.id) : '';
  const activeIndex = Math.max(0, choices.findIndex(project => keyOf(project) === activeKey));
  const active = choices[activeIndex];
  const activeIdentity = choices.length ? keyOf(active) : undefined;
  const choiceOrder = choices.map(keyOf).join('\n');
  const editing = choices.find(project => project && keyOf(project) === colorKey);
  const override = editing ? colors[keyOf(editing)] : undefined;
  const customValue = projectColorSchema.safeParse(custom.trim());
  const canSaveCustom = !locked && customValue.success && customValue.data.toLowerCase() !== override?.toLowerCase();
  const shownColorError = custom.trim() && !customValue.success ? customValue.error.issues[0]?.message : colorError;
  const optionId = (index: number) => `${id}-project-${index}`;

  useLayoutEffect(() => { search.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => { dialogRef.current = colorAnchor.current?.closest<HTMLElement>('.ui-modal.project-picker') ?? null; });

  useLayoutEffect(() => {
    const container = list.current, row = container?.children[activeIndex] as HTMLElement | undefined;
    if (!container || !row) return;
    if (row.offsetTop < container.scrollTop) container.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > container.scrollTop + container.clientHeight) container.scrollTop = row.offsetTop + row.offsetHeight - container.clientHeight;
  }, [activeIndex, activeIdentity, choiceOrder]);

  const run = async (action: () => void | Promise<void>, color = false) => {
    if (busy || pending.current) return;
    pending.current = true; setWorking(true); setFailure(''); setColorError('');
    try { await action(); }
    catch (cause) { const message = cause instanceof Error ? cause.message : String(cause); if (color) setColorError(message); else setFailure(message); }
    finally { pending.current = false; setWorking(false); }
  };
  useLayoutEffect(() => {
    if (!locked && !colorKey && restoreColorFocus.current) {
      restoreColorFocus.current = false;
      colorAnchor.current?.focus({preventScroll:true});
    }
  }, [locked, colorKey]);
  const closeColor = () => { if (!pending.current && !busy) { setColorKey(null); colorAnchor.current?.focus(); } };
  const saveColor = (value: string | null, close = true) => {
    if (!editing || locked) return;
    if (value !== null && !projectColorSchema.safeParse(value).success) { setColorError('Choose a six-digit hex color, such as #4F6EFF.'); return; }
    void run(async () => { await onColorChange(editing, value); if (close) { restoreColorFocus.current = true; setColorKey(null); } }, true);
  };

  return <Modal open title={title} className={`project-picker${selectedProjectId && overview ? ' project-picker-with-overview' : ''}`} onClose={() => { if (!busy && !pending.current) onClose(); }}>
    {Boolean(selectedProjectId && overview) && <section className="project-picker-overview" aria-label="Project overview"><h3>Current project</h3>{overview}</section>}
    <section className="project-picker-switch" aria-label="Switch project"><h3>Switch project</h3>
    <div className="project-picker-search"><Search size={16} aria-hidden="true" /><input ref={search} type="text" role="combobox" aria-label="Search projects"
      aria-autocomplete="list" aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={choices.length ? optionId(activeIndex) : undefined}
      placeholder="Search projects" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
        if (isComposing(event)) { if (event.key === 'Escape') event.preventDefault(); return; }
        if (event.altKey || event.ctrlKey || event.metaKey || locked) return;
        // Home/End stay caret and selection keys mid-text; they navigate the list only when a collapsed caret is already at that edge.
        if ((event.key === 'Home' || event.key === 'End') && (event.shiftKey
          || event.currentTarget.selectionStart !== event.currentTarget.selectionEnd
          || event.currentTarget.selectionStart !== (event.key === 'Home' ? 0 : event.currentTarget.value.length))) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End' || event.key === 'PageUp' || event.key === 'PageDown') {
          event.preventDefault();
          if (choices.length) {
            const count = choices.length, next = event.key === 'ArrowDown' ? (activeIndex + 1) % count
              : event.key === 'ArrowUp' ? (activeIndex - 1 + count) % count
              : event.key === 'Home' ? 0
              : event.key === 'End' ? count - 1
              : event.key === 'PageUp' ? Math.max(0, activeIndex - 10) : Math.min(count - 1, activeIndex + 10);
            setActiveKey(keyOf(choices[next]));
          }
        } else if (event.key === 'Enter') {
          event.preventDefault(); if (choices.length) void run(() => onSelect(active));
        }
      }} /></div>
    <div ref={list} id={`${id}-list`} role="listbox" aria-label="Projects" aria-busy={locked} className="project-picker-list">
      {choices.map((project, index) => {
        const key = keyOf(project), selected = project ? selectedProjectId === project.id : !selectedProjectId;
        return <button type="button" role="option" tabIndex={-1} key={key} id={optionId(index)} aria-label={project?.name ?? 'No project'}
          aria-selected={selected} data-active={index === activeIndex} disabled={locked} className="project-picker-option"
          onClick={() => { setActiveKey(key); void run(() => onSelect(project)); }}>
          {project ? <span className="project-picker-dot" role="img" aria-label="connected" /> : <Folder size={14} aria-hidden="true" />}
          <span className="project-picker-label"><span>{project?.name ?? 'No project'}</span>{project && <small>{project.rootPath ?? project.repository}</small>}</span>
          {selected ? <small className="project-picker-recent">Current</small> : project && recentProjectIds.includes(project.id) && <small className="project-picker-recent">Recent</small>}
        </button>;
      })}
    </div>
    {!choices.length && <p className="project-picker-empty">{query ? 'No matching projects.' : 'No connected projects.'}</p>}
    {(failure || error) && <ErrorState className="project-picker-error" message={failure || error || ''}/>}
    </section>
    <footer className="project-picker-footer">
      <button type="button" disabled={locked} onClick={() => void run(onAddProject)}><FolderPlus size={15} />Add project</button>
      <button type="button" ref={colorAnchor} disabled={locked || !active} aria-label={active ? `Change color for ${active.name}` : 'Change color'} aria-expanded={Boolean(editing)} onClick={() => { if (!active) return;
        setColorKey(keyOf(active)); setCustom(colors[keyOf(active)] ?? ''); setColorError('');
      }}><Palette size={15} /><span>Change color</span></button>
    </footer>
    <p className="project-picker-hint">↑↓ navigate · Enter select · Esc close</p>
    <Popover anchor={colorAnchor} open={Boolean(editing)} width={296} height={248} initialFocus={colorInput} onDismiss={closeColor} getBoundary={() => dialogRef.current?.getBoundingClientRect() ?? null}
      role="group" aria-label="Project color" tabIndex={-1} className="ui-control-popup project-picker-colors" data-popover-motion onKeyDown={event => {
        if (isComposing(event) && event.key === 'Escape') { event.preventDefault(); return; }
        if (event.key === 'Escape' && locked) { event.preventDefault(); event.stopPropagation(); }
      }}>
      <div className="project-picker-color-grid">
        <div className="project-picker-swatches">{Object.entries(PROJECT_PALETTE).map(([name, value]) => { const pressed = override?.toLowerCase() === value.toLowerCase(); return <button type="button" key={name} disabled={locked} aria-label={name}
          aria-pressed={pressed} onClick={() => saveColor(value, false)}>
          <span style={{ backgroundColor: value }} aria-hidden="true" />{pressed && <Check size={12} className="project-picker-swatch-check" aria-hidden="true" />}</button>; })}</div>
        {editing && <p className="project-picker-current" aria-live="polite">{override ? (Object.entries(PROJECT_PALETTE).find(([, value]) => value.toLowerCase() === override.toLowerCase())?.[0] ? `Current: ${Object.entries(PROJECT_PALETTE).find(([, value]) => value.toLowerCase() === override.toLowerCase())![0]}` : `Current: Custom ${override.toUpperCase()}`) : `Current: Automatic (${projectColor(editing.authority, editing.id, colors)?.toUpperCase() ?? '—'})`}</p>}
        <form id="project-picker-color-form" onSubmit={event => { event.preventDefault(); if (canSaveCustom) saveColor(customValue.data); }}><label>Custom color<input ref={colorInput} aria-label="Custom color" value={custom} maxLength={80} readOnly={locked}
          aria-invalid={Boolean(shownColorError)} aria-describedby={shownColorError ? 'project-picker-color-error' : undefined}
          onChange={event => { setCustom(event.target.value); setColorError(''); }} onKeyDown={event => { if (isComposing(event) && event.key === 'Enter') event.preventDefault(); }} placeholder="#4F6EFF" spellCheck={false} /></label></form>
      </div>
      {shownColorError && <p role="alert" id="project-picker-color-error" className="project-picker-color-error">{shownColorError}</p>}
      <div className="project-picker-color-footer" data-has-error={Boolean(shownColorError) || undefined}>
        <button type="submit" form="project-picker-color-form" disabled={!canSaveCustom}>Save color</button>
        <button type="button" disabled={locked} aria-pressed={!override} onClick={() => {if (override) saveColor(null);}}>Use automatic color</button>
      </div>
    </Popover>
  </Modal>;
}
