import {useEffect} from 'react';
import type {ChoiceRegistration} from './task-context';
import {ActionIndicator} from '../../../packages/ui-shell/Feedback';
import {ArtifactImage} from './ArtifactImage';
import {SentenceReveal} from './SentenceReveal';
import {documentDraftForSubmission, WindowDocument} from './DocumentWindow';
import { Children, createContext, lazy, Suspense, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useStateStore, type ComponentRegistry, type ComponentRenderProps } from '@json-render/react';
import { ExternalLink, FileText, Check, AlertTriangle, CornerDownLeft, LoaderCircle } from 'lucide-react';
import { Markdown } from './Markdown';
import {splitDiffLines} from './diff-line-kind';
import { ArtifactTitle, ChoiceList, RelationshipGraph, Status, Steps } from './task-interface';
export { ArtifactTitle } from './task-interface';
import { DOCUMENT_SCHEMAS, type DocumentPreviewProps, type SignaturePadProps } from '../../../packages/ui-catalog/documents';
import { useSecureArtifact } from './secure-artifact-context';
import { useDocumentEvidence } from './document-evidence';
import { useDocumentAssets } from './signature-assets';

// Load task families on first use, rather than paying for every possible
// interaction before the conversation and composer can become usable.
function lazyRegistry(load: () => Promise<ComponentRegistry>, names: string[]): ComponentRegistry {
  return Object.fromEntries(names.map(name => {
    const Component = lazy(async () => ({ default: (await load())[name] }));
    return [name, (props: ComponentRenderProps) => <Suspense fallback={<span role="status" className="muted">Loading {name}…</span>}><Component {...props} /></Suspense>];
  }));
}
const SOFTWARE_REGISTRY = lazyRegistry(() => import('./SoftwareDevelopment').then(module => module.SOFTWARE_REGISTRY), ['Diagnostics', 'ChangeSet', 'ApiExplorer', 'Pipeline']);
const IMAGE_COMPARE_REGISTRY = lazyRegistry(() => import('./ImageCompare').then(module => module.IMAGE_COMPARE_REGISTRY), ['ImageCompare']);
const EVERYDAY_REGISTRY = lazyRegistry(() => import('./EverydayData').then(module => module.EVERYDAY_REGISTRY), ['Stats', 'Comparison', 'CredentialEntry']);
const INTERACTION_REGISTRY = lazyRegistry(() => import('./InteractionTools').then(module => module.INTERACTION_REGISTRY), ['ReviewQueue', 'EditableTable', 'ParameterControls']);
const EXPLORATION_REGISTRY = lazyRegistry(() => import('./ExplorationTools').then(module => module.EXPLORATION_REGISTRY), ['ImageAnnotator', 'SchedulePicker', 'LogExplorer']);
const WORK_OBJECT_REGISTRY = lazyRegistry(() => import('./WorkObjects').then(module => module.WORK_OBJECT_REGISTRY), ['WorkflowBoard', 'ArchitectureCanvas', 'TraceWaterfall']);

const DocumentPreview = lazy(() => import('./DocumentPreview').then(module => ({ default: module.DocumentPreview })));
const SignaturePad = lazy(() => import('./SignaturePad').then(module => ({ default: module.SignaturePad })));

export { ArtifactActions } from './task-context';
import { committedVisualSignature, inputPath, LinkedPlaceComparison, LinkedVisit, LinkedWorkflowArchitecture, LinkedWorkflowTrace, mapActionPayload, StaleMigrationReady, ReleaseInspectionContext, SharedTraceLogs, SigningDocumentContext, SigningReviewContext, signingImageGrantFingerprint, statePath, useChoiceValidation, useTaskAction, type ActionStatePreflight, type ReleaseFocus, type SigningDocument, type SigningImageAccess } from './task-context';
import { Disclosure } from './TaskDisclosure';

