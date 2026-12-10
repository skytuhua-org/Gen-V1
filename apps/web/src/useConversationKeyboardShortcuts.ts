import {useEffect,useRef,useState,type Dispatch,type MutableRefObject,type SetStateAction} from 'react';
import type {Snapshot,Thread} from '../../../packages/contracts';
import type {SharedAgentComposers} from './agents-workspace/composer';
import {messageOf} from './app-panels';
import {stopConversation} from './ConversationPanels';
import {chordFor,resolveKeybindingsForPlatform} from './keyboard-bindings';
import {editableShortcutTarget,matchesShortcut,type ShellLayout} from './shell-layout';
import {mruPush,mruVisible,nextUnreadInOrder} from './thread-switching';
import {toast} from '../../../packages/ui-shell/Toast';

export interface ConversationKeyboardShortcutsInput {
  embeddedThreadId?: string;
  settingsOpen: boolean;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  snapshotRef: MutableRefObject<Snapshot>;
  placedThread: MutableRefObject<string | null>;
  modelThreadRef: MutableRefObject<Thread | undefined>;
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
  newThreadRef: MutableRefObject<(model?: string) => Promise<void>>;
  mobile: boolean;
  panelOpenRef: MutableRefObject<boolean>;
  rescuePanelFocus: () => void;
  panelFocusOnOpen: MutableRefObject<boolean>;
  setSettingsSection: Dispatch<SetStateAction<string>>;
}

export function useConversationKeyboardShortcuts(input: ConversationKeyboardShortcutsInput) {
  const {
    embeddedThreadId,settingsOpen,setSettingsOpen,snapshotRef,placedThread,modelThreadRef,composers,refresh,reportError,
    keybindingsForPlatform,selectRef,thread,setSidebarOpen,setLayout,setSearchFocusRequest,composerPending,newThreadRef,mobile,
    panelOpenRef,rescuePanelFocus,panelFocusOnOpen,setSettingsSection,
  } = input;
  const sidebarRows = useRef<string[]>([]);
  const mruThreads = useRef<string[]>([]);
  const [switcher, setSwitcher] = useState<{order: string[]; index: number} | null>(null);
  const switcherRef = useRef<typeof switcher>(null); switcherRef.current = switcher;
  useEffect(() => { if (thread?.id) mruThreads.current = mruPush(mruThreads.current, thread.id); }, [thread?.id]);
  // Hold-to-preview switcher: commit the highlighted row when every primary
  // modifier is released; cancel on window blur so an OS-level switch never
  // selects a thread by surprise.
  useEffect(() => {
    const commit = () => { const sw = switcherRef.current; if (!sw) return; setSwitcher(null); const target = sw.order[sw.index]; if (target) selectRef.current(target); };
    const up = (event: KeyboardEvent) => { if (switcherRef.current && !(event.ctrlKey || event.metaKey || event.altKey)) commit(); };
    const blur = () => { if (switcherRef.current) setSwitcher(null); };
    window.addEventListener('keyup', up); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keyup', up); window.removeEventListener('blur', blur); };
  }, [selectRef]);
  useEffect(() => { if(embeddedThreadId)return;const key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const editableTarget = editableShortcutTarget(event.target);
    if (!editableTarget && settingsOpen && matchesShortcut(event, chordFor('show-shortcuts'))) {
      event.preventDefault(); setSettingsOpen(false); return;
    }
    if (document.querySelector('dialog[open]:not(.thread-switcher-dialog)')) return;
    const stopOwner = () => { const focused = snapshotRef.current.threads.find(item => item.id === placedThread.current); const owner = focused?.runId ? focused : modelThreadRef.current; if (!owner || (!owner.runId && owner.status !== 'working')) return false; void stopConversation(owner, composers).then(() => refresh()).catch(error => reportError(messageOf(error))); return true; };
    // Editable targets own every key: no global binding may fire from text
    // entry. The stop chord alone is evaluated, and only consumes the event
    // when a working owner was actually found and stop was initiated.
    if (editableTarget) {
      if (matchesShortcut(event, keybindingsForPlatform.stop) && stopOwner()) event.preventDefault();
      return;
    }
    const sw = switcherRef.current;
    if (sw) {
      if (matchesShortcut(event, keybindingsForPlatform.threadCycleForward) || matchesShortcut(event, keybindingsForPlatform.threadCycleBackward) || event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        if (event.key === 'Escape') { setSwitcher(null); return; }
        if (event.key === 'Enter') { const target = sw.order[sw.index]; setSwitcher(null); if (target) selectRef.current(target); return; }
        const back = matchesShortcut(event, keybindingsForPlatform.threadCycleBackward) || event.key === 'ArrowUp';
        setSwitcher(v => v ? {order: v.order, index: (v.index + (back ? -1 : 1) + v.order.length) % v.order.length} : v);
        return;
      }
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
      if (target) selectRef.current(target); else toast('No other unread threads.');
      return;
    }
    if (matchesShortcut(event, keybindingsForPlatform.threadCycleForward) || matchesShortcut(event, keybindingsForPlatform.threadCycleBackward)) {
      event.preventDefault();
      const rows = sidebarRows.current;
      const order = [...mruVisible(mruThreads.current, rows), ...rows.filter(id => !mruThreads.current.includes(id))];
      const back = matchesShortcut(event, keybindingsForPlatform.threadCycleBackward);
      const current = order.indexOf(thread?.id ?? '');
      if (order.length > 1) setSwitcher({order, index: current >= 0 ? (current + (back ? order.length - 1 : 1)) % order.length : 0});
      return;
    }
    if (matchesShortcut(event, keybindingsForPlatform.search)) { event.preventDefault(); setSidebarOpen(true); setLayout(value => ({ ...value, sidebarCollapsed: false })); setSearchFocusRequest(value => value + 1); }

    else if (matchesShortcut(event, keybindingsForPlatform.newThread)) { event.preventDefault(); if (!composerPending.current) void newThreadRef.current().catch(error => reportError(messageOf(error))); }
    else if (matchesShortcut(event, keybindingsForPlatform.toggleSidebar)) { event.preventDefault(); if (mobile) setSidebarOpen(value => !value); else setLayout(value => ({ ...value, sidebarCollapsed: !value.sidebarCollapsed })); }
    else if (matchesShortcut(event, keybindingsForPlatform.toggleRightPanel)) { event.preventDefault(); if (panelOpenRef.current) { rescuePanelFocus(); setLayout(value => ({ ...value, rightPanelOpen: false })); } else { panelFocusOnOpen.current = true; setLayout(value => ({ ...value, rightPanelOpen: true })); } }
    else if (matchesShortcut(event, keybindingsForPlatform.openSettings)) { event.preventDefault(); setSettingsSection('general'); setSettingsOpen(true); }
    else if (matchesShortcut(event, keybindingsForPlatform.stop)) { if (stopOwner()) event.preventDefault(); }
    else if (!editableTarget && matchesShortcut(event, chordFor('show-shortcuts'))) { event.preventDefault(); setSettingsSection('keybindings'); setSettingsOpen(true); }
    if (matchesShortcut(event, 'Escape') && !event.defaultPrevented) { setSidebarOpen(false);  }
  }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, [embeddedThreadId,settingsOpen,setSettingsOpen,snapshotRef,placedThread,modelThreadRef,composers,refresh,reportError,keybindingsForPlatform,selectRef,thread?.id,setSidebarOpen,setLayout,setSearchFocusRequest,composerPending,newThreadRef,mobile,panelOpenRef,rescuePanelFocus,panelFocusOnOpen,setSettingsSection]);

  return {switcher,setSwitcher,sidebarRows};
}
