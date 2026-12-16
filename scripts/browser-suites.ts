import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));

export type BrowserSuiteLane='gate'|'scheduled'|'unsupported';
export interface BrowserSuite { name:string; config:string; specs:string[]; project?:string; env?:Record<string,string>; lane?:BrowserSuiteLane; unsupported?:{owner:string;rationale:string} }

export const rootBrowserSpecs = [
  'operation-execution-advice.spec.ts',
  'artifact-acknowledgment.spec.ts', 'clarity-data-work.spec.ts', 'dark-default.spec.ts',
  'integration-secret-references.spec.ts',
  'document-window.spec.ts', 'host-loop.spec.ts', 'background-work-host.spec.ts', 'journal-reload.spec.ts',
  'map-theme.spec.ts', 'migration-redesign.spec.ts', 'operational-motion.spec.ts', 'overnight-shell.spec.ts',
  'plan-timeline.spec.ts', 'review-capture-theme.spec.ts', 'shell-micro-motion.spec.ts',
  'signing-motion.spec.ts', 'skills.spec.ts', 'thread-export.spec.ts', 'tool-effect-details.spec.ts', 'tool-effects-host.spec.ts', 'project-trust-review.spec.ts',
];

// Lane assignment is mandatory classification (#3703): suites default to the
// repeatable scheduled lane, the required-merge-check gate lane is explicit,
// and unsupported lanes must name their owner and rationale. A newly added
// suite can never remain unassigned because the default is itself a lane.
const suite = (name:string, specs=[`${name}.spec.ts`], options:Partial<BrowserSuite>={}):BrowserSuite =>
  ({lane:'scheduled', name, config:`tests/e2e/${name}.playwright.config.ts`, specs, ...options});

/** Deterministic shard slice over lane suites, sorted by name so membership
 * does not depend on authoring order. Shards are disjoint and their union is
 * the full lane. */
export function shardBrowserSuites(suites:BrowserSuite[], shard:number, shards:number):BrowserSuite[] {
  if(!Number.isInteger(shard)||!Number.isInteger(shards)||shard<1||shard>shards)throw Error('Browser shard must be an integer within the shard count.');
  const sorted=[...suites].sort((a,b)=>a.name.localeCompare(b.name));
  return sorted.filter((_,index)=>index%shards===shard-1);
}

