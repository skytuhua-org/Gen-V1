import {readFileSync} from 'node:fs';
import {expect,it,describe} from 'vitest';

const read=(path:string)=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8');
const workbench=read('apps/web/src/SourceWorkbench.tsx');
const panelContent=read('apps/web/src/WorkbenchPanelContent.tsx');
const inputs=read('apps/web/src/WorkbenchInputsPanel.tsx');
const background=read('apps/web/src/BackgroundWork.tsx');
const panels=read('apps/web/src/WorkbenchPanels.tsx');
const css=read('apps/web/src/source-workbench.css');

describe('workbench dock tab semantics',()=>{
 it('declares a labelled tablist with five roving tabs wired to a tabpanel',()=>{
  expect(workbench).toContain('role="tablist" aria-label="Workbench views"');
  expect(workbench).toContain('role="tab"');
  expect(workbench).toContain("[['request','Last request'],['tools','Tools'],['run','Run'],['sources','Sources'],['evidence','Evidence']]");
  expect(workbench).toContain('aria-selected={tab===id}');
  expect(workbench).toContain('aria-controls={tab===id?`wb-panel-${id}`:undefined}');
  expect(workbench).toContain('id={`wb-tab-${id}`}');
  expect(workbench).toContain('tabIndex={tab===id?0:-1}');
  for(const key of ['ArrowLeft','ArrowRight','Home','End'])expect(workbench).toContain(`'${key}'`);
  expect(workbench).toContain('role="tabpanel" id={`wb-panel-${tab}`} aria-labelledby={`wb-tab-${tab}`} tabIndex={0}');
 });
 it('focuses the selected tab on mount and persists source/evidence views on activation',()=>{
  expect(workbench).toContain('initialFocusRef={selectedTab}');
  expect(workbench).toContain('ref={tab===id?selectedTab:undefined}');
  expect(workbench).toContain("persistView('SOURCES')");
  expect(workbench).toContain("persistView('EVIDENCE')");
 });
 it('names every composer chip action with its source label',()=>{
  for(const label of ['Open source ${label}','Remove source ${label}','Refresh source ${label}','Keep captured source ${label}'])expect(workbench).toContain('aria-label={`'+label+'`}');
 });
});
describe('evidence filter tab semantics',()=>{
 it('declares a labelled tablist with roving category tabs wired to a tabpanel',()=>{
  expect(panelContent).toContain('role="tablist" aria-label="Evidence categories"');
  expect(panelContent).toContain('role="tab"');
  expect(panelContent).toContain("['ALL','REQUIREMENT','CHECK','ARTIFACT','SOURCE']");
  expect(panelContent).toContain('aria-selected={evidenceKind===kind}');
  expect(panelContent).toContain('tabIndex={evidenceKind===kind?0:-1}');
  for(const key of ['ArrowLeft','ArrowRight','Home','End'])expect(panelContent).toContain(`'${key}'`);
  expect(panelContent).toContain('role="tabpanel" id="wb-evidence-panel" aria-labelledby={`wb-evidence-tab-${evidenceKind}`} tabIndex={0}');
 });
});
describe('background drawer semantics',()=>{
 it('announces every error paragraph as an alert, never a status',()=>{
  expect(background).not.toContain('role="status" className="error-text"');
  expect((background.match(/role="alert" className="error-text"/g)??[]).length).toBe(6);
 });
 it('exposes a polite live region summarising refreshed counts',()=>{
  expect(background).toContain('className="sr-only" role="status" aria-live="polite"');
  expect(background).toContain('Background work updated: ${data.works.length} work item(s), ${data.schedules.length} schedule(s), ${data.intake.records.length} intake record(s).');
 });
 it('names the approval model select and response fieldset with the task title',()=>{
  expect(background).toContain('aria-label={`Model for approved task: ${record.proposedTask.title}`}');
  expect(background).toContain('aria-label={`Response for ${work.title}`}');
 });
 it('names card actions with the work title',()=>{
  for(const label of ['Output for ${work.title}','Cancel ${work.title}','Open child task for ${work.title}','Decline response for ${work.title}'])expect(background).toContain('aria-label={`'+label+'`}');
 });
 it('keeps the pane toolbar out of banner landmark semantics while preserving its heading and refresh control',()=>{
  expect(background).toContain('<div className="background-toolbar">');
  expect(background).not.toContain('<header className="background-toolbar">');
  expect(background).toContain('<h2>Background work</h2>');
  expect(background).toContain('className="quiet" onClick={props.onRefresh}>Refresh</button>');
 });
});
describe('recorded-request table semantics',()=>{
 it('labels the table and marks every header cell as a column header',()=>{
  expect(panels).toContain("aria-label={tools?'Tool segments in the recorded request':'Recorded request segments'}");
  const headers=panels.match(/<th(?:\s[^>]*)?>/g)??[];
  expect(headers.length).toBeGreaterThan(0);
  expect(headers.every(header=>header.startsWith('<th scope="col"'))).toBe(true);
 });
});
describe('workbench input inspect buttons',()=>{
 it('names each inspect button with its index and owning input id',()=>{
  expect(inputs).toContain('aria-label={`Inspect retained source ${index+1} of input ${input.inputId}`}');
 });
});
describe('focus styling',()=>{
 it('offsets focus outlines on tabs and source chips and respects reduced motion',()=>{
  expect(css).toContain('.workbench-panel [role="tab"]:focus-visible { outline-offset: 2px; }');
  expect(css).toContain('.workbench-source-chip button:focus-visible { outline-offset: 2px; }');
  expect(css).toContain('prefers-reduced-motion:reduce');
 });
});

