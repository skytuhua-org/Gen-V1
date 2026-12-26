import type { SurfaceSpec, ElementSpec } from '../packages/contracts/index.ts';
import { CAPABILITIES, validateSurface } from '../packages/ui-catalog/index.ts';
import type {ComparisonData} from '../packages/ui-catalog/everyday.ts';
export const REVIEW_PROVENANCE = 'Illustrative local UI review fixture. External GitHub, CI, Supabase, email and phone effects are simulated.';
const node = (type: string, props: Record<string, unknown>, children?: string[]): ElementSpec => ({ type, props, ...(children ? { children } : {}) });
export const EVERYDAY_REVIEW_DATA:{Comparison:ComparisonData}={
  Comparison:{title:'Choose a project plan',source:'Bundled illustrative plan terms. Selection saves a preference; it does not purchase or activate a service.',criteria:[{id:'price',label:'Monthly price',unit:'USD'},{id:'projects',label:'Projects'},{id:'members',label:'Members'},{id:'exports',label:'Exports'},{id:'support',label:'Support'}],options:[
    {id:'starter',label:'Starter',summary:'For a personal project',values:{price:0,projects:2,members:1,exports:true,support:'Community'}},
    {id:'studio',label:'Studio',summary:'For a small working team',values:{price:18,projects:12,members:5,exports:true,support:'Email'}},
    {id:'team',label:'Team',summary:'For several active projects',values:{price:42,projects:40,members:15,exports:true,support:'Priority'}},
  ]},
};

