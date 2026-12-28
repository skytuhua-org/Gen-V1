import { useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { toast } from '../../../packages/ui-shell/Toast';
import { command } from './api';
import type { SettingsData } from './settings-data';
import { settingsOperation } from './settings-operations';

type GrantResourceRow = SettingsData['resources'][number];

export function GrantResources({
  resources,
  busy,
  setBusy,
  setError,
  refresh,
}: {
  resources: readonly GrantResourceRow[];
  busy: boolean;
  setBusy: (value: boolean) => void;
  setError: (message: string) => void;
  refresh: () => Promise<void>;
}) {
  const groups: { key: string; label: string; kind: string; path: string; writable: boolean; grants: GrantResourceRow[] }[] = [];
  for (const resource of resources) {
    const key = `${resource.path}${resource.writable ? '|w' : '|r'}`;
    const existing = groups.find(group => group.key === key);
    if (existing) existing.grants.push(resource);
    else groups.push({ key, label: resource.label, kind: resource.kind, path: resource.path, writable: resource.writable, grants: [resource] });
  }
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());

  const collapseConfirm = (key: string) => {
    setConfirming(null);
    requestAnimationFrame(() => rows.current.get(key)?.querySelector<HTMLButtonElement>('.ui-action-trigger')?.focus());
  };

  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    void settingsOperation(action)
      .catch(cause => setError(cause instanceof Error ? cause.message : 'The change could not be saved. Try again.'))
      .finally(() => setBusy(false));
  };

  const changePermission = (group: typeof groups[number], writable: boolean) => {
    if (writable === group.writable) return;
    run(async () => {
      for (const grant of group.grants) await command('resource.update', { resourceId: grant.id, writable }, grant.threadId);
      await refresh();
    });
  };

  const revoke = (group: typeof groups[number]) => {
    setConfirming(null);
    setRemoving(group.key);
    const reduced = typeof document !== 'undefined' && document.documentElement.matches(':is([data-motion=reduced],[data-motion=off])');
    const delay = reduced ? 0 : 150;
    run(async () => {
      try {
        await new Promise(resolve => setTimeout(resolve, delay));
        for (const grant of group.grants) await command('resource.revoke', { resourceId: grant.id }, grant.threadId);
        await refresh();
        toast(`${group.label} removed.`);
      } finally {
        setRemoving(null);
      }
    });
  };

  return (
    <div className="settings-records">
      {groups.map(group => {
        const count = group.grants.length;
        const ownerCount = new Set(group.grants.map(grant => grant.threadId)).size;
        const ownerLabel = ownerCount === 1 ? group.grants[0].threadTitle || '1 thread' : `${ownerCount} threads`;
        const items = [
          { id: 'read-only', label: 'Read only', checked: !group.writable, onSelect: () => changePermission(group, false) },
          { id: 'approved-changes', label: 'Edits with approval', checked: group.writable, onSelect: () => changePermission(group, true) },
          { id: 'remove-grant', label: 'Remove access', onSelect: () => setConfirming(group.key) },
        ];
        return (
          <div
            key={group.key}
            ref={element => {
              if (element) rows.current.set(group.key, element);
              else rows.current.delete(group.key);
            }}
            className={`grant-row${removing === group.key ? ' removing' : ''}`}
          >
            <div className="grant-main">
              <strong>{group.label}{count > 1 ? <span className="grant-count">×{count}</span> : null}</strong>
              <span className="grant-owner" title={ownerLabel}>{ownerLabel}</span>
              <span className="grant-path" title={`${group.path} · ${ownerLabel}`}>{group.path}</span>
            </div>
            <span className="settings-state">{group.writable ? 'Edits with approval' : 'Read only'}</span>
            <ActionMenu
              label={`${group.label} options`}
              icon={<MoreHorizontal size={14} aria-hidden="true" />}
              iconOnly
              open={openMenu === group.key}
              onOpenChange={open => setOpenMenu(open ? group.key : null)}
              disabled={busy}
              items={items}
            />
            {confirming === group.key ? (
              <div
                className="grant-confirm"
                role="group"
                aria-label={`Remove ${group.label}?`}
                onKeyDown={event => {
                  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); collapseConfirm(group.key); return; }
                  if (event.key === 'Tab') {
                    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
                    if (buttons.length === 0) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                    const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index === buttons.length - 1 ? 0 : index + 1);
                    buttons[next]?.focus();
                  }
                }}
              >
                <span>{count > 1 ? `Remove ${group.label} from ${ownerLabel}?` : `Remove ${group.label}?`}</span>
                <button type="button" className="danger ghost" autoFocus disabled={busy} onClick={() => revoke(group)}>Remove</button>
                <button type="button" className="ghost" disabled={busy} onClick={() => collapseConfirm(group.key)}>Keep</button>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