describe('3780-T02 shell landmarks and skip links',()=>{
 const app=read('apps/web/src/App.tsx');
 const host=read('apps/web/src/WorkspaceHost.tsx');
 const settings=read('apps/web/src/Settings.tsx');
 const styles=read('apps/web/src/styles.css');
 const timeline=read('apps/web/src/plan-timeline/TimelineRows.tsx');
 it('the primary App shell exposes one labelled main workarea with a skip link, never when embedded',()=>{
  expect(app).toContain('href="#app-main-workarea" className="skip-link"');
  expect(app).toContain('role:"main",id:"app-main-workarea",tabIndex:-1');
  expect(app).toContain('embeddedThreadId?{}:{role:"main"');
  expect(app).toContain('event.preventDefault();const target=document.getElementById(\'app-main-workarea\')');
 });
 it('the WorkspaceHost shell exposes one labelled main workarea with a skip link',()=>{
  expect(host).toContain('href="#workspace-host-main-workarea" className="skip-link"');
  expect(host).toContain('role="main" id="workspace-host-main-workarea"');
  expect(host).toContain('aria-label="Workspace home"');
  expect(host).toContain('event.preventDefault();const target=document.getElementById(\'workspace-host-main-workarea\')');
 });
 it('in-app fragment navigation does not erase a launch-token fragment',()=>{
  expect(timeline).toContain('event.preventDefault(); const target = document.getElementById(stepDomId(dependency)); target?.scrollIntoView(); target?.focus({ preventScroll: true });');
 });
 it('skip links are visually hidden until focused and surface a visible focus ring',()=>{
  const rule=styles.match(/\.skip-link\s*\{([^}]+)\}/);
  expect(rule,'skip-link base rule exists').not.toBeNull();
  expect(rule![1]).toContain('clip:rect(0,0,0,0)');
  const focus=styles.match(/\.skip-link:focus-visible\s*\{([^}]+)\}/);
  expect(focus,'skip-link focus rule exists').not.toBeNull();
  expect(focus![1]).toContain('outline:2px solid var(--ui-focus-ring)');
  expect(focus![1]).toContain('clip:auto');
 });
 it('the Settings modal content is a div tabpanel, never a nested main landmark',()=>{
  expect(settings).not.toMatch(/<main[\s>]/);
  expect(settings).toContain('<div ref={content} className="settings-content" aria-label="Settings content" role="tabpanel" id="settings-panel"');
 });
 it('desktop surfaces keep their own existing main landmarks out of scope drift',()=>{
  const entry=read('apps/web/src/DesktopEntry.tsx');
  expect(entry).toContain('<main className="desktop-surface"');
 });
});
