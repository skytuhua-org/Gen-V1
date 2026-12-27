/*
 * Split provider layout adapted from T3 Code
 * apps/web/src/components/settings/ProviderSettingsPanel.tsx.
 * Copyright (c) 2026 T3 Tools Inc. MIT License.
 * Source and complete license: third-party/t3code/README.md.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { Snapshot } from '../../../packages/contracts';
import type { AccountAuthStatus, AccountAuthTarget } from '../../../packages/contracts/authentication';
import { isConnectionProviderId } from '../../../packages/contracts/connections';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import type { AccountAuthChanged } from './account-api';
import { accountTargetKey } from './account-login-monitor';
import { AccountPicker, LEGACY_ACCOUNT, type AccountAction } from './AccountPicker';
import { AccountReadiness, AUTH_LABELS, statusTone } from './AccountReadiness';
import { command } from './api';
import { useDesktop } from './desktop-context';
import { ProviderIcon } from './provider-icons';
import { AVAILABLE_CONNECTIONS } from './settings-inventory';
import { settingsOperation } from './settings-operations';
import './connections.css';

export { AccountReadiness };

export function Connections({
  snapshot,
  refresh,
  loadModels,
  onAuthChanged,
  expanded,
  onExpandedChange,
}: {
  snapshot: Pick<Snapshot, 'settings' | 'accounts'>;
  refresh: () => Promise<void>;
  loadModels: (refresh?: boolean, target?: AccountAuthTarget) => Promise<void>;
  onAuthChanged: AccountAuthChanged;
  expanded: string | null;
  onExpandedChange: (id: string | null) => void;
}) {
  const desktop = useDesktop();
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [states, setStates] = useState<Record<string, string>>({});
  const [statuses, setStatuses] = useState<Record<string, AccountAuthStatus | null>>({});

  const updateStatus = useCallback((id: string, state: string, status: AccountAuthStatus | null) => {
    setStates(current => (current[id] === state ? current : { ...current, [id]: state }));
    setStatuses(current => (current[id] === status ? current : { ...current, [id]: status }));
  }, []);

  const ownedFlow = Object.values(desktop?.flows ?? {}).find(flow =>
    ['opening', 'waiting', 'cancelling'].includes(flow.state),
  );
  useEffect(() => {
    if (ownedFlow) {
      setChoices(current => ({ [ownedFlow.providerId]: ownedFlow.accountId ?? LEGACY_ACCOUNT, ...current }));
    }
  }, [ownedFlow?.id]);

  const visibleConnections = AVAILABLE_CONNECTIONS.filter(connection => {
    if (connection.id !== 'openai-codex') return true;
    const state = states[connection.id];
    const hasAccounts = (snapshot.accounts ?? []).some(
      account => account.providerId === 'openai-codex' && account.enabled,
    );
    return (
      state === 'authenticated' ||
      state === 'configured' ||
      ownedFlow?.providerId === 'openai-codex' ||
      hasAccounts ||
      expanded === 'openai-codex'
    );
  });

  const activeId = visibleConnections.some(connection => connection.id === expanded)
    ? expanded!
    : (visibleConnections[0]?.id ?? AVAILABLE_CONNECTIONS[0]!.id);

  const run: AccountAction = async (type, payload) => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(type);
    setError('');
    setNotice('');
    try {
      await settingsOperation(async () => {
        await command(type, payload);
        await refresh();
        if (type === 'account.select') {
          await loadModels(true, {
            providerId: payload.providerId as AccountAuthTarget['providerId'],
            accountId: payload.accountId as string | null,
          });
        }
      });
      return true;
    } catch (cause) {
      setError(errorMessage(cause, 'The account could not be updated. Try again.'));
      return false;
    } finally {
      pending.current = false;
      setBusy('');
    }
  };

  const login = async (id: string, accountId?: string) => {
    if (!desktop || pending.current || !isConnectionProviderId(id)) return;
    pending.current = true;
    setBusy(`login:${accountId ?? id}`);
    setError('');
    setNotice('');
    try {
      const flow = await desktop.signIn(id, accountId);
      setNotice(flow ? '' : 'Sign-in window opened. Finish there, then select Check connection.');
    } catch (cause) {
      setError(errorMessage(cause, 'The sign-in window could not open.'));
    } finally {
      pending.current = false;
      setBusy('');
    }
  };

  const statusSubtitle = (id: string) => {
    const state = states[id] ?? 'checking';
    const status = statuses[id];
    if ((state === 'authenticated' || state === 'configured') && status?.identity.subscription?.trim()) {
      return status.identity.subscription.trim();
    }
    return AUTH_LABELS[state] ?? 'Status unknown';
  };

  const selectProvider = (id: string) => {
    onExpandedChange(id);
    setError('');
    setNotice('');
  };

  return (
    <div className="providers-split" aria-label="Providers">
      <nav className="providers-list" aria-label="Provider list">
        {visibleConnections.map(connection => {
          const state = states[connection.id] ?? 'checking';
          const selected = activeId === connection.id;
          return (
            <button
              key={connection.id}
              type="button"
              className={`providers-list-item${selected ? ' selected' : ''}`}
              aria-current={selected ? 'true' : undefined}
              data-provider-nav={connection.id}
              onClick={() => selectProvider(connection.id)}
            >
              <span className="providers-list-icon">
                <ProviderIcon provider={connection.id} size={16} />
              </span>
              <span className="providers-list-text">
                <span className="providers-list-name">{connection.label}</span>
                <span className="providers-list-status" data-state={state}>
                  <span className="providers-dot" data-tone={statusTone(state)} aria-hidden="true" />
                  <span>{statusSubtitle(connection.id)}</span>
                </span>
              </span>
            </button>
          );
        })}
      </nav>

      <div className="providers-detail-pane">
        {notice ? <p role="status" className="providers-banner">{notice}</p> : null}
        {error ? <p role="status" className="error-text providers-banner">{error}</p> : null}
        {AVAILABLE_CONNECTIONS.map(connection => {
          const providerId = connection.id as AccountAuthTarget['providerId'];
          const isVisible = visibleConnections.some(item => item.id === connection.id);
          const isOpen = isVisible && activeId === connection.id;
          const state = states[connection.id] ?? 'checking';
          const preferred = choices[connection.id] ?? snapshot.settings.selectedAccounts?.[providerId] ?? LEGACY_ACCOUNT;
          const selectedAccount = snapshot.accounts?.find(
            account =>
              account.providerId === connection.id &&
              account.id === preferred &&
              (account.enabled || ownedFlow?.accountId === account.id),
          );
          const accountId = selectedAccount?.id ?? null;
          const key = accountTargetKey(connection.id, accountId);
          const otherFlow = Boolean(ownedFlow && accountTargetKey(ownedFlow.providerId, ownedFlow.accountId) !== key);
          const sourceFile = connection.sources[0]?.split('/').pop() ?? 'details';

          return (
            <article
              key={connection.id}
              className="providers-detail"
              data-provider={connection.id}
              data-setting-id={`provider-${connection.id}`}
              hidden={!isOpen}
            >
              <header className="providers-detail-header">
                <span className="providers-detail-icon">
                  <ProviderIcon provider={connection.id} size={20} />
                </span>
                <div className="providers-detail-titles">
                  <h2>{connection.label}{selectedAccount ? ` · ${selectedAccount.label}` : ''}</h2>
                  <p className="providers-detail-status" role="status" data-state={state}>
                    <span className="providers-dot" data-tone={statusTone(state)} aria-hidden="true" />
                    <span>{statusSubtitle(connection.id)}</span>
                  </p>
                </div>
              </header>

              <div className="settings-box">
                <AccountReadiness
                  key={key}
                  target={{ providerId, accountId }}
                  label={selectedAccount?.label ?? connection.label}
                  busy={Boolean(busy) || otherFlow}
                  flow={desktop?.flows[key]}
                  desktop={desktop}
                  login={() => void login(connection.id, accountId ?? undefined)}
                  onAuthChanged={onAuthChanged}
                  onStatusChange={updateStatus}
                />
              </div>

              <AccountPicker
                connection={connection}
                accounts={snapshot.accounts ?? []}
                selectedAccountId={snapshot.settings.selectedAccounts?.[providerId]}
                selectedMethodId={accountId ?? LEGACY_ACCOUNT}
                select={id => {
                  setChoices(current => ({ ...current, [connection.id]: id }));
                  setNotice('');
                  setError('');
                }}
                busy={busy}
                run={run}
              />

              <p className="providers-footnote">
                {connection.description}{' '}
                <a
                  href={connection.sources[0]}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`View source: ${sourceFile}`}
                >
                  Details
                  <ExternalLink size={11} aria-hidden="true" />
                </a>
              </p>
            </article>
          );
        })}
      </div>
    </div>
  );
}
