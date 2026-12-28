import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Folder, FolderPlus, Search } from 'lucide-react';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import type { ProjectSummary, WorkspaceAuthority } from '../../../packages/contracts/workspace';
import { Modal } from '../../../packages/ui-shell/Modal';
import { isComposing } from '../../../packages/ui-shell/list-navigation';
import { projectColorKey } from './project-colors';
import { ProjectIcon } from './SidebarThreadRow';
import { ErrorState } from '../../../packages/ui-shell/Feedback';
import './project-picker.css';

export interface ProjectPickerProps {
  open: boolean;
  title?: string;
  authority: WorkspaceAuthority;
  projects: readonly ProjectSummary[];
  preferences: UiPreferences;
  selectedProjectId?: string;
  initialActiveProjectId?: string;
  recentProjectIds?: readonly string[];
  busy?: boolean;
  error?: string;
  onClose: () => void;
  onSelect: (project: ProjectSummary | null) => void | Promise<void>;
  onAddProject: () => void | Promise<void>;
}

export function ProjectPicker(props: ProjectPickerProps) {
  return props.open ? <ProjectPickerDialog {...props} /> : null;
}

/** One line that keeps the last two folders in view. */
function ProjectPath({ path }: { path: string }) {
  const cut = Math.max(0, path.search(/[\\/][^\\/]+[\\/][^\\/]+[\\/]?$/));
  return <small title={path}><span>{path.slice(0, cut)}</span><span>{path.slice(cut)}</span></small>;
}

function ProjectPickerDialog({
  authority,
  projects,
  preferences,
  selectedProjectId,
  initialActiveProjectId = selectedProjectId,
  recentProjectIds = [],
  busy = false,
  error,
  title = 'Select project',
  onClose,
  onSelect,
  onAddProject,
}: ProjectPickerProps) {
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState('');
  const [query, setQuery] = useState('');
  const [activeKey, setActiveKey] = useState(initialActiveProjectId ? projectColorKey(authority, initialActiveProjectId) : '');
  const locked = busy || working;

  const choices = useMemo(() => {
    const scoped = projects.filter(
      project =>
        projectColorKey(project.authority, project.id) === projectColorKey(authority, project.id) &&
        (authority.kind !== 'local' || Boolean(project.rootPath)),
    );
    const rank = (project: ProjectSummary) => {
      const index = recentProjectIds.indexOf(project.id);
      return index < 0 ? Infinity : index;
    };
    const ordered = [...scoped].sort((a, b) => rank(a) - rank(b));
    const all: (ProjectSummary | null)[] = authority.kind === 'local' ? [null, ...ordered] : ordered;
    const terms = query.trim().toLowerCase().split(/\s+/);
    return all.filter(project =>
      terms.every(term => `${project?.name ?? 'No project'} ${project?.rootPath ?? ''} ${project?.repository ?? ''}`.toLowerCase().includes(term)),
    );
  }, [projects, authority, recentProjectIds, query]);

  const keyOf = (project: ProjectSummary | null) => (project ? projectColorKey(project.authority, project.id) : '');
  const activeIndex = Math.max(0, choices.findIndex(project => keyOf(project) === activeKey));
  const active = choices[activeIndex];
  const activeIdentity = choices.length ? keyOf(active) : undefined;
  const choiceOrder = choices.map(keyOf).join('\n');
  const optionId = (index: number) => `${id}-project-${index}`;

  useLayoutEffect(() => {
    search.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const container = list.current;
    const row = container?.children[activeIndex] as HTMLElement | undefined;
    if (!container || !row) return;
    if (row.offsetTop < container.scrollTop) container.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > container.scrollTop + container.clientHeight) {
      container.scrollTop = row.offsetTop + row.offsetHeight - container.clientHeight;
    }
  }, [activeIndex, activeIdentity, choiceOrder]);

  const run = async (action: () => void | Promise<void>) => {
    if (busy || pending.current) return;
    pending.current = true;
    setWorking(true);
    setFailure('');
    try {
      await action();
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      setWorking(false);
    }
  };

  return (
    <Modal open title={title} className="project-picker" onClose={() => { if (!busy && !pending.current) onClose(); }}>
      <div className="project-picker-search">
        <Search size={16} aria-hidden="true" />
        <input
          ref={search}
          type="text"
          role="combobox"
          aria-label="Search projects"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={choices.length ? optionId(activeIndex) : undefined}
          placeholder="Search projects"
          spellCheck={false}
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (isComposing(event)) {
              if (event.key === 'Escape') event.preventDefault();
              return;
            }
            if (event.altKey || event.ctrlKey || event.metaKey || locked) return;
            if (
              (event.key === 'Home' || event.key === 'End') &&
              (event.shiftKey ||
                event.currentTarget.selectionStart !== event.currentTarget.selectionEnd ||
                event.currentTarget.selectionStart !== (event.key === 'Home' ? 0 : event.currentTarget.value.length))
            ) {
              return;
            }
            if (
              event.key === 'ArrowDown' ||
              event.key === 'ArrowUp' ||
              event.key === 'Home' ||
              event.key === 'End' ||
              event.key === 'PageUp' ||
              event.key === 'PageDown'
            ) {
              event.preventDefault();
              if (choices.length) {
                const count = choices.length;
                const next =
                  event.key === 'ArrowDown'
                    ? (activeIndex + 1) % count
                    : event.key === 'ArrowUp'
                      ? (activeIndex - 1 + count) % count
                      : event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? count - 1
                          : event.key === 'PageUp'
                            ? Math.max(0, activeIndex - 10)
                            : Math.min(count - 1, activeIndex + 10);
                setActiveKey(keyOf(choices[next]));
              }
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (choices.length) void run(() => onSelect(active));
            }
          }}
        />
      </div>
      <div ref={list} id={`${id}-list`} role="listbox" aria-label="Projects" aria-busy={locked} className="project-picker-list">
        {choices.map((project, index) => {
          const key = keyOf(project);
          const selected = project ? selectedProjectId === project.id : !selectedProjectId;
          return (
            <button
              type="button"
              role="option"
              tabIndex={-1}
              key={key}
              id={optionId(index)}
              aria-label={project?.name ?? 'No project'}
              aria-selected={selected}
              data-active={index === activeIndex}
              disabled={locked}
              className="project-picker-option"
              onClick={() => {
                setActiveKey(key);
                void run(() => onSelect(project));
              }}
            >
              {project ? <ProjectIcon project={{ projectId: project.id, projectName: project.name }} preferences={preferences} /> : <Folder size={14} aria-hidden="true" />}
              <span className="project-picker-label">
                <span>{project?.name ?? 'No project'}</span>
                {project && <ProjectPath path={project.rootPath ?? project.repository ?? ''} />}
              </span>
              {selected ? <small className="project-picker-recent">Current</small> : project && recentProjectIds.includes(project.id) && <small className="project-picker-recent">Recent</small>}
            </button>
          );
        })}
      </div>
      {!choices.length && <p className="project-picker-empty">{query ? 'No matching projects.' : 'No connected projects.'}</p>}
      {(failure || error) && <ErrorState className="project-picker-error" message={failure || error || ''} />}
      <footer className="project-picker-footer">
        <button type="button" disabled={locked} onClick={() => void run(onAddProject)}>
          <FolderPlus size={15} aria-hidden="true" />
          Add project
        </button>
      </footer>
    </Modal>
  );
}