import { Table } from './TaskTable';
import { MapView } from './MapView';
import { TaskHistory } from './TaskHistory';
import { QuestionNavigation } from './QuestionNavigation';
import { animateTask, reducedMotion } from './task-motion';
import type { SurfaceSpec } from '../../../packages/contracts';
import { mapData, tabStateData, WORKFLOW_SCHEMAS } from '../../../packages/ui-catalog/workflow';
import { boundedEverydayData, EVERYDAY_DATA_SCHEMAS } from '../../../packages/ui-catalog/everyday';
import { StatusIcon, operationStatusKind, type StatusKind } from './task-status';
import { Select as ShellSelect } from '../../../packages/ui-shell/Select';
const string = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const obj = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const display = (value: unknown): string => value == null ? '—' : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
const fieldPath = (key: unknown) => `/values/${string(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;

function useField(props: Record<string, unknown>, bindings?: Record<string, string>) {
  const store = useStateStore();
  const path = bindings?.value ?? fieldPath(props.stateKey);
  const value = store.get(path) ?? props.value ?? props.defaultValue;
  return [value, (next: unknown) => store.set(path, next)] as const;
}
function useData(props: Record<string, unknown>) {
  const store = useStateStore();
  const name = props.rowsBinding ?? props.dataBinding;
  return typeof name === 'string' ? store.get(`/inputs/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`) : undefined;
}
export const ArtifactElements = createContext<SurfaceSpec['elements']>({});
const FormBusy = createContext(false);
const SavedMigrationGraph = createContext<ReactNode>(null);
const MigrationReviewSection = createContext<'records' | 'evidence' | null>(null);
const MigrationSummarySource = createContext<CompactMigrationReview | null>(null);
const OmitMigrationTotal = createContext(false);
type DeliverySourcePanel = { children: string[]; fileBinding: string };
type DeliveryPrepare = { actionId: string; dataBinding: string; payloadKey: string; draftKey: string };
type DeliveryHandoff = { note: string; original: string; formChildren: string[]; source?: DeliverySourcePanel; prepare?: DeliveryPrepare };
const DeliveryHandoffContext = createContext<DeliveryHandoff | null>(null);
const DeliverySourceReviewContext = createContext(false);
const DeliveryFieldsContext = createContext<DeliveryHandoff | null>(null);
const DeliverySourceBinding = createContext<string | null>(null);
const WorkflowInspectorTabs = createContext({ architecture: -1, trace: -1 });
function LinkedRelease({ overview, tabs, tabIndex }: { overview: ReactNode; tabs: ReactNode; tabIndex: number }) {
  const [focus, setFocus] = useState<ReleaseFocus | null>(null);
  const request = {
    tabIndex, focus,
    requestFocus: (stageId: string) => setFocus({ stageId }),
    clearFocus: (handled: ReleaseFocus) => setFocus(current => current === handled ? null : current),
  };
  return <>
    <ReleaseInspectionContext.Provider value={{ ...request, view: 'overview' }}>{overview}</ReleaseInspectionContext.Provider>
    <ReleaseInspectionContext.Provider value={{ ...request, view: 'tabs' }}>{tabs}</ReleaseInspectionContext.Provider>
  </>;
}
function DocumentPair({ children, gap = 20, columns, split = false }: { children: ReactNode; gap?: number; columns?: string; split?: boolean }) {
  return <div className="document-pair-container" style={{ gap }}><div className="surface-split document-pair" data-arrangement={split ? 'split' : 'stack'} style={{ gridTemplateColumns: columns }}>{children}</div></div>;
}
function childTypes(element: ComponentRenderProps['element'], elements: Record<string, { type: string }>, children: ReactNode) {
  const types = (element.children ?? []).filter(key => elements[key]).map(key => elements[key].type);
  return types.length === Children.count(children) ? types : [];
}
function sameChildren(children: string[] | undefined, expected: string[]) {
  return children?.length === expected.length && expected.every((id, index) => children[index] === id);
}
function deliveryHandoff(element: ComponentRenderProps['element'], elements: SurfaceSpec['elements']): DeliveryHandoff | null {
  if (element.children?.length !== 2) return null;
  const [document, inspector] = element.children.map(id => elements[id]);
  if (document?.type !== 'Document' || document.props.presentation !== 'embedded' ||
      document.props.resourceId !== undefined || document.props.text !== undefined ||
      typeof document.props.editableStateKey !== 'string' || typeof document.props.dataBinding !== 'string' ||
      inspector?.type !== 'Stack' || inspector.children?.length !== 2) return null;
  const [form, disclosure] = inspector.children.map(id => elements[id]);
  if (form?.type !== 'Form' || disclosure?.type !== 'Disclosure' || disclosure.props.onOpenActionId !== undefined ||
      disclosure.props.dataBinding !== undefined || !disclosure.children?.length) return null;
  const draft = obj(form.props.documentDraft), fields = obj(form.props.payloadFromState);
  if (draft.dataBinding !== document.props.dataBinding || typeof draft.payloadKey !== 'string' ||
      fields[draft.payloadKey] !== document.props.editableStateKey ||
      typeof fields.note !== 'string' || typeof fields.includeOriginal !== 'string' || fields.note === fields.includeOriginal) return null;
  const controls = (form.children ?? []).flatMap(id => {
    const node = elements[id];
    return node?.type === 'Grid' ? (node.children ?? []).map(child => elements[child]) : [node];
  });
  const notes = controls.filter(node => node?.type === 'Input' && node.props.stateKey === fields.note);
  const originals = controls.filter(node => (node?.type === 'Toggle' || node?.type === 'Checkbox') && node.props.stateKey === fields.includeOriginal);
  if (notes.length !== 1 || originals.length !== 1) return null;
  const noteType = notes[0]!.props.inputType ?? notes[0]!.props.type;
  if (noteType !== undefined && noteType !== 'text' && noteType !== 'textarea') return null;
  const handoff: DeliveryHandoff = { note: fields.note, original: fields.includeOriginal, formChildren: form.children ?? [] };
  if (typeof form.props.actionId === 'string') {
    handoff.prepare = { actionId: form.props.actionId, dataBinding: document.props.dataBinding,
      payloadKey: draft.payloadKey, draftKey: document.props.editableStateKey };
  }
  const panel = disclosure.children.length === 1 ? elements[disclosure.children[0]!] : undefined;
  if (panel?.type !== 'Panel' || !panel.children) return handoff;
  const evidence = panel.children.map(id => elements[id]);
  const trees = evidence.filter(node => node?.type === 'Tree' || node?.type === 'FileTree');
  const fileBinding = trees[0]?.props.rowsBinding;
  if (trees.length === 1 && typeof fileBinding === 'string' &&
      evidence.every(node => ['Document', 'Tree', 'FileTree', 'EvidenceList', 'Text'].includes(node?.type ?? '')) &&
      evidence.some(node => node?.type === 'Document' && typeof node.props.resourceId === 'string' &&
        node.props.presentation !== 'window' && node.props.presentation !== 'embedded')) {
    handoff.source = { children: panel.children, fileBinding };
  }
  return handoff;
}
function isChangedRecordTabs(element: SurfaceSpec['elements'][string] | undefined, elements: SurfaceSpec['elements']) {
  if (element?.type !== 'Tabs' || !element.children?.length) return false;
  return element.children.every(id => elements[id]?.type === 'Table' && typeof elements[id]?.props.changesBinding === 'string');
}
function changedRecordsWithSource(element: SurfaceSpec['elements'][string] | undefined, elements: SurfaceSpec['elements']) {
  if (element?.type !== 'Split' || element.children?.length !== 2) return;
  const [primary, secondary] = element.children.map(id => elements[id]);
  if (isChangedRecordTabs(primary, elements) && secondary?.type === 'Disclosure' &&
    secondary.props.onOpenActionId === undefined && secondary.children?.length === 1) {
    const code = elements[secondary.children[0]];
    if (code?.type === 'Code') return { records: primary, code };
  }
}
function compactMigrationReview(
  records: SurfaceSpec['elements'][string] | undefined,
  graph: SurfaceSpec['elements'][string] | undefined,
  sql: SurfaceSpec['elements'][string] | undefined,
  evidence: SurfaceSpec['elements'][string] | undefined,
  elements: SurfaceSpec['elements'],
) {
  if (!records || !isChangedRecordTabs(records, elements) || graph?.type !== 'RelationshipGraph' ||
      graph.props.orientation !== 'horizontal' || graph.props.highlightSelection !== true ||
      typeof graph.props.dataBinding !== 'string' || typeof graph.props.stateKey !== 'string' ||
      graph.props.stateKey !== records.props.stateKey) return null;
  const passive = (node: typeof sql) => node?.type === 'Disclosure' &&
    [node.props.onOpenActionId, node.props.dataBinding, node.props.text, node.props.content].every(value => value === undefined);
  if (!passive(sql) || !passive(evidence) || sql?.children?.length !== 1 || evidence?.children?.length !== 5) return null;
  const code = elements[sql.children[0]!];
  if (code?.type !== 'Code' || string(code.props.language).toLowerCase() !== 'sql' || code.children?.length) return null;
  const [status, count, progress, timeline, chart] = evidence.children.map(id => elements[id]);
  if (status?.type !== 'Status' || count?.type !== 'Metric' || progress?.type !== 'Progress' ||
    timeline?.type !== 'Timeline' || chart?.type !== 'Chart' || chart.props.kind !== 'bar' ||
    chart.props.title !== 'Rows by table' || chart.props.xKey !== 'name' || chart.props.yKey !== 'value' ||
    typeof chart.props.rowsBinding !== 'string' || chart.props.rowsBinding.length === 0 ||
    [status, count, progress, timeline, chart].some(node => node.children?.length)) return null;

  const assignmentLabels = new Set(list(records.props.labels).filter((label, index) => {
    const columns = list(elements[records.children?.[index] ?? '']?.props.columns);
    return label !== 'workspaces' && columns.some(column => {
      const { key, label } = obj(column);
      return key === 'workspace_id' || (key === 'workspace' && label === 'workspace_id');
    });
  }));
  return { count: count.props, progress: progress.props, records: records.props, chart: chart.props, assignmentLabels };
}

type CompactMigrationReview = NonNullable<ReturnType<typeof compactMigrationReview>>;

function useMigrationAmount(props: Record<string, unknown>) {
  const source = useData(props);
  return props.rowsBinding === undefined && props.dataBinding === undefined ? props.value : source;
}

type MigrationTabState = ReturnType<typeof tabStateData.parse>;

function useTabState(binding: unknown) {
  const store = useStateStore();
  return tabStateData.safeParse(typeof binding === 'string' ? store.get(inputPath(binding)) : undefined);
}

function stockMigrationReviewPhase(source: MigrationTabState | undefined, labels: unknown[]) {
  if (!source || source.title || labels.length === 0 || source.items.length !== labels.length ||
    new Set(labels).size !== labels.length ||
    !labels.every(label => source.items.some(item => item.label === label)) ||
    !source.items.every(item => item.status === 'neutral' || item.status === 'success')) return;
  const reviewed = source.items.filter(item => item.status === 'success').length;
  if (source.status === 'neutral' && source.detail === 'Inspect the proposed assignments' && reviewed === 0) return 'neutral';
  if (source.status === 'running' && source.detail === 'Inspect the accepted assignments' && reviewed > 0 && reviewed < labels.length) return 'running';
  if (source.status === 'success' && source.detail === 'All supplied assignments reviewed' && reviewed === labels.length) return 'success';
}

function migrationRowTotals(source: MigrationTabState, counts: unknown, assignmentLabels: ReadonlySet<unknown>) {
  if (!Array.isArray(counts) || counts.length !== source.items.length) return;
  const seen = new Set<string>();
  let totalRows = 0, reviewedRows = 0, workspaces = 0, assignments = 0, reviewedAssignments = 0;
  for (const row of counts) {
    const { name, value } = obj(row);
    const tab = source.items.find(item => item.label === name);
    if (!tab || seen.has(tab.label) || typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return;
    seen.add(tab.label);
    totalRows += value;
    if (tab.status === 'success') reviewedRows += value;
    if (tab.label === 'workspaces') workspaces = value;
    if (assignmentLabels.has(tab.label)) {
      assignments += value;
      if (tab.status === 'success') reviewedAssignments += value;
    }
  }
  if (seen.has('workspaces')) return { totalRows, reviewedRows, workspaces, assignments, reviewedAssignments };
}

function useMigrationReview({ count, progress, records, chart, assignmentLabels }: CompactMigrationReview) {
  const supplied = useMigrationAmount(count), reviewed = useMigrationAmount(progress);
  const tabState = useTabState(records.statusBinding), counts = useData(chart);
  const omitTotal = count.label === 'Supplied records' && (count.unit === undefined || count.unit === '') &&
    progress.label === 'Reviewed records' && typeof supplied === 'number' && Number.isSafeInteger(supplied) &&
    supplied > 0 && supplied === progress.max && typeof reviewed === 'number' && Number.isSafeInteger(reviewed) &&
    reviewed >= 0 && reviewed <= supplied;
  const phase = tabState.success ? stockMigrationReviewPhase(tabState.data, list(records.labels)) : undefined;
  const phaseMatchesProgress = omitTotal && (
    (phase === 'neutral' && reviewed === 0) ||
    (phase === 'running' && reviewed > 0 && reviewed < supplied) ||
    (phase === 'success' && reviewed === supplied)
  );
  const rowTotals = phaseMatchesProgress && typeof progress.dataBinding === 'string' && tabState.success
    ? migrationRowTotals(tabState.data, counts, assignmentLabels) : undefined;
  const confirmed = rowTotals?.totalRows === supplied && rowTotals?.reviewedRows === reviewed ? rowTotals : undefined;
  return { omitTotal, phase, confirmed };
}

function MigrationEvidence({ children, ...review }: CompactMigrationReview & { children: ReactNode }) {
  const { omitTotal, phase, confirmed } = useMigrationReview(review);
  const staleReady = phase !== 'neutral' && (confirmed?.reviewedAssignments ?? 0) > 0;
  return <MigrationReviewSection.Provider value="evidence">
    <OmitMigrationTotal.Provider value={omitTotal}>
      <StaleMigrationReady.Provider value={staleReady}>
        <div className="migration-evidence" data-repeated-total={omitTotal || undefined}>{children}</div>
      </StaleMigrationReady.Provider>
    </OmitMigrationTotal.Provider>
  </MigrationReviewSection.Provider>;
}
function linkedWorkflowTab(board: SurfaceSpec['elements'][string] | undefined, tabs: SurfaceSpec['elements'][string] | undefined, elements: SurfaceSpec['elements'], role: 'architecture' | 'trace') {
  if (board?.type !== 'WorkflowBoard' || tabs?.type !== 'Tabs') return -1;
  const related = obj(board.props.related), target = obj(related[role]);
  if (typeof related.inspectorStateKey !== 'string' || tabs.props.stateKey !== related.inspectorStateKey ||
    typeof target.tabLabel !== 'string' || typeof target.stateKey !== 'string' || typeof target.dataBinding !== 'string') return -1;
  const index = list(tabs.props.labels).indexOf(target.tabLabel);
  const inspector = elements[tabs.children?.[index] ?? ''];
  const type = role === 'architecture' ? 'ArchitectureCanvas' : 'TraceWaterfall';
  return inspector?.type === type && inspector.props.dataBinding === target.dataBinding && inspector.props.stateKey === target.stateKey ? index : -1;
}
function releaseOutputTab(overview: SurfaceSpec['elements'][string] | undefined, tabs: SurfaceSpec['elements'][string] | undefined, elements: SurfaceSpec['elements']) {
  if (overview?.type !== 'Pipeline' || overview.props.presentation !== 'overview' || tabs?.type !== 'Tabs') return -1;
  const destination = obj(overview.props.detailView), labels = list(tabs.props.labels);
  if (typeof destination.stateKey !== 'string' || typeof destination.label !== 'string' ||
      tabs.props.stateKey !== destination.stateKey || new Set(labels).size !== labels.length) return -1;
  const index = labels.indexOf(destination.label), detail = elements[tabs.children?.[index] ?? ''];
  return detail?.type === 'Pipeline' && detail.props.presentation === 'detail' &&
    typeof overview.props.dataBinding === 'string' && typeof overview.props.stateKey === 'string' &&
    detail.props.dataBinding === overview.props.dataBinding && detail.props.stateKey === overview.props.stateKey ? index : -1;
}
function hasSharedLogInventory(trace: SurfaceSpec['elements'][string] | undefined, disclosure: SurfaceSpec['elements'][string] | undefined, elements: SurfaceSpec['elements']) {
  if (trace?.type !== 'TraceWaterfall' || typeof trace.props.eventsBinding !== 'string' || !trace.props.eventsBinding ||
    disclosure?.type !== 'Disclosure' || disclosure.props.dataBinding !== undefined || disclosure.props.onOpenActionId !== undefined ||
    disclosure.children?.length !== 1) return false;
  const inventory = elements[disclosure.children[0]];
  return inventory?.type === 'LogExplorer' && inventory.props.presentation === undefined && !inventory.children?.length &&
    inventory.props.dataBinding === trace.props.eventsBinding;
}
function Layout({ element, children }: ComponentRenderProps) {
  const { props } = element, elements = useContext(ArtifactElements);
  if (element.type === "Stack" && props.presentation === "question-navigation") return <QuestionNavigation element={element} elements={elements}>{children}</QuestionNavigation>;
  const gaps: Record<string, number> = { none: 0, xs: 4, sm: 8, md: 16, lg: 24 };
  const gap = gaps[string(props.gap)] ?? 14;
  let content = children;
  if (!props.columns && string(props.direction, 'column') === 'column') {
    const types = childTypes(element, elements, children), nodes = Children.toArray(children), grouped: ReactNode[] = [];
    const linkMigrationSummary = (index: number, review: CompactMigrationReview) => {
      const id = element.children?.[index - 1];
      const summary = elements[id ?? ''];
      const preceding = nodes[index - 1];
      if (summary?.type === 'Markdown' && summary.props.dataBinding === 'migrationSummary' &&
        summary.props.text === undefined && !summary.children?.length && preceding && grouped.at(-1) === preceding) {
        grouped[grouped.length - 1] = <MigrationSummarySource.Provider key={id} value={review}>{preceding}</MigrationSummarySource.Provider>;
      }
    };
    for (let index = 0; index < nodes.length; index++) {
      const pair = [types[index], types[index + 1]];
      const [first, second] = (element.children ?? []).slice(index, index + 2).map(id => elements[id]);
      const next = elements[element.children?.[index + 2] ?? ''];
      if (element.type === 'Stack' && types.length === nodes.length) {
        const output = releaseOutputTab(first, second, elements);
        if (output >= 0) {
          grouped.push(<LinkedRelease key={element.children?.[index]} overview={nodes[index]} tabs={nodes[index + 1]} tabIndex={output}/>);
          index++;
          continue;
        }
        const evidence = elements[element.children?.[index + 3] ?? ''];
        const migration = compactMigrationReview(first, second, next, evidence, elements);
        if (migration) {
          linkMigrationSummary(index, migration);
          grouped.push(
            <MigrationReviewSection.Provider key={element.children?.[index]} value="records">{nodes[index]}</MigrationReviewSection.Provider>,
            nodes[index + 1], nodes[index + 2],
            <MigrationEvidence key={element.children?.[index + 3]} {...migration}>{nodes[index + 3]}</MigrationEvidence>,
          );
          index += 3;
          continue;
        }
        if (first?.type === 'Stats' && hasSharedLogInventory(second, next, elements)) {
          grouped.push(<SharedTraceLogs.Provider key={element.children?.[index]} value="trend">{nodes[index]}</SharedTraceLogs.Provider>);
          continue;
        }
        if (hasSharedLogInventory(first, second, elements)) {
          grouped.push(
            <SharedTraceLogs.Provider key={element.children?.[index]} value="trace">{nodes[index]}</SharedTraceLogs.Provider>,
            <SharedTraceLogs.Provider key={element.children?.[index + 1]} value="inventory">{nodes[index + 1]}</SharedTraceLogs.Provider>,
          );
          index++;
          continue;
        }
        const workflowTabs = { architecture: linkedWorkflowTab(first, second, elements, 'architecture'), trace: linkedWorkflowTab(first, second, elements, 'trace') };
        if (workflowTabs.trace >= 0 || workflowTabs.architecture >= 0) {
          grouped.push(
            workflowTabs.trace >= 0 ? <LinkedWorkflowTrace.Provider key={element.children?.[index]} value>{nodes[index]}</LinkedWorkflowTrace.Provider> : nodes[index],
            <WorkflowInspectorTabs.Provider key={element.children?.[index + 1]} value={workflowTabs}>{nodes[index + 1]}</WorkflowInspectorTabs.Provider>,
          );
          index++;
          continue;
        }
      }
      const recordsWithSource = changedRecordsWithSource(second, elements);
      // A saved migration review can put its schema before the records. The
      // linked record view leads, while the same graph and table keep their state.
      const recordsFollowSchema = recordsWithSource && types.length === nodes.length && first?.type === 'RelationshipGraph' &&
        first.props.orientation === 'horizontal' && first.props.highlightSelection === true &&
        typeof first.props.stateKey === 'string' && recordsWithSource.records.props.stateKey === first.props.stateKey;
      if (recordsFollowSchema) {
        if (string(recordsWithSource.code.props.language).toLowerCase() === 'sql') {
          const sql = elements[second?.children?.[1] ?? ''];
          const compact = element.type === 'Stack' && compactMigrationReview(recordsWithSource.records, first, sql, next, elements);
          if (compact) linkMigrationSummary(index, compact);
          grouped.push(<SavedMigrationGraph.Provider key={element.children?.[index + 1]} value={nodes[index]}>{compact ?
            <MigrationReviewSection.Provider value="records">{nodes[index + 1]}</MigrationReviewSection.Provider> : nodes[index + 1]}</SavedMigrationGraph.Provider>);
          if (compact) {
            grouped.push(<MigrationEvidence key={element.children?.[index + 2]} {...compact}>{nodes[index + 2]}</MigrationEvidence>);
            index++;
          }
        } else grouped.push(nodes[index + 1], nodes[index]);
        index++;
        continue;
      }
      // Only adjacent PDF/signature siblings form a pair; other authored content
      // keeps its place in the Stack, and explicit grids keep their columns.
      if (pair.includes('DocumentPreview') && pair.includes('SignaturePad')) {
        grouped.push(<DocumentPair key={element.children?.[index]} gap={gap}>{nodes[index]}{nodes[index + 1]}</DocumentPair>); index++;
      } else grouped.push(nodes[index]);
    }
    if (grouped.some((node, index) => node !== nodes[index])) content = grouped;
  }
  const layout = <div className={`surface-layout layout-${string(props.direction, 'column')}`} style={{ gap, gridTemplateColumns: props.columns ? `repeat(${Math.min(6, Math.max(1, Number(props.columns) || 1))}, minmax(0, 1fr))` : undefined, alignItems: string(props.align) === 'start' ? 'flex-start' : string(props.align) === 'end' ? 'flex-end' : string(props.align) === 'center' ? 'center' : undefined }}>{content}</div>;
  return props.scroll === 'bounded' ? <TaskHistory label={string(props.label, 'Question history')}>{layout}</TaskHistory> : layout;
}
function PlaceComparisonPair({ placesBinding, factsBinding, columns, children }: {
  placesBinding: string; factsBinding: string; columns: string; children: ReactNode;
}) {
  const store = useStateStore();
  const placeInput = store.get(inputPath(placesBinding));
  const comparisonInput = store.get(inputPath(factsBinding));
  const linked = useMemo(() => {
    if (!boundedEverydayData('Comparison', comparisonInput)) return false;
    const places = mapData.safeParse(placeInput);
    const facts = EVERYDAY_DATA_SCHEMAS.Comparison.safeParse(comparisonInput);
    if (!places.success || !facts.success || places.data.points.length !== facts.data.options.length) return false;
    const labels = new Map(facts.data.options.map(option => [option.id, option.label]));
    return places.data.points.every(point => labels.get(point.id) === point.label);
  }, [placeInput, comparisonInput]);
  return <LinkedPlaceComparison value={linked}>
    <div className="surface-split" data-linked-place-comparison={linked || undefined} style={{ gridTemplateColumns: columns }}>{children}</div>
  </LinkedPlaceComparison>;
}
function linkedSigningDocument(element: ComponentRenderProps['element'], elements: SurfaceSpec['elements'], agentActions: readonly string[] | undefined): SigningDocument | null {
  if (element.children?.length !== 2 || !agentActions?.length) return null;
  const pair = element.children.map(id => elements[id]);
  const pdf = pair.find(child => child?.type === 'DocumentPreview');
  const rail = pair.find(child => child?.type === 'Steps');
  if (!pdf || !rail?.children || pdf.children?.length) return null;
  const preview = DOCUMENT_SCHEMAS.DocumentPreview.safeParse(pdf.props).data;
  const steps = WORKFLOW_SCHEMAS.Steps.safeParse(rail.props).data;
  const signatureStateKey = preview?.signatureStateKey;
  if (!signatureStateKey || !preview?.signatureBox || preview.exportOperationId || steps?.presentation !== 'field-rail' ||
      preview.activeFieldStateKey !== steps.stateKey || steps.stateKey === signatureStateKey || rail.children.length !== steps.steps.length) return null;
  const signatureIndex = steps.steps.findIndex(step => step.key === signatureStateKey && step.valueStateKey === signatureStateKey);
  const reviewIndex = steps.steps.length - 1;
  if (signatureIndex < 0 || signatureIndex >= reviewIndex || steps.steps[reviewIndex].valueStateKey) return null;
  const pad = elements[rail.children[signatureIndex]], reviewId = rail.children[reviewIndex], review = elements[reviewId];
  if (pad?.type !== 'SignaturePad' || pad.children?.length || DOCUMENT_SCHEMAS.SignaturePad.safeParse(pad.props).data?.stateKey !== signatureStateKey ||
      review?.type !== 'Form' || review.children?.length !== 1 || review.props.documentDraft) return null;
  const confirm = elements[review.children[0]], confirmationStateKey = confirm?.props.stateKey, actionId = review.props.actionId;
  const payloadBindings = Object.values(obj(review.props.payloadFromState));
  if ((confirm?.type !== 'Toggle' && confirm?.type !== 'Checkbox') || confirm.children?.length || confirm.props.required !== true ||
      confirm.props.disabled === true || typeof confirmationStateKey !== 'string' || [signatureStateKey, steps.stateKey].includes(confirmationStateKey) ||
      typeof actionId !== 'string' || !agentActions.includes(actionId) || !payloadBindings.includes(confirmationStateKey) ||
      !payloadBindings.includes(signatureStateKey)) return null;
  return {stepStateKey: steps.stateKey, signatureStateKey, confirmationStateKey, signatureIndex, reviewIndex, reviewId, actionId,
    formChildren: review.children, pdfResourceId: preview.resourceId, pdfResourcePath: preview.resourcePath};
}
function LinkedSigningDocument({binding, children}: {binding: SigningDocument; children: ReactNode}) {
  const store = useStateStore(), evidence = useDocumentEvidence(), assets = useDocumentAssets();
  const saved = store.get(statePath(binding.signatureStateKey)), value = obj(saved);
  const resourceId = value.kind === 'image' && typeof value.resourceId === 'string' ? value.resourceId : undefined;
  const mark = committedVisualSignature(saved, evidence);
  const grant = mark?.kind === 'image'
    ? evidence?.resources.find(resource => resource.id === mark.resourceId && resource.threadId === evidence.threadId)
    : undefined;
  const fingerprint = grant && signingImageGrantFingerprint(grant);
  const [current, setCurrent] = useState<{fingerprint: string; access: SigningImageAccess} | null>(null);
  // Once access is absent, even an identical later grant starts a new lifetime.
  if (fingerprint !== current?.fingerprint) {
    const initialImageUrl = grant && fingerprint ? assets?.pendingImageUrl(binding.signatureStateKey, grant.id, fingerprint) : undefined;
    setCurrent(grant && fingerprint ? {fingerprint, access: {resourceId: grant.id, initialImageUrl}} : null);
  }
  const imageAccess = current?.fingerprint === fingerprint ? current?.access ?? null : null;
  const observeProjection = assets?.observeImageProjection, granted = Boolean(grant);
  const pendingImageUrl = resourceId && !granted ? assets?.pendingImageUrl(binding.signatureStateKey, resourceId) : undefined;
  // A receipt may arrive on an already-projected saved value, including journal replay.
  useLayoutEffect(() => {
    if (granted) observeProjection?.(binding.signatureStateKey, resourceId, fingerprint, imageAccess);
  });
  useLayoutEffect(() => {
    if (!granted) observeProjection?.(binding.signatureStateKey, resourceId);
  }, [observeProjection, binding.signatureStateKey, resourceId, granted]);
  return <SigningDocumentContext value={{...binding, imageAccess, pendingImageUrl}}>{children}</SigningDocumentContext>;
}
function Split({ element, children }: ComponentRenderProps) {
  const elements = useContext(ArtifactElements), types = childTypes(element, elements, children);
  const agentActions = useSecureArtifact()?.agentActionIds;
  const migrationGraph = useContext(SavedMigrationGraph);
  // Older saved reviews paired their records with a read-only query in a
  // Split. Keep the evidence accessible without reserving an empty column.
  const recordsAndSource = types.length === 2 && Boolean(changedRecordsWithSource(element, elements));
  if (recordsAndSource && migrationGraph) {
    const [records, source] = Children.toArray(children);
    // Keep the original renderer children in keyboard order. SQL can now
    // expand below the linked graph without shifting it out of place.
    return <SavedMigrationGraph.Provider value={null}>{records}{migrationGraph}{source}</SavedMigrationGraph.Provider>;
  }
  const ratio = Math.max(.1, Math.min(.9, Number(element.props.ratio) || .5));
  const columns = recordsAndSource ? 'minmax(0, 1fr)' : `${ratio}fr ${1 - ratio}fr`;
  if (types.length === 2 && types[0] === 'MapView' && types[1] === 'Comparison') {
    const [map, comparison] = (element.children ?? []).map(id => elements[id]);
    const placesBinding = map?.props.dataBinding, factsBinding = comparison?.props.dataBinding;
    const placeSelection = obj(comparison?.props.placeSelection);
    const selectionKey = map?.props.stateKey;
    if (typeof placesBinding === 'string' && typeof factsBinding === 'string' && placesBinding !== factsBinding &&
      typeof selectionKey === 'string' && placeSelection.dataBinding === placesBinding && placeSelection.stateKey === selectionKey &&
      !map?.props.feedbackActionId && !comparison?.props.measurements) {
      return <PlaceComparisonPair placesBinding={placesBinding} factsBinding={factsBinding} columns={columns}>{children}</PlaceComparisonPair>;
    }
  }
  const mapIndex = types.indexOf('MapView'), scheduleIndex = types.indexOf('SchedulePicker');
  if (element.children?.length === 2 && types.length === 2 && mapIndex >= 0 && scheduleIndex >= 0) {
    const map = elements[element.children[mapIndex]].props, schedule = elements[element.children[scheduleIndex]].props;
    const visit = obj(schedule.visit);
    if (typeof map.dataBinding === 'string' && typeof schedule.dataBinding === 'string' && map.dataBinding !== schedule.dataBinding &&
      typeof map.stateKey === 'string' && typeof schedule.stateKey === 'string' && map.stateKey !== schedule.stateKey &&
      visit.placesBinding === map.dataBinding && visit.placeStateKey === map.stateKey && !map.feedbackActionId) {
      return <LinkedVisit value={true}>
        <div className="surface-split" data-linked-visit style={{ gridTemplateColumns: columns }}>{children}</div>
      </LinkedVisit>;
    }
  }
  const delivery = types.length === 2 ? deliveryHandoff(element, elements) : null;
  if (delivery) {
    const [document, inspector] = Children.toArray(children);
    return <DeliveryHandoffContext value={delivery}>
      <div className="surface-split" data-delivery-handoff style={{ gridTemplateColumns: columns }}>
        <DeliverySourceReviewContext value={true}>{document}</DeliverySourceReviewContext>
        {inspector}
      </div>
    </DeliveryHandoffContext>;
  }
  if (types.length === 2 && types.filter(type => type === 'DocumentPreview').length === 1) {
    const signing = linkedSigningDocument(element, elements, agentActions);
    return <DocumentPair columns={columns} split>{signing ? <LinkedSigningDocument binding={signing}>{children}</LinkedSigningDocument> : children}</DocumentPair>;
  }
  return <div className="surface-split" style={{ gridTemplateColumns: columns, gap: recordsAndSource ? 8 : undefined }}>{children}</div>;
}
function SignatureLoading({ label = 'Your signature' }: SignaturePadProps) {
  // Reuse the control's shell geometry while its independently lazy logic loads.
  return <section className="signature-pad" aria-busy="true"><div className="signature-heading"><span>{label}</span><span className="sr-only" role="status">Loading signature control…</span></div><div className="signature-loading-geometry" aria-hidden="true" inert>
    <div className="signature-modes">{['Generate', 'Draw', 'Upload'].map(mode => <button key={mode} disabled>{mode}</button>)}</div>
    <div className="signature-well"/><div className="signature-controls"/><details className="signature-help"><summary>Signature help</summary></details>
  </div></section>;
}
function Text({ element: { props } }: ComponentRenderProps) {
  const fileBinding = useContext(DeliverySourceBinding);
  const supplied = string(props.text, string(props.content));
  const text = fileBinding && supplied === 'The original file stays attached.' ? 'Chat attachments are managed separately.' : supplied;
  return <SentenceReveal text={text} animate as="p" className={`surface-text tone-${string(props.tone)} size-${string(props.size)}`}>{text}</SentenceReveal>;
}
function Heading({ element: { props } }: ComponentRenderProps) { return <h3>{string(props.text, string(props.title))}</h3>; }
function Panel({ element, children }: ComponentRenderProps) {
  const { props } = element;
  const artifactTitle = useContext(ArtifactTitle), delivery = useContext(DeliveryHandoffContext), store = useStateStore();
  const branch = delivery?.source;
  const source = branch && sameChildren(element.children, branch.children) ? branch : undefined;
  const roots = source ? list(store.get(inputPath(source.fileBinding))) : [];
  const repeated = roots.length === 1 && typeof props.title === 'string' && props.title === treeLabel(obj(roots[0]));
  return <section className={`surface-section${props.align === 'center' ? ' surface-section-centered' : ''}`} data-delivery-sources={source ? true : undefined}>
    {props.title && props.title !== artifactTitle && !repeated ? <h3>{string(props.title)}</h3> : null}
    {props.description ? <p className="muted">{string(props.description)}</p> : null}
    {source ? <DeliverySourceBinding value={source.fileBinding}>{children}</DeliverySourceBinding> : children}
  </section>;
}
function Input({ element: { props }, bindings }: ComponentRenderProps) {
  const [value, setValue] = useField(props, bindings), formBusy = useContext(FormBusy);
  const inputType = props.inputType ?? props.type;
  const delivery = useContext(DeliveryFieldsContext);
  const note = delivery !== null && props.stateKey === delivery.note;
  const multiline = note || props.multiline === true || inputType === 'textarea';
  const control = multiline ? <textarea required={props.required === true} value={value == null ? '' : String(value)} placeholder={string(props.placeholder)} disabled={props.disabled === true || formBusy} onChange={event => setValue(event.target.value)} /> : <input required={props.required === true} type={['number', 'email', 'date', 'password', 'url'].includes(string(inputType)) ? string(inputType) : 'text'} value={value == null ? '' : String(value)} placeholder={string(props.placeholder)} disabled={props.disabled === true || formBusy} onChange={event => setValue(inputType === 'number' && event.target.value !== '' ? Number(event.target.value) : event.target.value)} />;
  return <label className="field" data-delivery-note={note || undefined}>{string(props.label)}{control}{props.help ? <small>{string(props.help)}</small> : null}</label>;
}
function Checkbox({ element: { props }, bindings }: ComponentRenderProps) {
  const [value, setValue] = useField(props, bindings), formBusy = useContext(FormBusy), id = useId();
  const delivery = useContext(DeliveryFieldsContext);
  const label = delivery?.original === props.stateKey && props.label === 'Include the original' ? 'Include original in download' : string(props.label);
  return <div className="check-field"><input id={id} type="checkbox" checked={value === true} required={props.required === true} disabled={props.disabled === true || formBusy} onChange={event => setValue(event.target.checked)} /><label htmlFor={id}>{label}</label></div>;
}
function Select({ element: { props }, bindings }: ComponentRenderProps) {
  const [value, setValue] = useField(props, bindings), formBusy = useContext(FormBusy);
  const options = [{value: '', label: string(props.placeholder, 'Choose an option')}, ...list(props.options).map(option => { const item = obj(option); return {value: typeof option === 'string' ? option : display(item.value), label: typeof option === 'string' ? option : string(item.label, display(item.value))}; })];
  const selected = value == null ? '' : String(value);
  return <label className="field">{string(props.label)}<ShellSelect aria-label={string(props.label, 'Choose an option')} value={selected} onValueChange={setValue} options={options} disabled={props.disabled === true || formBusy} required={props.required === true}/></label>;
}
type ChoiceCapture = ReturnType<ChoiceRegistration['capture']>;
type SubmissionFocus = { stop: () => void; restore: () => void };

function watchSubmissionFocus(target: HTMLElement | null): SubmissionFocus | null {
  if (!target || target.ownerDocument.activeElement !== target) return null;
  const document = target.ownerDocument;
  const window = document.defaultView;
  let ownsFocus = true;
  const relinquish = () => { ownsFocus = false; };
  const onFocus = (event: FocusEvent) => {
    if (event.target !== target && event.target !== document.body) relinquish();
  };
  const onVisibility = () => { if (document.hidden) relinquish(); };
  document.addEventListener('focusin', onFocus, true);
  document.addEventListener('pointerdown', relinquish, true);
  document.addEventListener('keydown', relinquish, true);
  document.addEventListener('visibilitychange', onVisibility);
  window?.addEventListener('blur', relinquish);
  window?.addEventListener('pagehide', relinquish);
  const stop = () => {
    document.removeEventListener('focusin', onFocus, true);
    document.removeEventListener('pointerdown', relinquish, true);
    document.removeEventListener('keydown', relinquish, true);
    document.removeEventListener('visibilitychange', onVisibility);
    window?.removeEventListener('blur', relinquish);
    window?.removeEventListener('pagehide', relinquish);
  };
  return { stop, restore: () => {
    stop();
    if (ownsFocus && target.isConnected && !(target as HTMLButtonElement).disabled && document.activeElement === document.body) {
      target.focus({ preventScroll: true });
    }
  } };
}

function useArtifactSubmission(actionId: string) {
  const scope = useSecureArtifact();
  const owner = scope && scope.active !== false && scope.threadId && scope.artifactId && actionId
    ? JSON.stringify([scope.threadId, scope.artifactId, scope.revision, actionId]) : null;
  const action = useTaskAction(owner);
  const choices = useChoiceValidation();
  const attempt = useRef<object | null>(null);
  const focus = useRef<SubmissionFocus | null>(null);
  const acknowledgmentCleanup = useRef<(() => void) | undefined>(undefined);
  const [acknowledgment, setAcknowledgment] = useState<ChoiceCapture[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [focusReady, setFocusReady] = useState<SubmissionFocus | null>(null);
  const clearAcknowledgment = () => {
    acknowledgmentCleanup.current?.();
    acknowledgmentCleanup.current = undefined;
    setAcknowledgment(null);
  };
  useLayoutEffect(() => {
    setAcknowledgment(null);
    setFailed(false);
    setFocusReady(null);
    return () => {
      attempt.current = null;
      focus.current?.stop();
      focus.current = null;
      acknowledgmentCleanup.current?.();
      acknowledgmentCleanup.current = undefined;
    };
  }, [owner]);
  useLayoutEffect(() => {
    if (action.busy || !focusReady || focus.current !== focusReady) return;
    focus.current = null;
    focusReady.restore();
    setFocusReady(null);
  }, [action.busy, focusReady]);

  const submit = (payload: unknown, captures: ChoiceCapture[], target: HTMLElement | null, clearAccepted?: () => void) => {
    if (owner === null || attempt.current) return;
    clearAcknowledgment();
    setFailed(false);
    focus.current?.stop();
    const initiatingFocus = watchSubmissionFocus(target);
    focus.current = initiatingFocus;
    const token = {};
    attempt.current = token;
    void action.run(actionId, payload).then(accepted => {
      if (attempt.current !== token) return;
      attempt.current = null;
      setFocusReady(initiatingFocus);
      if (!accepted) {
        setFailed(true);
        return;
      }
      clearAccepted?.();
      setAcknowledgment(captures);
      const timeout = setTimeout(clearAcknowledgment, 4_000);
      const stop = choices?.subscribeUserEdit((instanceId, version) => {
        if (captures.some(capture => capture.instanceId === instanceId && version !== capture.userEditVersion)) clearAcknowledgment();
      });
      acknowledgmentCleanup.current = () => { clearTimeout(timeout); stop?.(); };
    });
  };
  const indicator = action.busy ? 'busy' : acknowledgment ? 'acknowledged' : 'idle';
  const error = action.error || (failed ? 'The request failed. Try again.' : '');
  return { busy: action.busy, error, active: owner !== null, acknowledgment, choices, submit, indicator } as const;
}

function SubmissionFeedback({ submission, retry, errorRef, focusSuccessor }: { submission: ReturnType<typeof useArtifactSubmission>; retry: () => void; errorRef?: React.RefObject<HTMLSpanElement | null>; focusSuccessor?: React.RefObject<HTMLElement | null> }) {
  // Focus continuity across the retry cycle (#4565): activating Retry starts
  // a re-dispatch whose busy state disables the focused control — browsers
  // blur disabled controls to document.body immediately, before the region
  // even unmounts on acceptance. When the error clears, restore focus to the
  // surviving control, but only when the user activated the retry and focus
  // has not deliberately moved somewhere meaningful in the meantime.
  const retryActivated = useRef(false);
  // The error state clears at dispatch time, while the busy state still
  // disables the successor — restoration must wait for acceptance, when the
  // acknowledgment appears and the controls re-enable.
  useEffect(() => {
    if (!submission.acknowledgment || !retryActivated.current) return;
    retryActivated.current = false;
    const active = document.activeElement;
    if ((!active || active === document.body || !document.contains(active)) && focusSuccessor?.current && !(focusSuccessor.current as HTMLButtonElement).disabled) {
      focusSuccessor.current.focus();
    }
  }, [submission.acknowledgment, focusSuccessor]);
  if (submission.error) return <span className="widget-action-feedback">
    <span ref={errorRef} className="widget-action-error error-text" role="alert" tabIndex={-1}>{submission.error}</span>
    <button type="button" className="widget-action-retry secondary" onClick={() => { retryActivated.current = true; retry(); }}>Retry</button>
  </span>;
  if (submission.busy) return <span className="widget-action-feedback" role="status">Submitting request</span>;
  if (!submission.acknowledgment) return null;
  return <span className="widget-action-feedback" role="status">
    <span>Request submitted</span>
    {submission.acknowledgment.filter(capture => capture.valueLabel).map(capture =>
      <span key={capture.instanceId}>Submitted choice: {capture.valueLabel}</span>)}
  </span>;
}

function Button({ element: { props } }: ComponentRenderProps) {
  const submission = useArtifactSubmission(string(props.actionId));
  const store = useStateStore();
  const mappedKeys = Object.values(obj(props.payloadFromState)).filter((key): key is string => typeof key === 'string');
  const disabled = !submission.active || props.disabled === true || submission.busy || !props.actionId;
  const submit = (target: HTMLButtonElement | null) => {
    if (disabled) return;
    const validation = submission.choices?.validate({ mappedKeys });
    if (validation && !validation.valid) return;
    submission.submit(mapActionPayload(props, store.getSnapshot().values), validation?.captures ?? [], target);
  };
  const tone = props.tone === 'primary' || props.variant === 'primary' ? 'primary' : props.tone === 'danger' ? 'secondary tone-danger' : 'secondary';
  const trigger = useRef<HTMLButtonElement>(null);
  return <span className="surface-action"><button type="button" ref={trigger} className={`widget-action-trigger ${tone}`} disabled={disabled} aria-busy={submission.busy || undefined} title={!props.actionId ? 'This control has no registered action.' : undefined} onClick={event => submit(event.currentTarget)}>{string(props.label, 'Continue')}<ActionIndicator state={submission.indicator} /></button><SubmissionFeedback submission={submission} retry={() => submit(null)} focusSuccessor={trigger} /></span>;
}
function Chart({ element: { props } }: ComponentRenderProps) {
  const section = useContext(MigrationReviewSection), input = useData(props);
  const source = input === undefined ? props.data : input;
  const data = list(input ?? props.data);
  const xKey = string(props.xKey, 'label'), yKey = string(props.yKey, 'value');
  if (section === 'evidence') {
    const title = string(props.title, 'Rows by table');
    const raw = Array.isArray(source) && source.length
      ? `[\n${Array.from(source, row => `  ${JSON.stringify(row) ?? 'null'}`).join(',\n')}\n]`
      : JSON.stringify(source, null, 2);
    return <>
      <figure className="chart migration-counts">
        <figcaption><h3>{title}</h3></figcaption>
        {!Array.isArray(source) ? <p className="muted">Table counts unavailable.</p> : source.length === 0 ? <p className="muted">No table counts supplied.</p> :
          <ul role="list" aria-label={title}>{source.map((row, index) => {
            const label = obj(row)[xKey], value = obj(row)[yKey];
            const validLabel = typeof label === 'string' && label.trim().length > 0;
            const validCount = typeof value === 'number' ? Number.isSafeInteger(value) && value >= 0 : typeof value === 'string' && /^[0-9]+$/.test(value);
            return <li key={index}><span>{validLabel ? label : 'Unnamed table'}</span><strong>{validLabel && validCount ? String(value) : 'Unavailable'}</strong></li>;
          })}</ul>}
      </figure>
      {source !== undefined && <details className="migration-chart-source"><summary>View chart data</summary><pre>{raw}</pre></details>}
    </>;
  }
  const values = data.map(row => {
    try {
      const value = Number(obj(row)[yKey]);
      return Number.isFinite(value) ? value : 0;
    } catch { return 0; }
  });
  const max = values.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 1);
  const line = props.kind === 'line' || props.kind === 'scatter';
  // Normalize an overflowing signed range before subtraction. Ordinary ranges
  // keep their precision, including very small or closely spaced endpoints.
  const fraction = (value: number, minimum: number, maximum: number) => {
    if (minimum === maximum) return .5;
    const range = maximum - minimum;
    if (Number.isFinite(range)) return (value - minimum) / range;
    const scale = Math.max(Math.abs(minimum), Math.abs(maximum));
    return (value / scale - minimum / scale) / (maximum / scale - minimum / scale);
  };
  const yMin = values.reduce((minimum, value) => Math.min(minimum, value), 0);
  const yMax = values.reduce((maximum, value) => Math.max(maximum, value), 0);
  const numericXs = data.map(row => obj(row)[xKey]).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const numericX = props.kind === 'scatter' && numericXs.length === data.length;
  const xMin = numericXs.reduce((minimum, value) => Math.min(minimum, value), Infinity);
  const xMax = numericXs.reduce((maximum, value) => Math.max(maximum, value), -Infinity);
  const points = values.map((value, i) => ({
    x: 30 + (numericX ? fraction(numericXs[i]!, xMin, xMax) : i / Math.max(1, values.length - 1)) * 540,
    y: yMin === yMax ? 210 : 210 - fraction(value, yMin, yMax) * 180,
  }));
  return <figure className="chart"><figcaption>{string(props.title)}</figcaption>{!data.length ? <p className="muted">No chart data available.</p> : <><svg role="img" aria-label={string(props.title, 'Data chart')} viewBox={`0 0 600 ${line ? 250 : Math.max(80, data.length * 36)}`}><title>{string(props.title, 'Data chart')}</title>{line ? <><line x1="25" y1="215" x2="580" y2="215" stroke="var(--border)" />{props.kind === 'line' && <polyline fill="none" stroke="var(--accent)" strokeWidth="2" points={points.map(point => `${point.x},${point.y}`).join(' ')} />}{values.map((value, i) => <g key={i}><circle cx={points[i]!.x} cy={points[i]!.y} r="4" fill="var(--accent)"><title>{display(obj(data[i])[xKey])}: {value}</title></circle><text x={points[i]!.x} y="237" textAnchor="middle" fill="currentColor" fontSize="10">{display(obj(data[i])[xKey]).slice(0, 12)}</text></g>)}</> : data.map((row, i) => <g key={i} transform={`translate(0,${i * 36})`}><text x="0" y="23" fill="currentColor" fontSize="12">{display(obj(row)[xKey]).slice(0, 18)}</text><rect x="135" y="7" width={Math.abs(values[i]!) / max * 390} height="21" rx="3" fill="var(--accent)" /><text x="535" y="23" fill="currentColor" fontSize="12">{values[i]}</text></g>)}</svg><details><summary>View chart data</summary><pre>{JSON.stringify(data, null, 2)}</pre></details></>}</figure>;
}
function treeLabel(item: Record<string, unknown>) { return string(item.label, string(item.name, string(item.title, 'Item'))); }
function TreeNode({ value, depth = 0, plainLeaves = false }: { value: unknown; depth?: number; plainLeaves?: boolean }) {
  if (depth > 12) return <span className="muted">Nested content exceeds display depth.</span>;
  const item = obj(value), children = list(item.children), label = treeLabel(item);
  const content = item.content ? <p>{display(item.content)}</p> : null;
  if (plainLeaves && !children.length && !content) return <li><span>{label}</span></li>;
  return <li><details open={depth === 0}><summary>{label}</summary>{content}{children.length > 0 && <ul>{children.map((child, i) => <TreeNode key={i} value={child} depth={depth + 1} plainLeaves={plainLeaves}/>)}</ul>}</details></li>;
}
function Tree({ element: { props } }: ComponentRenderProps) {
  const data = useData(props) ?? props.items, fileBinding = useContext(DeliverySourceBinding);
  return <ul className="tree">{list(data).map((node, i) => <TreeNode key={i} value={node} plainLeaves={fileBinding !== null && props.rowsBinding === fileBinding}/>)}</ul>;
}
function Code({ element: { props } }: ComponentRenderProps) { const data = useData(props); return <figure className="code-block">{props.title ? <figcaption>{string(props.title)}</figcaption> : null}<pre><code>{typeof data === 'string' ? data : string(props.code, string(props.content, data ? display(data) : ''))}</code></pre></figure>; }
const artifactDiffClass = {context:'',add:'added',remove:'removed',header:'diff-header',hunk:'diff-hunk'};
function Diff({ element: { props } }: ComponentRenderProps) {
  const data = useData(props);
  const pair = data && typeof data === 'object' ? obj(data) : props;
  const code = typeof data === 'string' ? data : typeof pair.before === 'string' || typeof pair.after === 'string'
    ? [...string(pair.before).split('\n').map(line => `- ${line}`), ...string(pair.after).split('\n').map(line => `+ ${line}`)].join('\n')
    : string(pair.diff, string(pair.content, string(props.diff, string(props.content))));
  return <pre className="diff">{splitDiffLines(code).map((line, index) => <span key={index} className={artifactDiffClass[line.kind]}>{line.text || ' '}</span>)}</pre>;
}
function Document({ element: { props }, children }: ComponentRenderProps) { const data = useData(props); const text=typeof props.text==='string'?props.text:typeof data==='string'?data:undefined;const path = typeof props.resourcePath === 'string' ? '?' + new URLSearchParams({ path: props.resourcePath }) : '';if(props.presentation==='window')return <WindowDocument props={props} text={text}/>; return <section className={`document${props.download ? ' document-download' : ''}`}><div className="document-heading"><FileText size={16} />{string(props.title, 'Document')}</div>{props.text || props.content || typeof data === 'string' ? <Markdown text={string(props.text, string(props.content, string(data)))} /> : null}{children}{typeof props.resourceId === 'string' && <a href={`/api/resources/${encodeURIComponent(props.resourceId)}/content${path}`} download={props.download === true || undefined} target={props.download ? undefined : '_blank'} rel="noreferrer">{string(props.linkLabel, props.download ? 'Download PDF' : 'Open granted document')}<ExternalLink size={12} /></a>}</section>; }
function Progress({ element: { props } }: ComponentRenderProps) { const source = useData(props); const value = Number(source ?? props.value); const max = Number(props.max) || 100; return <div className="surface-progress"><div>{string(props.label)}{Number.isFinite(value) && <span>{value} / {max}</span>}</div><progress aria-label={string(props.label, 'Progress')} value={Number.isFinite(value) ? value : undefined} max={max} /></div>; }
const timelineStatusKind:Record<string,StatusKind>={...operationStatusKind,pending:'pending',working:'running',completed:'success',success:'success',error:'error',stopped:'neutral','needs-input':'pending',awaiting_input:'pending'};
function Timeline({ element: { props } }: ComponentRenderProps) {
  const section = useContext(MigrationReviewSection), items = list(useData(props) ?? props.items);
  const timeline = <ol className="timeline">{items.map((entry, index) => {
    const item = obj(entry), status = string(item.status);
    const tone = Object.hasOwn(timelineStatusKind, status) ? timelineStatusKind[status] : 'neutral';
    return <li key={index}><span className={`timeline-dot status-${tone}`} /><div><strong>{string(item.title, string(item.label))}</strong>{item.description ? <p>{string(item.description)}</p> : null}</div><small>{string(item.time, string(item.status))}</small></li>;
  })}</ol>;
  return section === 'evidence' && items.length > 0 ? <div className="migration-events"><h3>Recorded events</h3>{timeline}</div> : timeline;
}
function Evidence({ element: { props } }: ComponentRenderProps) { const data = useData(props); const href = string(props.href); return <div className="evidence"><Check size={14} /><div>{string(props.label, string(props.title, 'Evidence'))}{props.source ? <small>{string(props.source)}</small> : null}{data !== undefined && <pre>{display(data)}</pre>}</div>{/^https?:\/\//.test(href) && <a aria-label="Open evidence source" href={href} target="_blank" rel="noreferrer"><ExternalLink size={14} /></a>}</div>; }
function Notice({ element: { props }, children }: ComponentRenderProps) { return <div className={`notice tone-${string(props.tone)}`}><AlertTriangle size={15} /><div>{props.title ? <strong>{string(props.title)}</strong> : null}{props.text ? <p>{string(props.text)}</p> : null}{children}</div></div>; }
function Tabs({ element, children, bindings }: ComponentRenderProps) {
  const { props } = element, elements = useContext(ArtifactElements);
  const workflowTabs = useContext(WorkflowInspectorTabs), section = useContext(MigrationReviewSection);
  const release = useContext(ReleaseInspectionContext);
  const recordViews = isChangedRecordTabs(element, elements);
  const [value, setValue] = useField(props, bindings), parsed = useTabState(props.statusBinding), artifactTitle = useContext(ArtifactTitle);
  const labels = list(props.labels), active = labels.includes(value) ? value : labels[0];
  const [visited, setVisited] = useState<ReadonlySet<unknown>>(() => new Set([active]));
  const tabId = useId(), currentPanel = useRef<HTMLDivElement>(null), previousView = useRef(active);
  const strip = useRef<HTMLDivElement>(null), [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const changed = previousView.current !== active;
    previousView.current = active;
    if (!changed || reducedMotion() || currentPanel.current?.closest('[data-panel-animations="false"]')) return;
    const cue = animateTask(currentPanel.current, [{ opacity: .84 }, { opacity: 1 }], 140);
    return () => cue?.cancel();
  }, [active]);
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node) return;
    const measure = () => setOverflows(node.scrollWidth > node.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    const wheel = (event: WheelEvent) => {
      if (node.scrollWidth <= node.clientWidth) return;
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientWidth : 1;
      const delta = (Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX) * scale;
      if (!delta) return;
      const max = node.scrollWidth - node.clientWidth, next = Math.max(0, Math.min(max, node.scrollLeft + delta));
      if (next !== node.scrollLeft) { node.scrollLeft = next; event.preventDefault(); }
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => { observer.disconnect(); node.removeEventListener('wheel', wheel); };
  }, [labels.length]);
  if (!visited.has(active)) setVisited(new Set(visited).add(active));
  const source = parsed.success ? parsed.data : undefined;
  const selected = source?.items.find(item => item.label === active);
  const migrationPhase = section === 'records' ? stockMigrationReviewPhase(source, labels) : undefined;
  const migrationRunning = migrationPhase === 'running';
  const stockMigrationReview = migrationPhase !== undefined;
  const redundantMigrationHeader = section === 'records' && source && !source.title && (
    (source.status === 'neutral' && source.detail === 'Inspect the proposed assignments') || migrationRunning ||
    (source.status === 'success' && source.detail === 'All supplied assignments reviewed' && labels.length > 0 &&
      labels.every(label => source.items.find(item => item.label === label)?.status === 'success'))
  );
  if (new Set(labels).size !== labels.length) return <p role="alert">This saved tab view is invalid because its labels are not unique.</p>;
  const tabList = <div ref={strip} className="surface-tabs" role="tablist" aria-label={string(props.label, 'Views')} data-overflows={overflows || undefined} data-record-views={recordViews || undefined}>{labels.map((label, i) => {
    const status = source?.items.find(item => item.label === label)?.status;
    return <button type="button" key={i} id={`${tabId}-tab-${i}`} role="tab" tabIndex={active === label ? 0 : -1} aria-selected={active === label} aria-description={stockMigrationReview ? status === 'success' ? 'Reviewed' : 'Awaiting review' : undefined} aria-controls={active === label || visited.has(label) ? `${tabId}-view-${i}` : undefined} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); const index = event.key === 'Home' ? 0 : event.key === 'End' ? labels.length - 1 : (i + (event.key === 'ArrowRight' ? 1 : -1) + labels.length) % labels.length; setValue(labels[index]); const next = event.currentTarget.parentElement?.children[index] as HTMLElement | undefined; next?.focus({preventScroll:true}); next?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reducedMotion() ? 'instant' : 'smooth' }); } }} onClick={() => setValue(label)}>{source && (stockMigrationReview || !recordViews || (status && status !== 'neutral')) && <span className={`task-tab-status-slot status-${status??'neutral'}`} style={{display:'inline-flex',alignItems:'center',justifyContent:'center',width:14,height:14,flex:'0 0 14px'}} aria-hidden="true">{status && status !== 'neutral' && <StatusIcon status={status} />}</span>}<span className="task-tab-label">{display(label)}</span></button>;
  })}</div>;
  return <div className={source ? 'task-tabs-operation' : undefined} data-stock-migration-review={stockMigrationReview || undefined}>
    {source && !redundantMigrationHeader && (source.title || source.detail || source.status) && <header className="task-tabs-operation-header"><div>{source.title && source.title !== artifactTitle && <strong>{source.title}</strong>}{source.detail && <span>{source.detail}</span>}</div>{source.status && <StatusIcon status={source.status} />}</header>}
    {section === 'records' ? <div className="migration-record-tabs">
      {tabList}
      {stockMigrationReview && <span className="migration-running-status" role="status">
        {migrationRunning && <><StatusIcon status="running" /><span className="sr-only">Review in progress</span></>}
      </span>}
    </div> : tabList}
    {Children.toArray(children).map((child, i) => {
      const label = labels[i];
      if (active !== label && !visited.has(label)) return null;
      const directContract = elements[element.children?.[i] ?? '']?.type === 'ApiExplorer';
      const panel = release?.view === 'tabs' ? <ReleaseInspectionContext.Provider value={release.tabIndex === i ?
        { ...release, view: 'detail', focus: active === label ? release.focus : null } :
        directContract ? { ...release, view: 'contract', focus: null } : null}>{child}</ReleaseInspectionContext.Provider> :
        workflowTabs.trace === i ? <LinkedWorkflowTrace.Provider value>{child}</LinkedWorkflowTrace.Provider> :
        workflowTabs.architecture === i ? <LinkedWorkflowArchitecture.Provider value>{child}</LinkedWorkflowArchitecture.Provider> : child;
      return <div ref={active === label ? currentPanel : undefined} role="tabpanel" id={`${tabId}-view-${i}`} aria-labelledby={`${tabId}-tab-${i}`} className="task-tab-panel" key={i} hidden={active !== label}>{panel}</div>;
    })}
    {source?.footer && <footer className="task-tabs-operation-footer"><span>{source.footer.label}</span>{' '}<div>{(selected?.code ?? source.footer.code) && <code>{selected?.code ?? source.footer.code}</code>}{(selected?.detail ?? source.footer.detail) && <small>{' '}{selected?.detail ?? source.footer.detail}</small>}</div></footer>}
    {typeof props.statusBinding === 'string' && !parsed.success && <small className="muted">Operation details unavailable.</small>}
  </div>;
}
function Badge({ element: { props } }: ComponentRenderProps) { return <span className={`badge tone-${string(props.tone)}`}>{string(props.text, string(props.label))}</span>; }
const deliveryDraftChanged = 'Draft changed. Prepare again.';
function Form({ element, children }: ComponentRenderProps) {
  const { props } = element;
  const handoff = useContext(DeliveryHandoffContext);
  const deliveryFields = handoff && sameChildren(element.children, handoff.formChildren) ? handoff : null;
  const document = obj(props.documentDraft), payloadFromState = obj(props.payloadFromState);
  const prepare = deliveryFields?.prepare;
  const linkedDeliveryPrepare = Boolean(prepare && props.actionId === prepare.actionId &&
    document.dataBinding === prepare.dataBinding && document.payloadKey === prepare.payloadKey &&
    payloadFromState[prepare.payloadKey] === prepare.draftKey);
  const signing = useContext(SigningReviewContext);
  const signingReview = signing && signing.binding.actionId === props.actionId && sameChildren(element.children, signing.binding.formChildren) ? signing : null;
  const action = useTaskAction(), store = useStateStore(), artifactTitle = useContext(ArtifactTitle), composing = useRef(false), choices = useChoiceValidation();
  const documentEvidence = useDocumentEvidence(), currentDocumentEvidence = useRef(documentEvidence);
  currentDocumentEvidence.current = documentEvidence;
  const needsSignature = signingReview !== null && !committedVisualSignature(store.get(statePath(signingReview.binding.signatureStateKey)), documentEvidence);
  const form = useRef<HTMLFormElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null), deliveryFeedback = useRef<HTMLParagraphElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const deliveryPreparing = linkedDeliveryPrepare && action.busy;
  const retryDelivery = linkedDeliveryPrepare && action.error === deliveryDraftChanged;
  const hintId = useId();
  const [unmet, setUnmet] = useState('');
  const [draftError, setDraftError] = useState('');
  const mappedKeys = Object.values(payloadFromState).filter((key): key is string => typeof key === 'string');
  const syncChoices = () => { if (form.current) choices?.syncNativeParticipation(form.current); };
  useLayoutEffect(() => {
    const node = form.current;
    if (!node) return;
    const invalid = [...node.querySelectorAll<HTMLElement>(':invalid')].find(control => !control.closest('.task-choices'));
    if (!invalid) { if (unmet) setUnmet(''); return; }
    const explicit = invalid.id ? node.querySelector(`label[for="${CSS.escape(invalid.id)}"]`) : null;
    const labelText = invalid.closest('label')?.textContent?.trim() || explicit?.textContent?.trim() || invalid.getAttribute('aria-label') || 'the required field';
    const phrasing = invalid.getAttribute('type') === 'checkbox' ? `Check "${labelText}" to continue.` : `Complete "${labelText}" to continue.`;
    if (phrasing !== unmet) setUnmet(phrasing);
  });
  useLayoutEffect(() => { if (action.error && !retryDelivery || draftError) errorRef.current?.focus(); }, [action.error, draftError, retryDelivery]);
  useLayoutEffect(() => {
    if (!retryDelivery || reducedMotion()) return;
    const animation = animateTask(deliveryFeedback.current, [{ opacity: .65 }, { opacity: 1 }], 140);
    return () => animation?.cancel();
  }, [retryDelivery]);
  useLayoutEffect(() => {
    const node = form.current;
    if (!node || !action.busy) return;
    const controls = [...node.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>('input,textarea,select,button')].filter(control => control.type !== 'submit' && !control.disabled);
    for (const control of controls) control.disabled = true;
    return () => { for (const control of controls) control.disabled = false; };
  }, [action.busy]);
  useLayoutEffect(() => {
    if (action.busy || action.error) return;
    const target = restoreFocus.current, node = form.current, active = node?.ownerDocument.activeElement;
    restoreFocus.current = null;
    if (target?.isConnected && node?.contains(target) && (active === node.ownerDocument.body || active && node.contains(active))) target.focus();
  }, [action.busy, action.error]);
  const showUnmet = !needsSignature && Boolean(unmet);
  const submitLabel = needsSignature ? 'Add signature' : string(props.submitLabel, 'Submit');
  const submitDisabled = action.busy || !props.actionId || showUnmet;
  return <form ref={form} className="surface-form" aria-busy={action.busy} onCompositionStartCapture={() => { composing.current = true; }} onCompositionEndCapture={() => { composing.current = false; }} onClickCapture={syncChoices} onKeyDownCapture={event => { if (event.key === 'Enter') syncChoices(); }} onInvalidCapture={event => { if (form.current && event.target instanceof HTMLElement && event.target.closest('.task-choices')) choices?.validate({ form: form.current, mappedKeys }); }} onKeyDown={event => { if (event.key !== 'Enter') return; if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) { event.preventDefault(); return; } const target = event.target; if (!(target instanceof HTMLTextAreaElement) && !(target instanceof HTMLButtonElement)) { event.preventDefault(); event.currentTarget.requestSubmit(); } }} onSubmit={event => {
    event.preventDefault(); if (!props.actionId || composing.current || action.busy || (signingReview && !signingReview.isCurrent())) return;
    const active = event.currentTarget.ownerDocument.activeElement;
    restoreFocus.current = active instanceof HTMLElement && event.currentTarget.contains(active) ? active : null;
    if (form.current && choices && !choices.validate({ form: form.current, mappedKeys }).valid) return;
    const submitted = { ...obj(store.getSnapshot().values) };
    let preflight: ActionStatePreflight | undefined;
    if (signingReview) {
      const {signatureStateKey, confirmationStateKey} = signingReview.binding;
      const mark = committedVisualSignature(submitted[signatureStateKey], currentDocumentEvidence.current);
      if (!mark) { signingReview.openSignature(); return; }
      if (submitted[confirmationStateKey] !== true) return;
      const markIdentity = JSON.stringify(mark);
      preflight = values => {
        const current = obj(values);
        if (current[confirmationStateKey] !== true || JSON.stringify(committedVisualSignature(current[signatureStateKey], currentDocumentEvidence.current)) !== markIdentity) {
          throw new Error('The signature or review changed. Review the current details and try again.');
        }
      };
    }
    setDraftError('');
    const payload = mapActionPayload(props, submitted);
    const { dataBinding, payloadKey } = document;
    if (typeof dataBinding === 'string' && typeof payloadKey === 'string') {
      const resolveDocument = (saved: unknown) => documentDraftForSubmission(dataBinding, store.get(inputPath(dataBinding)), saved);
      try {
        const prepared = resolveDocument(payload[payloadKey]);
        payload[payloadKey] = prepared;
        const draftKey = payloadFromState[payloadKey];
        if (linkedDeliveryPrepare && typeof draftKey === 'string') {
          const validatePriorState = preflight;
          // Compare the command representation, including retained provenance.
          const wireDocument = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
          const expectedDocument = wireDocument(prepared);
          preflight = values => {
            validatePriorState?.(values);
            try {
              const latest = resolveDocument(obj(values)[draftKey]);
              if (sameJsonValue(wireDocument(latest), expectedDocument)) return;
            } catch {
              // The bound document may have become unavailable during the save.
            }
            throw new Error(deliveryDraftChanged);
          };
        }
      } catch (error) {
        setDraftError(error instanceof Error ? error.message : 'The handoff document is unavailable.');
        return;
      }
    }
    void action.run(string(props.actionId), payload, preflight).then(accepted => {
      if (accepted) for (const key of list(props.clearOnSuccess)) if (typeof key === 'string' && store.get(statePath(key)) === submitted[key]) store.set(statePath(key), '');
    });
  }}>
    {props.title && props.title !== artifactTitle ? <h3>{string(props.title)}</h3> : null}
    <FormBusy.Provider value={action.busy}><DeliveryFieldsContext value={deliveryFields}>{children}</DeliveryFieldsContext></FormBusy.Provider>
    {(!retryDelivery && action.error || draftError) && <p ref={errorRef} className="error-text" role="alert" tabIndex={-1}>{action.error || draftError}</p>}
    <button type={needsSignature ? "button" : "submit"} className="primary" data-signature-needed={needsSignature || undefined}
      title={submitLabel} data-delivery-preparing={deliveryPreparing || undefined} disabled={submitDisabled && !deliveryPreparing}
      aria-disabled={submitDisabled} aria-describedby={showUnmet ? hintId : undefined} onClick={needsSignature ? signingReview?.openSignature : undefined}>
      {action.busy && <LoaderCircle className="form-submit-spinner ui-spinner" size={14} aria-hidden="true" />}
      <span className="form-submit-label">{action.busy ? (deliveryPreparing ? 'Preparing…' : 'Saving…') : submitLabel}</span>
      <CornerDownLeft className="form-submit-icon" size={15} aria-hidden="true" />
    </button>
    {linkedDeliveryPrepare && <p ref={deliveryFeedback} className={retryDelivery ? "delivery-prepare-feedback" : "sr-only"} role="status">{retryDelivery ? deliveryDraftChanged : ""}</p>}
    {showUnmet && !action.busy && <span id={hintId} className="form-submit-hint">{unmet}</span>}
  </form>;
}
function readMigrationSummary(text: string) {
  const match = /^\*\*((0|[1-9]\d{0,15}) workspace records)\*\* · \*\*(?:(0|[1-9]\d{0,15}) of )?([1-9]\d{0,15}) assignments (to review|reviewed)\*\*$/.exec(text);
  if (!match || match[0] !== text) return;
  const [, workspaceLabel, workspaces, reviewed, total, wording] = match;
  if (!workspaceLabel || !total || (reviewed === undefined) !== (wording === 'to review') ||
    ![workspaces, total, reviewed ?? '0'].every(value => Number.isSafeInteger(Number(value)))) return;
  return { workspaceLabel, workspaces: Number(workspaces), total, reviewed: reviewed ?? null };
}

function MigrationSummary({ text, review }: { text: string; review: CompactMigrationReview }) {
  const { phase, confirmed } = useMigrationReview(review);
  const parsed = readMigrationSummary(text);
  // The authored line supplies every displayed number. Record counts corroborate
  // this review phase and include workspace records alongside assignments.
  const tracker = parsed && confirmed && parsed.workspaces === confirmed.workspaces &&
    Number(parsed.total) === confirmed.assignments && confirmed.totalRows === confirmed.workspaces + confirmed.assignments &&
    (parsed.reviewed === null ? phase === 'neutral' : phase !== 'neutral' && Number(parsed.reviewed) === confirmed.reviewedAssignments)
    ? parsed : undefined;
  const { workspaceLabel, total, reviewed } = tracker ?? {};
  const previous = useRef({ workspaceLabel, total, reviewed }), numeral = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = { workspaceLabel, total, reviewed };
    if (!reviewed || prior.workspaceLabel !== workspaceLabel || prior.total !== total ||
      (prior.reviewed ?? '0') === reviewed || numeral.current?.closest('[data-panel-animations="false"]')) return;
    const cue = animateTask(numeral.current, [{ opacity: .86 }, { opacity: 1 }], 140);
    return () => cue?.cancel();
  }, [workspaceLabel, total, reviewed]);

  return <Markdown text={text} animate={!tracker}>{tracker && <p key="0">
    <strong>{tracker.workspaceLabel}</strong>{' · '}
    <strong>{tracker.reviewed === null ? `${tracker.total} assignments to review` : <>
      <span ref={numeral} data-migration-assignment-count="">{tracker.reviewed}</span>{` of ${tracker.total} assignments reviewed`}
    </>}</strong>
  </p>}</Markdown>;
}

function BoundMarkdown({ element: { props } }: ComponentRenderProps) {
  const data = useData(props), review = useContext(MigrationSummarySource);
  const text = string(props.text, string(data));
  return review ? <MigrationSummary text={text} review={review} /> : <Markdown text={text} animate />;
}
function Metric({ element: { props } }: ComponentRenderProps) {
  const data = useData(props), value = data ?? props.value, omitTotal = useContext(OmitMigrationTotal);
  if (omitTotal) return null;
  return <div className="surface-metric"><span className="muted">{string(props.label)}</span><strong>{typeof value === 'number' ? value.toLocaleString(undefined, { maximumSignificantDigits: 21 }) : display(value)}{props.unit ? ` ${string(props.unit)}` : ''}</strong></div>;
}
function EvidenceList({ element: { props } }: ComponentRenderProps) { const rows = list(useData(props)); return <section>{props.title ? <h3>{string(props.title)}</h3> : null}<ul className="evidence-list">{rows.map((row, i) => { const item = obj(row); return <li key={i}><Check size={13} /><div>{typeof row === 'string' ? row : string(item.label, string(item.title, string(item.text, display(row))))}{item.source ? <small>{display(item.source)}</small> : null}</div></li>; })}</ul></section>; }
function Image({ element: { props } }: ComponentRenderProps) { if (typeof props.resourceId === 'string') return <ArtifactImage key={props.resourceId} resourceId={props.resourceId} alt={string(props.alt)} />; const src = /^https?:\/\//.test(string(props.src)) ? string(props.src) : undefined; return src ? <img className="surface-image" src={src} alt={string(props.alt)} loading="lazy" referrerPolicy="no-referrer" /> : <p className="muted">No granted image is available.</p>; }
function Link({ element: { props } }: ComponentRenderProps) { return /^https?:\/\//.test(string(props.href)) ? <a href={string(props.href)} target="_blank" rel="noreferrer">{string(props.label, string(props.href))}<ExternalLink size={12} /></a> : <span>{string(props.label)}</span>; }

export const registry: ComponentRegistry = {
  ...SOFTWARE_REGISTRY,
  ...IMAGE_COMPARE_REGISTRY,
  ...EVERYDAY_REGISTRY,
  ...INTERACTION_REGISTRY,
  ...EXPLORATION_REGISTRY,
  ...WORK_OBJECT_REGISTRY,
  ChoiceList, Steps, RelationshipGraph, Status, MapView,
  DocumentPreview: ({ element: { props } }) => <Suspense fallback={<div className="document-preview muted" data-preview-state="loading" role="status">Loading document preview…</div>}><DocumentPreview {...props as DocumentPreviewProps} /></Suspense>,
  SignaturePad: ({ element: { props } }) => <Suspense fallback={<SignatureLoading {...props as SignaturePadProps}/>}><SignaturePad {...props as SignaturePadProps} /></Suspense>,
  Stack: Layout, Row: props => <Layout {...props} element={{ ...props.element, props: { ...props.element.props, direction: 'row' } }} />, Grid: Layout, Split, Columns: Layout, Section: Panel, Card: Panel, Panel,
  Text, Heading, Markdown: BoundMarkdown, Metric, EvidenceList, Image,
  Input, Textarea: props => <Input {...props} element={{ ...props.element, props: { ...props.element.props, multiline: true } }} />, TextArea: props => <Input {...props} element={{ ...props.element, props: { ...props.element.props, multiline: true } }} />,
  Checkbox, Toggle: Checkbox, Select, Button, Form, Disclosure, Accordion: Disclosure, Tabs, Table, DataTable: Table, Chart, BarChart: Chart, Tree, FileTree: Tree, Document, Code, CodeBlock: Code, Diff, Progress, Timeline, Evidence, Notice, Alert: Notice, Badge, Link,
  Divider: () => <hr />, Spacer: () => <div className="surface-spacer" />,
};

export function Unsupported({ element }: ComponentRenderProps) { return <p className="notice">The component “{element.type}” is unavailable in this catalog.</p>; }
export function schemaDefaults(schema: Record<string, unknown>): unknown {
  if (Object.hasOwn(schema, 'default')) return structuredClone(schema.default);
  if (schema.type === 'boolean') return false;
  if (schema.type === 'array') return [];
  if (schema.type === 'object' || schema.properties) return Object.fromEntries(Object.entries(obj(schema.properties)).map(([name, field]) => {
    const definition = obj(field);
    const optionalContainer = !list(schema.required).includes(name) && (definition.type === 'object' || definition.properties || definition.type === 'array');
    return [name, optionalContainer && !Object.hasOwn(definition, 'default') ? undefined : schemaDefaults(definition)];
  }).filter(([, value]) => value !== undefined));
  return undefined;
}
export function SchemaFields({ schema, value, onChange }: { schema: Record<string, unknown>; value: Record<string, unknown>; onChange: (value: Record<string, unknown>) => void }) {
  const properties = obj(schema.properties);
  const required = list(schema.required);
  return <div className="schema-fields">{Object.entries(properties).map(([name, definition]) => <SchemaValue key={name} schema={obj(definition)} label={string(obj(definition).title, name)} value={value[name]} required={required.includes(name)} onChange={item => { const next = { ...value, [name]: item }; if (item === undefined) delete next[name]; onChange(next); }} />)}</div>;
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => sameJsonValue(value, right[index]));
  const a = left as Record<string, unknown>, b = right as Record<string, unknown>, keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameJsonValue(a[key], b[key]));
}
function SchemaValue({ schema, label, value, required, onChange }: { schema: Record<string, unknown>; label: string; value: unknown; required: boolean; onChange: (value: unknown) => void }) {
  const id = useId(), helpId = id + "-help";
  const omittedDraft = useRef<unknown>(undefined);
  if (value !== undefined) omittedDraft.current = value;
  if (Array.isArray(schema.enum)) {
    const options = schema.enum, selected = value === undefined ? -1 : options.findIndex(item => sameJsonValue(item, value));
    return <label className="field">{label}<ShellSelect aria-label={label} required={required} value={value === undefined ? '' : String(selected)} onValueChange={index => onChange(index === '' ? undefined : options[Number(index)])} options={[{value: '', label: 'Choose…'}, ...options.map((option, index) => ({value: String(index), label: display(option)}))]}/></label>;
  }
  if (schema.type === 'object' || schema.properties || schema.type === 'array') {
    const present = required || value !== undefined;
    const values = list(value ?? omittedDraft.current), itemSchema = obj(schema.items);
    return <fieldset className="schema-fields"><legend>{label}</legend>{!required && <label className="check-field"><input type="checkbox" checked={present} onChange={event => onChange(event.target.checked ? omittedDraft.current ?? schemaDefaults(schema) : undefined)} />Include {label}</label>}<fieldset className={present ? "schema-fields" : undefined} hidden={!present} disabled={!present}>{schema.type === 'array' ? <>{values.map((item, index) => <div key={index}><SchemaValue schema={itemSchema} label={`${label} ${index + 1}`} value={item} required onChange={next => onChange(values.map((value, position) => position === index ? next : value))} /><button type="button" className="quiet" onClick={() => onChange(values.filter((_, position) => position !== index))}>Remove {label} {index + 1}</button></div>)}<button type="button" className="secondary" disabled={typeof schema.maxItems === 'number' && values.length >= schema.maxItems} onClick={() => onChange([...values, schemaDefaults(itemSchema) ?? ''])}>Add {label}</button></> : <SchemaFields schema={schema} value={obj(value ?? omittedDraft.current)} onChange={onChange} />}</fieldset></fieldset>;
  }
  if (schema.type === 'boolean') return <label className="check-field"><input type="checkbox" checked={value === true} onChange={event => onChange(event.target.checked)} />{label}</label>;
  const numeric = schema.type === 'number' || schema.type === 'integer';
  const minimum = schema.type === 'string' && typeof schema.minLength === 'number' && Number.isSafeInteger(schema.minLength) && schema.minLength > 0 ? schema.minLength : undefined;
  const help = [string(schema.description), minimum === undefined ? '' : `Enter at least ${minimum} ${minimum === 1 ? 'character' : 'characters'}.`].filter(Boolean);
  return <div className="field"><label htmlFor={id}>{label}</label><input id={id} aria-describedby={help.length ? helpId : undefined} type={numeric ? 'number' : schema.format === 'email' ? 'email' : 'text'} step={schema.type === 'integer' ? 1 : 'any'} min={typeof schema.minimum === 'number' ? schema.minimum : undefined} max={typeof schema.maximum === 'number' ? schema.maximum : undefined} required={required} value={value == null ? '' : String(value)} onChange={event => onChange(numeric && event.target.value !== '' ? Number(event.target.value) : event.target.value)} />{help.length ? <small id={helpId} className="muted">{help.join(' ')}</small> : null}</div>;
}
