import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, ExternalLink, LogIn } from 'lucide-react';
import { SUBSCRIPTION_CONNECTIONS, isConnectionProviderId, type SubscriptionConnection } from '../../../packages/contracts/connections';
import type { Snapshot } from '../../../packages/contracts';
import type { AccountAuthStatus, AccountAuthTarget, AccountLoginFlow } from '../../../packages/contracts/authentication';
import type { ConnectionAccount } from '../../../packages/contracts/accounts';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import { getAccountAuth, signOutAccount, cancelAccountPredictions, type AccountAuthChanged } from './account-api';
import { accountTargetKey } from './account-login-monitor';
import { command } from './api';
import { useDesktop } from './desktop-context';
import { settingsOperation } from './settings-operations';
import './connections.css';

type SimpleAccountState = 'signed-in' | 'not-signed-in' | 'needs-attention' | 'checking' | 'signing-in';

const STATE_LABELS: Record<SimpleAccountState, string> = {
  'signed-in': 'Signed in',
  'not-signed-in': 'Not signed in',
  'needs-attention': 'Needs attention',
  checking: 'Checking…',
  'signing-in': 'Signing in…',
};

function toSimpleState(raw: string): SimpleAccountState {
  if (raw === 'authenticated') return 'signed-in';
  if (raw === 'checking') return 'checking';
  if (raw === 'signing-in' || raw === 'cancelling') return 'signing-in';
  if (raw === 'signed-out' || raw === 'unknown') return 'not-signed-in';
  return 'needs-attention';
}

export function AccountReadiness({
  target,
  flow,
  desktop,
  login,
  label,
  busy,
  onAuthChanged,
  onStateChange,
}: {
  target: AccountAuthTarget;
  flow?: AccountLoginFlow;
  desktop: ReturnType<typeof useDesktop>;
  login: () => void;
  label: string;
  busy: boolean;
  onAuthChanged: AccountAuthChanged;
  onStateChange?: (state: SimpleAccountState) => void;
}) {
  const [auth, setAuth] = useState<AccountAuthStatus | null>(null);
  const [checking, setChecking] = useState(() => !flow || !['opening', 'waiting', 'cancelling', 'blocked'].includes(flow.state));
  const [error, setError] = useState('');
  const generation = useRef(0);
  const pending = useRef(false);
  const read = useRef<AbortController | null>(null);

  const check = useCallback(async () => {
    const version = ++generation.current;
    setChecking(true);
    setError('');
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    try {
      const next = await getAccountAuth(target, controller.signal);
      if (!controller.signal.aborted && version === generation.current) setAuth(next);
    } catch {
      if (!controller.signal.aborted && version === generation.current) setError('Could not check status. Try again.');
    } finally {
      if (!controller.signal.aborted && version === generation.current) setChecking(false);
    }
  }, [target.providerId, target.accountId]);

  const active = flow && ['opening', 'waiting', 'cancelling'].includes(flow.state);
  useEffect(() => {
    if (active || flow?.state === 'blocked') {
      setChecking(false);
      setError('');
    } else {
      void check();
    }
    return () => {
      generation.current++;
      read.current?.abort();
    };
  }, [check, flow?.state, flow?.id]);

  const signout = async () => {
    if (pending.current) return;
    pending.current = true;
    const version = ++generation.current;
    read.current?.abort();
    setChecking(true);
    setError('');
    try {
      const next = await signOutAccount(target);
      if (version === generation.current) setAuth(next);
      await onAuthChanged(target, 'signed-out');
    } catch (cause) {
      if (version === generation.current) setError(errorMessage(cause, 'Sign-out failed. Try again.'));
    } finally {
      pending.current = false;
      if (version === generation.current) setChecking(false);
    }
  };

  const identityBound = target.providerId === 'claude-code' && (auth?.state === 'authenticated' || auth?.state === 'blocked');
  const blocked = auth?.state === 'blocked' || flow?.state === 'blocked' || auth?.state === 'signing-in';
  const rawState = error
    ? 'error'
    : checking
      ? 'checking'
      : auth?.state === 'blocked' || flow?.state === 'blocked'
        ? 'blocked'
        : flow?.state === 'cancelling'
          ? 'cancelling'
          : active || auth?.state === 'signing-in'
            ? 'signing-in'
            : auth?.state ?? 'unknown';
  const simpleState = toSimpleState(rawState);

  useEffect(() => { onStateChange?.(simpleState); }, [simpleState, onStateChange]);

  const identity = auth?.identity.availability === 'unavailable'
    ? ''
    : [auth?.identity.email ?? auth?.identity.subject, auth?.identity.organization, auth?.identity.subscription].filter(Boolean).join(' · ');

  return (
    <div className="connection-account-auth" aria-busy={checking || Boolean(active)} data-state={rawState}>
      <p className="connection-auth-summary" role="status">
        <strong>{STATE_LABELS[simpleState]}</strong>
      </p>
      {auth && ['blocked', 'rejected', 'unavailable'].includes(auth.state) && <p role="status">{auth.message}</p>}
      {identity && <p>{identity}</p>}
      {flow && <p className="connection-flow-message" data-flow-state={flow.state} aria-live="polite">{flow.message}</p>}
      {error && <p className="error-text" role="status">{error}</p>}
      <div className="connection-account-actions">
        {desktop && (
          <button
            type="button"
            className="secondary connection-account-primary"
            disabled={busy || checking || Boolean(active) || blocked || identityBound}
            onClick={login}
          >
            <LogIn size={14}/>{flow && ['failed', 'cancelled'].includes(flow.state) ? 'Retry sign-in' : `Sign in to ${label}`}
          </button>
        )}
        <button type="button" className={desktop ? 'quiet' : 'secondary connection-account-primary'} disabled={checking || Boolean(active)} onClick={() => void check()}>
          Check
        </button>
        {(active || (flow?.state === 'blocked' && flow.recovered)) && desktop?.bridge.cancelSignIn && (
          <button
            type="button"
            className="quiet"
            disabled={flow.state === 'cancelling'}
            onClick={() => {
              const version = generation.current;
              void desktop.cancelSignIn(flow.id).catch(() => {
                if (version === generation.current) setError('Could not confirm sign-in stopped.');
              });
            }}
          >
            Cancel
          </button>
        )}
        {auth?.localSignout && (
          <button type="button" className="quiet" disabled={checking || Boolean(active) || blocked || auth.state === 'signed-out'} onClick={() => void signout()}>
            Sign out
          </button>
        )}
      </div>
      {!desktop && (
        <details className="connection-terminal" data-setting-id="connect-from-terminal">
          <summary>Sign in from a terminal</summary>
          <p>Run this on the computer running Gen V1, then select Check.</p>
          <code>pnpm agent:login --provider {target.providerId}{target.accountId ? ` --account-id ${target.accountId}` : ''}</code>
        </details>
      )}
    </div>
  );
}

