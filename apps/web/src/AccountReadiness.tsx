/*
 * Account readiness and sign-in flow row adapted from T3 Code.
 * Copyright (c) 2026 T3 Tools Inc. MIT License.
 * Source and complete license: third-party/t3code/README.md.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccountAuthStatus, AccountAuthTarget, AccountLoginFlow } from '../../../packages/contracts/authentication';
import { toast } from '../../../packages/ui-shell/Toast';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import { getAccountAuth, signOutAccount, type AccountAuthChanged } from './account-api';
import type { useDesktop } from './desktop-context';

export const AUTH_LABELS: Record<string, string> = {
  authenticated: 'Signed in',
  configured: 'Signed in',
  'signed-out': 'Not signed in',
  rejected: 'Needs attention',
  blocked: 'Needs attention',
  unavailable: 'Needs attention',
  'not-running': 'Not running',
  checking: 'Checking…',
  'signing-in': 'Signing in…',
  cancelling: 'Stopping sign-in…',
  error: 'Status unknown',
  unknown: 'Status unknown',
};

export const statusTone = (state: string) =>
  state === 'authenticated' || state === 'configured'
    ? 'success'
    : state === 'rejected' || state === 'blocked' || state === 'unavailable'
      ? 'warning'
      : 'muted';

export function AccountReadiness({
  target,
  flow,
  desktop,
  login,
  label,
  busy,
  onAuthChanged,
  onStateChange,
  onStatusChange,
}: {
  target: AccountAuthTarget;
  flow?: AccountLoginFlow;
  desktop: ReturnType<typeof useDesktop>;
  login: () => void;
  label: string;
  busy: boolean;
  onAuthChanged: AccountAuthChanged;
  onStateChange?: (id: string, state: string) => void;
  onStatusChange?: (id: string, state: string, status: AccountAuthStatus | null) => void;
}) {
  const [auth, setAuth] = useState<AccountAuthStatus | null>(null);
  const [checking, setChecking] = useState(() => !flow || !['opening', 'waiting', 'cancelling'].includes(flow.state));
  const [error, setError] = useState('');
  const generation = useRef(0);
  const pending = useRef(false);
  const read = useRef<AbortController | null>(null);

  const check = useCallback(async () => {
    const version = ++generation.current;
    setChecking(true);
    setError('');
    setSignoutError('');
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

  const active = Boolean(flow && ['opening', 'waiting', 'cancelling'].includes(flow.state));
  useEffect(() => {
    if (active) {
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

  // A sign-out that failed says nothing about whether the account still works.
  const [signoutError, setSignoutError] = useState('');
  const signout = async () => {
    if (pending.current) return;
    pending.current = true;
    const version = ++generation.current;
    read.current?.abort();
    setChecking(true);
    setError('');
    setSignoutError('');
    try {
      const next = await signOutAccount(target);
      if (version === generation.current) setAuth(next);
      await onAuthChanged(target, 'signed-out');
      toast('Signed out', { tone: 'success' });
    } catch (cause) {
      if (version === generation.current) {
        setSignoutError(errorMessage(cause, 'Sign-out failed. Stop any running tasks, then try again.'));
      }
    } finally {
      pending.current = false;
      if (version === generation.current) setChecking(false);
    }
  };

  const blocked = auth?.state === 'blocked' || auth?.state === 'signing-in';
  const signedIn = auth?.state === 'authenticated' || auth?.state === 'configured';
  // Nobody signs in to a server on this computer; it is on or it is off.
  const notRunning = target.providerId === 'local-openai' && auth?.state === 'unavailable';
  const failedFlow = Boolean(flow && ['failed', 'cancelled'].includes(flow.state));
  const connectionState = error
    ? 'error'
    : checking
      ? 'checking'
      : auth?.state === 'blocked'
        ? 'blocked'
        : flow?.state === 'cancelling'
          ? 'cancelling'
          : active || auth?.state === 'signing-in'
            ? 'signing-in'
            : notRunning ? 'not-running' : auth?.state ?? 'unknown';

  useEffect(() => {
    onStateChange?.(target.providerId, connectionState);
    onStatusChange?.(target.providerId, connectionState, auth);
  }, [onStateChange, onStatusChange, target.providerId, connectionState, auth]);

  const identity =
    auth?.identity.availability === 'unavailable'
      ? ''
      : [auth?.identity.email ?? auth?.identity.subject, auth?.identity.organization, auth?.identity.subscription]
          .filter(Boolean)
          .join(' · ');

  const statusLine = error || flow
    ? null
    : auth && ['blocked', 'rejected', 'unavailable', 'signing-in'].includes(auth.state)
      ? auth.message || 'Signing in…'
      : identity ? signedIn && !auth?.localSignout ? `${identity}. Sign out in its own app or CLI.` : identity : (!checking && auth?.state === 'configured'
          ? 'Saved on this computer. The provider has not confirmed it.'
          : !checking && auth?.state === 'authenticated'
            ? auth.localSignout
              ? `Signed in to ${label}.`
              : `Signed in to ${label}. Sign out in its own app or CLI.`
            : !checking && auth?.state === 'signed-out'
              ? 'Not signed in.'
              : !checking && auth?.state === 'unknown'
                ? 'This provider does not report whether you are signed in.'
                : checking
                  ? 'Checking status…'
                  : null);

  const cancelSignIn = () => {
    if (!flow || !desktop?.bridge.cancelSignIn) return;
    const version = generation.current;
    void desktop.cancelSignIn(flow.id).catch(() => {
      if (version === generation.current) setError('Could not confirm that sign-in stopped. Check the status.');
    });
  };

  return (
    <div className="connection-account-auth" aria-busy={checking || active} data-state={connectionState}>
      <div className="settings-row">
        <div className="settings-row-copy">
          <h3>Account</h3>
          {statusLine ? <p>{statusLine}</p> : null}
          {flow ? (
            <p className="connection-flow-message" data-flow-state={flow.state} aria-live="polite">
              {flow.message}
            </p>
          ) : null}
          {error || signoutError ? <p className="error-text" role="status">{error || signoutError}</p> : null}
        </div>
        <div className="settings-row-control connection-account-actions">
          {active && flow ? (
            desktop?.bridge.cancelSignIn ? (
              <button type="button" className="secondary" disabled={flow.state === 'cancelling'} onClick={cancelSignIn}>
                Cancel sign-in
              </button>
            ) : null
          ) : signedIn && auth?.localSignout ? (
            <button type="button" className="secondary" disabled={checking || blocked} onClick={() => void signout()}>
              Sign out
            </button>
          ) : desktop ? (
            <>
              {!notRunning && <button
                type="button"
                className="secondary connection-account-primary"
                disabled={busy || checking || blocked}
                onClick={login}
              >
                {failedFlow ? 'Retry sign-in' : 'Sign in'}
              </button>}
              {(failedFlow || error || auth?.state === 'unknown' || auth?.state === 'blocked' || auth?.state === 'rejected' || auth?.state === 'unavailable' || (signedIn && !auth?.localSignout)) ? (
                <button type="button" className="quiet" disabled={checking} onClick={() => void check()}>
                  Check connection
                </button>
              ) : null}
            </>
          ) : (
            <button type="button" className="secondary" disabled={checking} onClick={() => void check()}>
              Check connection
            </button>
          )}
        </div>
      </div>
      {!desktop ? (
        <details className="connection-terminal" data-setting-id="connect-from-terminal">
          <summary>Sign in from a terminal</summary>
          <p>Run this on the computer running Gen V1, then select Check connection.</p>
          <code>
            pnpm agent:login --provider {target.providerId}
            {target.accountId ? ` --account-id ${target.accountId}` : ''}
          </code>
        </details>
      ) : null}
    </div>
  );
}
