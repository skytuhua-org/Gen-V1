import { createContext, useContext, type ReactNode } from 'react';
import type { WORKSPACE_PANEL_KINDS } from '../../../packages/contracts/workspace.ts';

export const PaneCompactContext = createContext(false);
export const panelLabels: Record<typeof WORKSPACE_PANEL_KINDS[number], string> = {
  thread: 'Conversation',
  agent: 'Delegated agent',
  artifact: 'Artifact',
  context: 'Project context',
  plan: 'Task plan',
  usage: 'Usage',
  notes: 'Notes',
  navigation: 'Navigation',
  workspace: 'Tool launcher',
  browser: 'Browser',
  terminal: 'Terminal',
  files: 'Files',
  diff: 'Changes',
  output: 'Executor output',
  'pull-request': 'Pull request',
  'linked-pull-requests': 'Linked pull requests',
};

export type WorkspaceTab = 'artifact' | 'plan' | 'files' | 'diff' | 'notes' | 'output' | 'usage' | 'terminal' | 'pull-request' | 'linked-pull-requests';
type DocumentWindowPlacement = 'docked' | 'floating';
export interface OpenDocumentWindow { id:string; placement:DocumentWindowPlacement }
export interface WorkspaceContextValue {
  activeArtifactId: string | null;
  requestOpenArtifact: (id: string) => void;
  closeArtifact: () => void;
  rightPanelOpen: boolean;
  activeTab: WorkspaceTab;
  setActiveTab: (tab: WorkspaceTab) => void;
  openTabs?: WorkspaceTab[];
  openTab?: (tab: WorkspaceTab) => void;
  closeTab?: (tab: WorkspaceTab) => void;
  pinnedTabs?: WorkspaceTab[];
  setTabPinned?: (tab: WorkspaceTab, pinned: boolean) => void;
  documentWindow?: OpenDocumentWindow | null;
  requestOpenDocument?: (id:string) => void;
  closeDocument?: (id:string) => void;
  placeDocument?: (id:string,placement:DocumentWindowPlacement) => void;
}
const WorkspaceContext = createContext<WorkspaceContextValue>({ activeArtifactId: null, requestOpenArtifact: () => {}, closeArtifact: () => {}, rightPanelOpen: false, activeTab: 'artifact', setActiveTab: () => {} });
export function WorkspaceProvider({ value, children }: { value: WorkspaceContextValue; children: ReactNode }) { return <WorkspaceContext value={value}>{children}</WorkspaceContext>; }
export function useWorkspace() { return useContext(WorkspaceContext); }