// Assign each spec once. Named configurations retain their fixture roots, browser
// channels and timeouts; their overlapping caller projects run in their full suites.
export const browserSuites:BrowserSuite[] = [
  // Run the functional latency pipeline before composite browser suites
  // accumulate artifact IO. Wall-clock p95 budgets are performance
  // qualification, not correctness (#3764): they moved to the scheduled
  // latency-performance lane so shared-runner load cannot fail a functional
  // merge; the gate spec keeps completion and ordering assertions only.
  {name:'latency', config:'tests/e2e/latency.playwright.config.ts', specs:['latency.spec.ts'], lane:'gate'},
  {name:'latency-performance', config:'tests/e2e/latency-performance.playwright.config.ts', specs:['latency-performance.spec.ts'], lane:'scheduled'},
  {name:'root', config:'playwright.config.ts', specs:rootBrowserSpecs, lane:'gate'},
  suite('workbench'),
  suite('workbench-app'),
  suite('agents-workspace', ['agents-workspace.spec.ts', 'agents-workspace-evidence.spec.ts'], {env:{AGENTSUI_APP_CANDIDATE:'1'}}),
  suite('artifact-settle', ['artifact-settle.spec.ts']),
  suite('browser-find'),
  suite('browser-action', ['browser-action.spec.ts', 'browser-bookmarks.spec.ts']),
  suite('background-work'),
  suite('compact-model-picker', ['compact-model-picker.spec.ts', 'model-composer-refinement.spec.ts', 'subscription-accounts.spec.ts', 'project-model-defaults.spec.ts']),
  suite('prompt-snippets', ['prompt-snippets.spec.ts']),
  suite('ui-shell-core-interaction',['ui-shell-controls.spec.ts','ui-shell-overlays.spec.ts']),
  suite('ui-shell-core-pickers',['project-picker.spec.ts','saved-layout-chooser.spec.ts']),  suite('dependency-check'),
  suite('file-checkpoints'),
  suite('m08-restore', ['m08-restore-ui.spec.ts', 'm08-pr-checks.spec.ts', 'ci-failure-panel.spec.ts','ci-fix.spec.ts','secret-check.spec.ts']),
  suite('files-reading', undefined, {project:'files-reading'}),
  suite('file-references'),
  suite('project-files-image'),
  suite('file-policy-mentions'),
	suite('settings-file-policy'),
  suite('files-editing'),
  suite('generated-selects', ['generated-selects.spec.ts', 'inline-diagrams.spec.ts', 'work-objects.spec.ts'], {project:'generated-controls'}),
  suite('graph-popovers'),
  suite('inbox-controls', undefined, {lane:'gate'}),
  suite('memory-recovery', undefined, {env:{GEN_MEMORY_MODE:''}}),
  suite('redundant-ui'),
  suite('saved-drafts'),
  suite('scoped-conversation'),
  suite('hook-settings'),
  suite('hook-activity'),
  suite('prompt-history'),
  suite('settings-leaf-selects', ['appearance-theme.spec.ts', 'settings-controls.spec.ts', 'settings-leaf-selects.spec.ts', 'settings-loading.spec.ts', 'settings-power.spec.ts', 'settings-search-targeting.spec.ts']),
  suite('settings-appearance-guard'),
  suite('settings-fontsize'),
  suite('settings-transfer'),
  suite('sidebar-collapse', ['sidebar-collapse.spec.ts']),
  suite('sidebar-shared-menu', ['sidebar-compact.spec.ts', 'sidebar-shared-menu.spec.ts'], {project:'sidebar-menu'}),
  suite('terminal-excerpts'),
  suite('terminal-read'),
  suite('tool-programs'),
  suite('thread-hover'),
  suite('thread-move', ['thread-move.spec.ts']),
  suite('thread-switching', ['thread-switching.spec.ts']),
  suite('usage-app-integration', ['mobile-navigation.spec.ts', 'shell-error-ownership.spec.ts', 'workspace-notifications.spec.ts', 'usage-app-integration.spec.ts']),
  suite('usage-dialog'),
  suite('workspace-host'),
  suite('visual-matrix'),
  suite('memory-recovery-app', undefined, {config:'tests/e2e/memory-recovery.playwright.config.ts', env:{GEN_MEMORY_MODE:'app'}}),
  suite('memory-recovery-journal', undefined, {config:'tests/e2e/memory-recovery.playwright.config.ts', env:{GEN_MEMORY_MODE:'journal'}}),
  suite('frontend-refinement', ['artifact-style.spec.ts', 'canvas-clarity.spec.ts', 'composer-app-refinement.spec.ts', 'context-compact.spec.ts', 'document-smoothness.spec.ts', 'drag-detach.spec.ts', 'floating-windows.spec.ts', 'free-floating.spec.ts', 'frontend-refinement.spec.ts', 'no-detach-canvas.spec.ts', 'reserved-rail.spec.ts', 'right-tools.spec.ts'], {lane:'gate'}),
  suite('conversation-find', ['conversation-find.spec.ts', 'message-day-headers.spec.ts']),
  suite('conversation-scroll'),
  suite('micro-motion', ['composer-image-paste.spec.ts', 'composer-integration.spec.ts', 'composer-motion.spec.ts', 'markdown-math-leaf.spec.ts', 'markdown.spec.ts', 'micro-motion.spec.ts', 'proactive-copy.spec.ts', 'progressive-fidelity.spec.ts', 'shared-motion.spec.ts', 'shared-smoothness.spec.ts']),
  suite('motion-tokens', ['document-pair-layout.spec.ts', 'motion-tokens.spec.ts']),
  suite('changes-remote-sync'),
  suite('patch-export'),
  suite('clarity-software', ['clarity-software.spec.ts', 'software-clarity.spec.ts', 'software-development.spec.ts', 'task-software.spec.ts']),
  suite('clarity-review-parameters', ['clarity-review-parameters.spec.ts', 'interaction-tools.spec.ts', 'task-reviewing.spec.ts']),
  suite('clarity-schedule-logs', ['clarity-schedule-logs.spec.ts', 'exploration-ui.spec.ts', 'task-scheduling.spec.ts']),
  // The app-core groups sort adjacently, so round-robin shard assignment separates
  // them; their lexicographic order places lighter groups where the ui-shell pairs land.
  suite('app-core-flow',['plan-presentation.spec.ts','history-menu.spec.ts','resume-interruption.spec.ts','network-proxy-settings.spec.ts']),
  suite('app-core-media',['graph-fidelity.spec.ts','signing-fidelity.spec.ts','planning-ui.spec.ts','operational-smoothness.spec.ts','image-compare.spec.ts','t3-centered.spec.ts']),
  suite('app-core-shell',['frontend.spec.ts']),
  suite('app-core-tasks',['document-preview.spec.ts','everyday-ui.spec.ts','task-interface.spec.ts','delivery-handoff-placement.spec.ts','task-layout-clarity.spec.ts']),
  suite('model-picker', ['composer-reference.spec.ts', 'model-picker.spec.ts']),
  suite('workspace', ['workspace-components.spec.ts', 'workspace-ui.spec.ts', 'code-intelligence.spec.ts']),
  suite('pasted-text'),
  suite('chart-coordinates'),
  suite('compact-settings'),
  suite('compact-tools-cleanup'),
  suite('composer-commands'),
  suite('composer-prediction'),
  suite('composer-spellcheck'),
  suite('composer-press', ['composer-press.spec.ts']),
  suite('connect-project'),
  suite('context-connections'),
  suite('desktop-surfaces', ['desktop-surfaces.spec.ts', 'quick-ask.spec.ts']),
  suite('inline-surfaces'),
  suite('native-browser-bounds'),
  suite('personal-instructions'),
  suite('project-app-integration', ['project-app-integration.spec.mjs']),
  suite('publish-thread'),
  suite('project-search'),
  suite('project-memory', undefined, {lane:'gate'}),
  suite('project-memory-host', undefined, {lane:'gate'}),
  suite('composer-model-catalog'),
  suite('wo5-app-integration'),
  suite('runtime-presentation'),
  suite('turn-duration'),
  suite('shared-panels'),
  suite('short-tool-overflow'),
  suite('workspace-panel-focus'),
  suite('side-chat'),
  suite('chat-view-modes', ['chat-view-modes.spec.ts','chat-view-escape.spec.ts','chat-view-layer.spec.ts']),
  suite('snapshot-performance'),
  suite('summary-dock'),
  suite('tabs-identity'),
  suite('table-controls'),
  suite('task-design'),
  suite('usage-context', undefined, {lane:'gate'}),
  suite('wo8'),
  suite('verification-host', undefined, {lane:'gate'}),
];

