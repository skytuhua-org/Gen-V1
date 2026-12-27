import { useEffect, useState, type ReactNode } from 'react';
import { errorMessage } from '../../../packages/ui-shell/format-utils';

const STATUS_WORDS: Readonly<Record<number, string>> = {
  400: 'The request could not be completed. Check your input and try again.',
  401: 'Sign in again to continue.',
  403: "You don't have permission to access this.",
  404: 'This item could not be found.',
  408: 'The request timed out. Try again.',
  409: 'This item changed since you opened it. Refresh and try again.',
  413: 'This file is too large to open here.',
  422: 'The request could not be completed. Check your input and try again.',
  429: 'Too many requests right now. Wait a moment and try again.',
  500: 'The host ran into a problem. Try again.',
  502: 'The host could not be reached. Try again.',
  503: 'This service is unavailable right now. Try again.',
  504: 'The request timed out. Try again.',
};

/** Converts errors (including raw HTTP status strings) into plain words. */
export function plainErrorText(cause: unknown, fallback: string): string {
  const raw = (typeof cause === 'string' ? cause : errorMessage(cause, fallback)).trim();
  if (!raw) return fallback;
  const statusMatch =
    /^Request failed\s*\((\d{3})\)\.?$/i.exec(raw) ??
    /^HTTP\s+(\d{3})\b.*$/i.exec(raw) ??
    /^File preview could not be read\s*\((\d{3})\)\.?$/i.exec(raw);
  if (statusMatch) {
    const code = Number(statusMatch[1]);
    return STATUS_WORDS[code] ?? (code >= 500 ? STATUS_WORDS[500]! : fallback);
  }
  const cleaned = raw
    .replace(/\s*\((?:HTTP\s*)?[45]\d{2}\)\.?$/i, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || fallback;
}

/** Delays loading indicators by 150ms so fast responses never flicker. */
export function useDelayedLoading(pending: boolean): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!pending) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), 150);
    return () => clearTimeout(timer);
  }, [pending]);
  return pending && shown;
}

/** Shared centered empty, loading, and error state for every right-panel surface. */
export function PanelEmptyState({
  icon,
  message,
  action,
  children,
  role,
  className = '',
  id,
}: {
  icon?: ReactNode;
  message: string;
  action?: ReactNode;
  children?: ReactNode;
  role?: 'status' | 'alert';
  className?: string;
  id?: string;
}) {
  return (
    <div
      id={id}
      className={`panel-empty ${className}`.trim()}
      role={role}
    >
      {icon ? <span className="panel-empty-icon" aria-hidden="true">{icon}</span> : null}
      <p>{message}</p>
      {action}
      {children}
    </div>
  );
}
