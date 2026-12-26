import { createContext, type ReactNode } from 'react';
import './chat-view.css';

export const ChatHeaderTargetContext = createContext<HTMLElement | null>(null);

/** Single-conversation container with one-row sticky header slot. */
export function ChatView({
  header,
  headerLabel,
  actions,
  children,
  active = true,
}: {
  header: ReactNode;
  headerLabel?: string;
  actions?: ReactNode;
  children: ReactNode;
  active?: boolean;
}) {
  return (
    <div className="workspace chat-view-slot">
      <main className="workspace chat-view-surface" aria-label={active ? 'Chat' : undefined}>
        <header className="workspace-header chat-view-header" role={headerLabel ? 'region' : undefined} aria-label={headerLabel}>
          {header}
          <div className="header-actions">{actions}</div>
        </header>
        {children}
      </main>
    </div>
  );
}