export function validateBrowserSuites(specs:string[], suites=browserSuites):void {
  const assigned=suites.flatMap(value=>value.specs), counts=new Map<string,number>();
  for(const spec of assigned)counts.set(spec,(counts.get(spec)??0)+1);
  const duplicates=[...counts].filter(([,count])=>count!==1).map(([spec])=>spec);
  const missing=specs.filter(spec=>!counts.has(spec)), unknown=assigned.filter(spec=>!specs.includes(spec));
  if(new Set(suites.map(value=>value.name)).size!==suites.length)throw Error('Duplicate browser suite name.');
  for(const value of suites){
    if(value.lane!=='gate'&&value.lane!=='scheduled'&&value.lane!=='unsupported')throw Error(`Browser suite ${value.name} has no lane classification.`);
    if(value.lane==='unsupported'&&(!value.unsupported?.owner||!value.unsupported?.rationale))throw Error(`Browser suite ${value.name} is unsupported without an owner and rationale.`);
  }
  if(duplicates.length||missing.length||unknown.length)throw Error(`Browser spec coverage: missing [${missing.join(', ')}]; duplicate [${duplicates.join(', ')}]; unknown [${unknown.join(', ')}].`);
  // Every fixture must own its loopback port exclusively: a shared claim lets a
  // lingering or foreign server answer a later suite's probes, so the runner
  // fails fast here rather than testing an unintended host. A suite's
  // globalSetup can own a port its config never names (e.g. a vite server it
  // builds itself), so setup files are scanned for `port:` claims as well.
  const claims=new Map<string,string>();
  for(const config of new Set(suites.map(value=>value.config))){
    const text=readFileSync(resolve(repoRoot,config),'utf8');
    const scan=(source:string,pattern:RegExp)=>{
      for(const match of source.matchAll(pattern)){
        const port=match[1]!,claimed=claims.get(port);
        if(claimed&&claimed!==config)throw Error(`Browser fixture port ${port} is claimed by both ${claimed} and ${config}.`);
        claims.set(port,config);
      }
    };
    scan(text,/(?:baseURL|url)\s*:\s*[^,}]*?127\.0\.0\.1:(\d+)/g);
    const setup=text.match(/globalSetup\s*:\s*['"](\.\/[^'"]+)['"]/);
    if(setup)scan(readFileSync(resolve(repoRoot,config,'..',setup[1]!),'utf8'),/\bport\s*:\s*(\d+)/g);
  }
}