const LEGACY = 'legacy-connection';
type AccountAction = (type: string, payload: Record<string, unknown>) => Promise<boolean>;

function AccountPicker({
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
  const selected = providerAccounts.find(account => account.id === selectedAccountId);
  const defaultMethodId = selected?.enabled ? selected.id : LEGACY;
  const choiceLabel = providerAccounts.find(account => account.id === selectedMethodId)?.label ?? 'Default connection';
  const changed = selectedMethodId !== defaultMethodId;

  const useAccount = async () => {
    if (busy || !changed) return;
    setSavingDefault(true);
    try {
      await run('account.select', { providerId: connection.id, accountId: selectedMethodId === LEGACY ? null : selectedMethodId });
    } finally {
      setSavingDefault(false);
    }
  };

  const save = async () => {
    if (!label.trim() || busy) return;
    if (await run(editing?.id ? 'account.rename' : 'account.create', editing?.id ? { accountId: editing.id, label: label.trim() } : { providerId: connection.id, label: label.trim() })) {
      setEditing(null);
      setLabel('');
    }
  };

  return (
    <div className="connection-accounts" aria-busy={Boolean(busy)}>
      {providerAccounts.length > 0 && (
        <>
          <p className="connection-account-default">
            <span>Default:</span> <strong>{selected?.enabled ? selected.label : 'Default connection'}</strong>
          </p>
          <fieldset disabled={Boolean(busy)} className="connection-account-options">
            <legend className="sr-only">{connection.label} account</legend>
            <div className="connection-account-row" data-chosen={selectedMethodId === LEGACY}>
              <label className="connection-account-choice">
                <input type="radio" name={`account-${connection.id}`} aria-label="Default connection" checked={selectedMethodId === LEGACY} onChange={() => select(LEGACY)}/>
                <span>Default connection</span>
                {defaultMethodId === LEGACY && <small className="connection-account-badge"><Check size={11} aria-hidden="true"/>Active</small>}
              </label>
            </div>
            {providerAccounts.map(account => (
              <div
                className={`connection-account-row${account.enabled ? '' : ' connection-account-inactive'}`}
                key={account.id}
                data-account-id={account.id}
                data-chosen={selectedMethodId === account.id}
              >
                <div className="connection-account-line">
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
                    {account.enabled && defaultMethodId === account.id && <small className="connection-account-badge"><Check size={11} aria-hidden="true"/>Active</small>}
                    {!account.enabled && <small>Removed</small>}
                  </label>
                  <div className="connection-account-actions">
                    <button type="button" className="quiet" aria-label={`Rename ${account.label}`} onClick={() => { setEditing({ id: account.id }); setLabel(account.label); }}>
                      Rename
                    </button>
                    {account.enabled ? (
                      <button type="button" className="quiet" aria-label={`Remove ${account.label}`} onClick={() => void run('account.remove', { accountId: account.id })}>
                        Remove
                      </button>
                    ) : (
                      <button type="button" className="quiet" aria-label={`Restore ${account.label}`} onClick={() => void run('account.restore', { accountId: account.id })}>
                        Restore
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </fieldset>
        </>
      )}
      <div className="connection-account-toolbar">
        {providerAccounts.length > 0 && (
          <button type="button" className="secondary" disabled={Boolean(busy) || !changed} onClick={() => void useAccount()}>
            {savingDefault ? 'Saving…' : 'Use account'}
          </button>
        )}
        <button type="button" className="quiet" disabled={Boolean(busy)} onClick={() => { setEditing({}); setLabel(''); }}>
          Add account
        </button>
      </div>
      {providerAccounts.length > 0 && (
        <p role="status" className="sr-only">
          {savingDefault ? `Saving ${choiceLabel}…` : changed ? `Select Use account to switch to ${choiceLabel}.` : `${choiceLabel} is active.`}
        </p>
      )}
      {editing && (
        <form className="connection-account-form" onSubmit={event => { event.preventDefault(); void save(); }}>
          <label>
            Account label
            <input autoFocus aria-label="Account label" value={label} maxLength={80} disabled={Boolean(busy)} placeholder="Personal or Work" onChange={event => setLabel(event.target.value)}/>
          </label>
          <button className="secondary" disabled={Boolean(busy) || !label.trim()}>Save</button>
          <button type="button" className="quiet" disabled={Boolean(busy)} onClick={() => { setEditing(null); setLabel(''); }}>Cancel</button>
        </form>
      )}
    </div>
  );
}

export function Connections({
  snapshot,
  refresh,
  loadModels,
  onAuthChanged,
  providerId,
  onProviderChange,
  initialExpanded,
}: {
  snapshot: Pick<Snapshot, 'settings' | 'accounts'>;
  refresh: () => Promise<void>;
  loadModels: (refresh?: boolean, target?: AccountAuthTarget) => Promise<void>;
  onAuthChanged: AccountAuthChanged;
  providerId: string;
  onProviderChange: (id: string) => void;
  initialExpanded?: string | null;
}) {
  const desktop = useDesktop();
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string | null>(initialExpanded ?? null);
  const [states, setStates] = useState<Record<string, SimpleAccountState>>({});
  const pending = useRef(false);
  const [choices, setChoices] = useState<Record<string, string>>({});

  useEffect(() => {
    if (initialExpanded) setExpanded(initialExpanded);
  }, [initialExpanded]);

  const rows = SUBSCRIPTION_CONNECTIONS;
  const ownedFlow = Object.values(desktop?.flows ?? {}).find(flow => ['opening', 'waiting', 'cancelling', 'blocked'].includes(flow.state));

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
      setError(errorMessage(cause, 'Could not update account. Try again.'));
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
      await cancelAccountPredictions();
      const flow = await desktop.signIn(id, accountId);
      setNotice(flow ? '' : 'Sign-in window opened. Finish there, then select Check.');
    } catch (cause) {
      setError(errorMessage(cause, 'Could not open sign-in.'));
    } finally {
      pending.current = false;
      setBusy('');
    }
  };

  const updateState = useCallback((id: string, next: SimpleAccountState) => {
    setStates(current => (current[id] === next ? current : { ...current, [id]: next }));
  }, []);

  const openProvider = (id: string) => {
    onProviderChange(id);
    setError('');
    setNotice('');
    setExpanded(current => (current === id ? null : id));
  };

  const rowSummaryState = (connection: SubscriptionConnection, flow?: AccountLoginFlow): SimpleAccountState => {
    if (flow) {
      if (['opening', 'waiting', 'cancelling'].includes(flow.state)) return 'signing-in';
      if (flow.state === 'blocked' || flow.state === 'failed') return 'needs-attention';
    }
    if (!isConnectionProviderId(connection.id)) return 'needs-attention';
    return states[connection.id] ?? 'not-signed-in';
  };

  return (
    <section className="connection-list" aria-label="Accounts">
      {notice && <p role="status">{notice}</p>}
      {error && <p role="status" className="error-text">{error}</p>}
      <div className="connection-items" role="list">
        {rows.map(connection => {
          const isOpen = expanded === connection.id || (expanded === null && providerId === connection.id && initialExpanded === connection.id);
          const preferred = choices[connection.id] ?? snapshot.settings.selectedAccounts?.[connection.id as AccountAuthTarget['providerId']] ?? LEGACY;
          const selectedAccount = preferred === LEGACY
            ? undefined
            : snapshot.accounts?.find(account =>
              account.providerId === connection.id
              && account.id === preferred
              && (account.enabled || Object.values(desktop?.flows ?? {}).some(flow => flow.accountId === account.id && ['opening', 'waiting', 'cancelling', 'blocked'].includes(flow.state))),
            );
          const selectedMethodId = selectedAccount?.id ?? LEGACY;
          const accountId = selectedAccount?.id ?? null;
          const targetKey = accountTargetKey(connection.id, accountId);
          const flow = desktop?.flows[targetKey];
          const activeFlow = flow && ['opening', 'waiting', 'cancelling'].includes(flow.state);
          const otherFlow = Boolean(ownedFlow && accountTargetKey(ownedFlow.providerId, ownedFlow.accountId) !== targetKey);
          const state = rowSummaryState(connection, flow);
          const available = isConnectionProviderId(connection.id);
          const mainAction = () => {
            if (activeFlow && desktop?.bridge.cancelSignIn && flow) {
              void desktop.cancelSignIn(flow.id).catch(() => setError('Could not confirm sign-in stopped.'));
              return;
            }
            if (desktop && available && state === 'not-signed-in' && !otherFlow && !busy) {
              onProviderChange(connection.id);
              setExpanded(connection.id);
              void login(connection.id, accountId ?? undefined);
              return;
            }
            openProvider(connection.id);
          };
          const mainLabel = activeFlow
            ? 'Cancel'
            : desktop && available && state === 'not-signed-in'
              ? 'Sign in'
              : isOpen
                ? 'Hide'
                : 'Manage';

          return (
            <article
              key={connection.id}
              role="listitem"
              className={`connection-item${isOpen ? ' is-open' : ''}`}
              data-provider={connection.id}
              data-setting-id={`provider-${connection.id}`}
            >
              <div className="connection-item-head">
                <button
                  type="button"
                  className="connection-item-toggle"
                  aria-expanded={isOpen}
                  onClick={() => openProvider(connection.id)}
                >
                  <ChevronRight size={14} className="connection-item-chevron" aria-hidden="true"/>
                  <span className="connection-item-title">
                    <strong>{connection.label}</strong>
                    {selectedAccount && <small>{selectedAccount.label}</small>}
                  </span>
                </button>
                <span className="connection-state" data-state={state}>{STATE_LABELS[state]}</span>
                <button
                  type="button"
                  className={desktop && available && state === 'not-signed-in' && !activeFlow ? 'secondary connection-main-action' : 'quiet connection-main-action'}
                  disabled={Boolean(busy) || (otherFlow && !activeFlow && Boolean(desktop) && state === 'not-signed-in')}
                  onClick={mainAction}
                >
                  {mainLabel}
                </button>
              </div>
              {isOpen && (
                <div className="connection-row">
                  {available ? (
                    <>
                      <AccountReadiness
                        key={targetKey}
                        target={{ providerId: connection.id, accountId }}
                        label={selectedAccount?.label ?? connection.label}
                        busy={Boolean(busy) || otherFlow}
                        flow={flow}
                        desktop={desktop}
                        login={() => void login(connection.id, accountId ?? undefined)}
                        onAuthChanged={onAuthChanged}
                        onStateChange={next => updateState(connection.id, next)}
                      />
                      <AccountPicker
                        key={connection.id}
                        connection={connection}
                        accounts={snapshot.accounts ?? []}
                        selectedAccountId={snapshot.settings.selectedAccounts?.[connection.id]}
                        selectedMethodId={selectedMethodId}
                        select={id => {
                          setChoices(current => ({ ...current, [connection.id]: id }));
                          setNotice('');
                          setError('');
                        }}
                        busy={busy}
                        run={run}
                      />
                    </>
                  ) : (
                    <p className="connection-unavailable">
                      {connection.status === 'runtime-pending' ? 'Not available yet.' : 'Not available.'}
                    </p>
                  )}
                  <details data-setting-id="runtime-setup-details">
                    <summary>Setup details</summary>
                    <p>{connection.description}</p>
                    <p className="connection-policy">No automatic account switching or API billing fallback.</p>
                    <a href={connection.sources[0]} target="_blank" rel="noreferrer" aria-label={`View source: ${connection.sources[0].split('/').pop()}`}>
                      Source<ExternalLink size={12}/>
                    </a>
                  </details>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
