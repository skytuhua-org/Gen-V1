import { useEffect, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react';
import type { Snapshot, Thread } from '../../../packages/contracts';
import type { SharedAgentComposers } from './agents-workspace/composer';
import { delegatedThread } from './thread-helpers';
import { messageOf } from './app-panels';
import { stopConversation } from './ConversationPanels';
import { chordFor, resolveKeybindingsForPlatform } from './keyboard-bindings';
import { editableShortcutTarget, matchesShortcut, type ShellLayout } from './shell-layout';
import { toast } from '../../../packages/ui-shell/Toast';

function nextUnreadInOrder(order: readonly string[], threads: readonly Thread[], currentId: string | null): string | null {
  if (!order.length) return null;
  const byId = new Map(threads.map(item => [item.id, item]));
  const start = currentId ? order.indexOf(currentId) : -1;
  for (let offset = 1; offset <= order.length; offset++) {
    const id = order[(start + offset + order.length) % order.length]!;
    if (id !== currentId && byId.get(id)?.presentation?.unread) return id;
  }
  return null;
}

export interface ConversationKeyboardShortcutsInput {
  settingsOpen: boolean;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  snapshotRef: MutableRefObject<Snapshot>;
  threadRef: MutableRefObject<Thread | undefined>;
  composers?: SharedAgentComposers;
  refresh: () => Promise<unknown>;
  reportError: (message: string) => void;
  keybindingsForPlatform: ReturnType<typeof resolveKeybindingsForPlatform>;
  selectRef: MutableRefObject<(id: string | null) => void>;
  thread?: Thread;
  setSidebarOpen: Dispatch<SetStateAction<boolean>>;
  setLayout: Dispatch<SetStateAction<ShellLayout>>;
  setSearchFocusRequest: Dispatch<SetStateAction<number>>;
  composerPending: MutableRefObject<boolean>;
  newThreadRef: MutableRefObject<(projectId?: string | null, model?: string) => Promise<void>>;
  mobile: boolean;
  panelOpenRef: MutableRefObject<boolean>;
  rescuePanelFocus: () => void;
  panelFocusOnOpen: MutableRefObject<boolean>;
  setSettingsSection: Dispatch<SetStateAction<string>>;
  /** Set for a chat beside the main one. */
  chatRoot?: RefObject<HTMLElement | null>;
  /** A chat without the thread list handles only Stop. */
  chatOnly?: boolean;
}

export function useConversationKeyboardShortcuts(input: ConversationKeyboardShortcutsInput) {
  const {
    settingsOpen,
    setSettingsOpen,
    snapshotRef,
    threadRef,
    composers,
    refresh,
    reportError,
    keybindingsForPlatform,
    selectRef,
    thread,
    setSidebarOpen,
    setLayout,
    setSearchFocusRequest,
    composerPending,
    newThreadRef,
    mobile,
    panelOpenRef,
    rescuePanelFocus,
    panelFocusOnOpen,
    setSettingsSection,
    chatRoot,
    chatOnly,
  } = input;
  const sidebarRows = useRef<string[]>([]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const editableTarget = editableShortcutTarget(event.target);
      if (!editableTarget && settingsOpen && matchesShortcut(event, chordFor('show-shortcuts'))) {
        event.preventDefault();
        setSettingsOpen(false);
        return;
      }
      if (document.querySelector('dialog[open]')) return;

      const stopOwner = () => {
        // Each chat beside the main one stops only itself.
        const focused = event.target instanceof Element ? event.target.closest('.chat-beside') : null;
        if (focused !== (chatRoot?.current ?? null)) return false;
        const owner = threadRef.current;
        if (!owner || (!owner.runId && owner.status !== 'working')) return false;
        if (delegatedThread(owner)) { toast('Stop the parent conversation to stop this agent.'); return true; }
        void stopConversation(owner, composers).then(() => refresh()).catch(error => reportError(messageOf(error)));
        return true;
      };

      // Editable targets own every key: only the stop chord is evaluated, and it
      // consumes the event only when a working thread was actually stopped.
      if (editableTarget) {
        if (matchesShortcut(event, keybindingsForPlatform.stop) && stopOwner()) event.preventDefault();
        return;
      }

      if (chatOnly) {
        if (matchesShortcut(event, keybindingsForPlatform.stop) && stopOwner()) event.preventDefault();
        return;
      }

      const sidebarDigit =
        matchesShortcut(event, keybindingsForPlatform.threadSidebar1) ? 1 :
        matchesShortcut(event, keybindingsForPlatform.threadSidebar2) ? 2 :
        matchesShortcut(event, keybindingsForPlatform.threadSidebar3) ? 3 :
        matchesShortcut(event, keybindingsForPlatform.threadSidebar4) ? 4 :
        matchesShortcut(event, keybindingsForPlatform.threadSidebar5) ? 5 :
        matchesShortcut(event, keybindingsForPlatform.threadSidebar6) ? 6 :
        matchesShortcut(event, keybindingsForPlatform.threadSidebar7) ? 7 :
        matchesShortcut(event, keybindingsForPlatform.threadSidebar8) ? 8 :
        matchesShortcut(event, keybindingsForPlatform.threadSidebar9) ? 9 : 0;
      if (sidebarDigit) {
        event.preventDefault();
        const target = sidebarRows.current[sidebarDigit - 1];
        if (target) selectRef.current(target);
        return;
      }

      if (matchesShortcut(event, keybindingsForPlatform.threadNextUnread)) {
        event.preventDefault();
        const target = nextUnreadInOrder(sidebarRows.current, snapshotRef.current.threads, thread?.id ?? null);
        if (target) selectRef.current(target);
        else toast('No other unread threads.');
        return;
      }

      if (matchesShortcut(event, keybindingsForPlatform.search)) {
        event.preventDefault();
        setSidebarOpen(true);
        setLayout(value => ({ ...value, sidebarCollapsed: false }));
        setSearchFocusRequest(value => value + 1);
      } else if (matchesShortcut(event, keybindingsForPlatform.newThread)) {
        event.preventDefault();
        if (!composerPending.current) void newThreadRef.current().catch(error => reportError(messageOf(error)));
      } else if (matchesShortcut(event, keybindingsForPlatform.toggleSidebar)) {
        event.preventDefault();
        if (mobile) setSidebarOpen(value => !value);
        else setLayout(value => ({ ...value, sidebarCollapsed: !value.sidebarCollapsed }));
      } else if (matchesShortcut(event, keybindingsForPlatform.toggleRightPanel)) {
        event.preventDefault();
        if (panelOpenRef.current) {
          rescuePanelFocus();
          setLayout(value => ({ ...value, rightPanelOpen: false }));
        } else {
          panelFocusOnOpen.current = true;
          setLayout(value => ({ ...value, rightPanelOpen: true }));
        }
      } else if (matchesShortcut(event, keybindingsForPlatform.openSettings)) {
        event.preventDefault();
        setSettingsSection('general');
        setSettingsOpen(true);
      } else if (matchesShortcut(event, keybindingsForPlatform.stop)) {
        if (stopOwner()) event.preventDefault();
      } else if (!editableTarget && matchesShortcut(event, chordFor('show-shortcuts'))) {
        event.preventDefault();
        setSettingsSection('keybindings');
        setSettingsOpen(true);
      }
      if (matchesShortcut(event, 'Escape') && !event.defaultPrevented) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [
    settingsOpen,
    setSettingsOpen,
    snapshotRef,
    threadRef,
    composers,
    refresh,
    reportError,
    keybindingsForPlatform,
    selectRef,
    thread?.id,
    setSidebarOpen,
    setLayout,
    setSearchFocusRequest,
    composerPending,
    newThreadRef,
    mobile,
    panelOpenRef,
    rescuePanelFocus,
    panelFocusOnOpen,
    setSettingsSection,
    chatRoot,
    chatOnly,
  ]);

  return { sidebarRows };
}
