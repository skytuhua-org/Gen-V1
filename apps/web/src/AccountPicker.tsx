/*
 * Account picker selection and row composition adapted from T3 Code
 * apps/web/src/components/settings/ChatGptAccountPicker.tsx.
 * Copyright (c) 2026 T3 Tools Inc. MIT License.
 * Source and complete license: third-party/t3code/README.md.
 */
import { useState } from 'react';
import { Check, MoreHorizontal, Plus } from 'lucide-react';
import type { ConnectionAccount } from '../../../packages/contracts/accounts';
import type { SubscriptionConnection } from '../../../packages/contracts/connections';
import { ActionMenu } from '../../../packages/ui-shell/ActionMenu';
import { useSettingsDraft } from './settings-drafts';

export const LEGACY_ACCOUNT = 'legacy-connection';
export type AccountAction = (type: string, payload: Record<string, unknown>) => Promise<boolean>;

export function AccountPicker({
  connection,
  accounts,
  selectedAccountId,
  selectedMethodId,
  select,
  busy,
  run,
}: {
  connection: SubscriptionConnection;
  accounts: ConnectionAccount[];
  selectedAccountId: string | null | undefined;
  selectedMethodId: string;
  select: (id: string) => void;
  busy: string;
  run: AccountAction;
}) {
  const providerAccounts = accounts.filter(account => account.providerId === connection.id);
  const [editing, setEditing] = useState<{ id?: string } | null>(null);
  const [label, setLabel] = useState('');
  const [savingDefault, setSavingDefault] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);

  useSettingsDraft(Boolean(editing) && label !== (providerAccounts.find(account => account.id === editing?.id)?.label ?? ''));

  const selected = providerAccounts.find(account => account.id === selectedAccountId);
  const defaultMethodId = selected?.enabled ? selected.id : LEGACY_ACCOUNT;
  const choiceLabel = providerAccounts.find(account => account.id === selectedMethodId)?.label ?? 'Main account';
  const changed = selectedMethodId !== defaultMethodId;

  const useAccount = async () => {
    if (busy || !changed) return;
    setSavingDefault(true);
    try {
      await run('account.select', {
        providerId: connection.id,
        accountId: selectedMethodId === LEGACY_ACCOUNT ? null : selectedMethodId,
      });
    } finally {
      setSavingDefault(false);
    }
  };

  const save = async () => {
    if (!label.trim() || busy) return;
    const ok = await run(
      editing?.id ? 'account.rename' : 'account.create',
      editing?.id ? { accountId: editing.id, label: label.trim() } : { providerId: connection.id, label: label.trim() },
    );
    if (ok) {
      setEditing(null);
      setLabel('');
    }
  };

  return (
    <div className="connection-accounts" aria-busy={Boolean(busy)}>
      <div className="connection-accounts-head">
        <h3>Accounts</h3>
        <div className="settings-inline-controls">
          {providerAccounts.length > 0 && changed ? (
            <button type="button" className="secondary" disabled={Boolean(busy)} onClick={() => void useAccount()}>
              {savingDefault ? 'Saving…' : 'Use for new chats'}
            </button>
          ) : null}
          <button
            type="button"
            className="quiet"
            disabled={Boolean(busy)}
            onClick={() => {
              setEditing({});
              setLabel('');
            }}
          >
            <Plus size={13} aria-hidden="true" />
            Add account
          </button>
        </div>
      </div>

      {providerAccounts.length > 0 ? (
        <fieldset disabled={Boolean(busy)} className="settings-box connection-account-options">
          <legend className="sr-only">{connection.label} account for new chats</legend>
          <div className="settings-row connection-account-row" data-chosen={selectedMethodId === LEGACY_ACCOUNT}>
            <label className="connection-account-choice">
              <input
                type="radio"
                name={`account-${connection.id}`}
                aria-label="Main account"
                checked={selectedMethodId === LEGACY_ACCOUNT}
                onChange={() => select(LEGACY_ACCOUNT)}
              />
              <span>Main account</span>
              {defaultMethodId === LEGACY_ACCOUNT ? (
                <small className="connection-account-badge">
                  <Check size={11} aria-hidden="true" />
                  Default
                </small>
              ) : null}
            </label>
          </div>
          {providerAccounts.map(account => (
            <div
              className={`settings-row connection-account-row${account.enabled ? '' : ' connection-account-inactive'}`}
              key={account.id}
              data-account-id={account.id}
              data-chosen={selectedMethodId === account.id}
            >
              <label className="connection-account-choice">
                <input
                  type="radio"
                  name={`account-${connection.id}`}
                  aria-label={account.label}
                  disabled={!account.enabled}
                  checked={selectedMethodId === account.id}
                  onChange={() => select(account.id)}
                />
                <span>{account.label}</span>
                {account.enabled && defaultMethodId === account.id ? (
                  <small className="connection-account-badge">
                    <Check size={11} aria-hidden="true" />
                    Default
                  </small>
                ) : null}
                {!account.enabled ? <small>Removed</small> : null}
              </label>
              <ActionMenu
                label={`${account.label} options`}
                icon={<MoreHorizontal size={14} aria-hidden="true" />}
                iconOnly
                open={openMenu === account.id}
                onOpenChange={open => setOpenMenu(open ? account.id : null)}
                disabled={Boolean(busy)}
                items={[
                  {
                    id: 'rename',
                    label: 'Rename',
                    onSelect: () => {
                      setEditing({ id: account.id });
                      setLabel(account.label);
                    },
                  },
                  account.enabled
                    ? {
                        id: 'remove',
                        label: 'Remove',
                        title: 'Disable for new chats. Existing chats keep this account.',
                        onSelect: () => void run('account.remove', { accountId: account.id }),
                      }
                    : {
                        id: 'restore',
                        label: 'Restore',
                        onSelect: () => void run('account.restore', { accountId: account.id }),
                      },
                ]}
              />
            </div>
          ))}
        </fieldset>
      ) : (
        <p className="connection-accounts-empty">Add another account to switch between personal and work plans.</p>
      )}

      {providerAccounts.length > 0 ? (
        <p role="status" className="sr-only">
          {savingDefault
            ? `Saving ${choiceLabel} as the default for new chats…`
            : changed
              ? `${choiceLabel} is selected. Use for new chats to make it the default.`
              : `${choiceLabel} is the default for new chats.`}
        </p>
      ) : null}

      {editing ? (
        <form
          className="connection-account-form"
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
          onKeyDown={event => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            setEditing(null);
            setLabel('');
          }}
        >
          <label>
            <span>Account label</span>
            <input
              autoFocus
              aria-label="Account label"
              value={label}
              maxLength={80}
              disabled={Boolean(busy)}
              placeholder="e.g. Personal or Work"
              onChange={event => setLabel(event.target.value)}
            />
          </label>
          <div className="settings-inline-controls">
            <button type="submit" className="primary" disabled={Boolean(busy) || !label.trim()}>
              Save account
            </button>
            <button
              type="button"
              className="quiet"
              disabled={Boolean(busy)}
              onClick={() => {
                setEditing(null);
                setLabel('');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