export function migrationSpec(): SurfaceSpec {
  return { root: 'root', elements: {
    root: node('Stack', { gap: 'sm' }, ['outcome', 'tables', 'sqlDetails']),
    outcome: node('Markdown', { dataBinding: 'migrationSummary' }),
    tables: node('Tabs', { stateKey: 'table', labels: ['workspaces', 'users', 'projects', 'messages'], statusBinding: 'migrationTabs' }, ['workspaces', 'users', 'projects', 'messages']),
    ...Object.fromEntries(['workspaces', 'users', 'projects', 'messages'].map(table => [table, node('Table', { rowsBinding: table, changesBinding: table + 'Changes', rowKey: 'id', columns: [{ key: 'id', label: 'id' }, { key: 'name', label: table === 'messages' ? 'message' : 'name' }, ...(table === 'workspaces' ? [] : [{ key: 'workspace', label: 'workspace_id' }])] })])),
    sqlDetails: node('Disclosure', { title: 'SQL and approval details', stateKey: 'migrationSqlOpen' }, ['sql']),
    sql: node('Code', { dataBinding: 'migrationSql', language: 'sql' }),
  } };
}
export function faqSpec(questions: { id: string; title: string; parent?: string }[]): SurfaceSpec {
  const roots = questions.filter(q => !q.parent).map(q => q.id);
  return { root: 'root', elements: {
    root: node('Stack', { gap: 'md' }, ['history']), history: node('Stack', { gap: 'sm', label: 'Question history' }, roots),
    ...Object.fromEntries(questions.map(q => [q.id, node('Disclosure', { title: q.title, stateKey: q.id + 'Open', dataBinding: q.id, onOpenActionId: 'answer', payload: { questionId: q.id } }, questions.filter(child => child.parent === q.id).map(child => child.id))])),
  } };
}
export function catalogSpec(pdfId: string, pngId: string): SurfaceSpec {
  const spec: SurfaceSpec = { root: 'catalog', elements: {
    catalog: node('Tabs', { labels: ['Controls', 'Data & visuals', 'Documents', 'Content', 'Development','Everyday','Work objects'], stateKey: 'catalogTab' }, ['controls', 'data', 'documents', 'content','development','everyday','workObjects']),
    controls: node('Grid', { columns: 2, gap: 'lg' }, ['controlPanel', 'stepPanel']),
    controlPanel: node('Panel', { title: 'Delivery' }, ['choice', 'input', 'select', 'toggle', 'form']),
    choice: node('ChoiceList', { stateKey: 'delivery', label: 'Delivery options', options: [{ value: 'download', label: 'Download', detail: 'Local' }, { value: 'review', label: 'Review', detail: 'In conversation' }] }),
    input: node('Input', { stateKey: 'note', label: 'Review note', placeholder: 'Add a note' }),
    select: node('Select', { stateKey: 'density', label: 'Density', options: [{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }] }),
    toggle: node('Toggle', { stateKey: 'enabled', label: 'Keep selection on reload' }),
    form: node('Form', { actionId: 'inspect', submitLabel: 'Save choice', payloadFromState: { delivery: 'delivery', note: 'note' } }),
    stepPanel: node('Steps', { stateKey: 'catalogStep', steps: [{ key: 'one', label: 'Inspect' }, { key: 'two', label: 'Continue' }] }, ['stepOne', 'stepTwo']),
    stepOne: node('Text', { text: 'Review your delivery note before continuing.' }), stepTwo: node('Button', { label: 'Continue review', actionId: 'inspect', tone: 'primary' }),
    data: node('Stack', { gap: 'lg' }, ['metrics', 'table', 'chart', 'timeline', 'tree', 'image']),
    metrics: node('Split', { ratio: .5 }, ['metric', 'progress']), metric: node('Metric', { label: 'Records', dataBinding: 'count' }), progress: node('Progress', { label: 'Reviewed records', dataBinding: 'progress', max: 12 }),
    table: node('Table', { rowsBinding: 'rows', stateKey: 'selectedRows', rowKey: 'id', columns: [{ key: 'name', label: 'Name' }, { key: 'value', label: 'Count' }] }),
    chart: node('Chart', { title: 'Supplied counts', rowsBinding: 'rows', kind: 'bar', xKey: 'name', yKey: 'value' }),
    timeline: node('Timeline', { rowsBinding: 'events' }), tree: node('Tree', { rowsBinding: 'tree' }), image: node('Image', { resourceId: pngId, alt: 'Locally generated color study' }),
    documents: node('Stack', { gap: 'lg' }, ['document', 'code', 'diff', 'unifiedDiff']),
    document: node('Document', { title: 'Delivery brief', resourceId: pdfId, download: true, text: 'Confirm the delivery method and keep the original source attached.' }),
    code: node('Code', { code: 'const result = await inspect(source);', language: 'typescript' }), diff: node('Diff', { before: 'const value = 1;', after: 'const value = 2;' }),
    unifiedDiff: node('Diff', { diff: ['--- a/value.ts', '+++ b/value.ts', '@@ -1 +1 @@', '-export const value = 1;', '+export const value = 2;', '--- /dev/null', '+++ b/README.md', '@@ -0,0 +1 @@', '+This is a synthetic review example.'].join('\n') }),
    content: node('Stack', { gap: 'md' }, ['status', 'text', 'markdown', 'disclosure']), status: node('Status', { dataBinding: 'operation' }), text: node('Text', { text: 'Three groups are ready to review.' }),
    markdown: node('Markdown', { text: '**Evidence:** 8 items. **Review:** 5 items.' }),
    disclosure: node('Disclosure', { title: 'What is included?', stateKey: 'detailOpen', text: 'Evidence: 8 items. Review: 5 items. Outcomes: 12 items.' }),
    development:node('Stack',{gap:'lg'},['diagnostics','pipeline','comparison']),
    diagnostics:node('Diagnostics',{dataBinding:'diagnostics',stateKey:'selectedFailure'}),
    pipeline:node('Pipeline',{dataBinding:'pipeline',stateKey:'selectedStage'}),
    comparison:node('ImageCompare',{beforeResourceId:pngId,afterResourceId:pngId,stateKey:'catalogImageComparison'}),
    everyday:node('Stack',{gap:'lg'},['planComparison']),
    planComparison:node('Comparison',{dataBinding:'choices',stateKey:'planChoice',actionId:'inspect',actionLabel:'Save selected plan'}),
    workObjects: node('Tabs', { labels: ['Architecture', 'Trace'], stateKey: 'workObjectTab' }, ['architectureCanvas', 'traceWaterfall']),
    architectureCanvas: node('ArchitectureCanvas', { dataBinding: 'workArchitecture', stateKey: 'workArchitectureView', actionId: 'inspect' }),
    traceWaterfall: node('TraceWaterfall', { dataBinding: 'workTrace', stateKey: 'workTraceView', actionId: 'inspect' }),
  } };
  return spec;
}
export function assertCatalogCoverage(spec: SurfaceSpec): string[] {
  validateSurface(spec); const covered = new Set(Object.values(spec.elements).map(element => element.type));
  const missing = CAPABILITIES.filter(capability => !covered.has(capability.name)).map(capability => capability.name);
  if (missing.length) throw new Error('Unrecorded catalog capabilities: ' + missing.join(', '));
  return [...covered].sort();
}
