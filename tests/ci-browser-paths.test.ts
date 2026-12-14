import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {parse} from 'yaml';
import {expect,it,vi} from 'vitest';

type Decision='matched'|'unaffected'|'uncertain';
const {classifyBrowserComparison,detectBrowserPaths}=await import(new URL('../scripts/ci-browser-paths.mjs',import.meta.url).href) as {
  classifyBrowserComparison(base:string,comparison:unknown,scope?:string):Decision;
  detectBrowserPaths(input:{repository:string;base:string;head:string;token?:string;request:(url:string,options:RequestInit)=>Promise<Response>}):Promise<Decision>;
};

const base='a'.repeat(40),head='b'.repeat(40),repository='skytuhua-org/Gen-V1';
const file=(filename:string)=>({filename,status:'modified'});
const comparison=(files:unknown)=>({base_commit:{sha:base},merge_base_commit:{sha:'c'.repeat(40)},files});

it.each([
  'apps/web/src/App.tsx','packages/ui-shell/Modal.tsx','packages/widgets/action.ts',
  'apps/desktop/main.ts','tests/e2e/app.spec.ts','tests/browser/driver.ts','tests/fixtures/server.ts',
  'tests/host-fixture.ts','tests/fixture-helper.ts','playwright.config.ts','vite.config.ts','package.json','pnpm-lock.yaml','pnpm-workspace.yaml',
  'scripts/build.mjs','scripts/build-widgets.mjs','scripts/build-plugin-runtime.mjs','scripts/build-plugin-worker.mjs','scripts/build-extra.mjs',
  'apps/server/main.ts','packages/contracts/workspace.ts','scripts/browser-suites.ts',
  '.github/workflows/ci.yml','packages/core/service.ts','packages/core/split-workspace-layout.ts',
  'tests/split-workspace-renderer.test.ts','tests/split-app-browser.test.ts','.github/actions/setup/action.yml','.github/actions/setup/helper.mjs',
])('runs Browser tests for %s',path=>{
  expect(classifyBrowserComparison(base,comparison([file(path)]))).toBe('matched');
});

it('skips only a complete diff with no browser paths',()=>{
  expect(classifyBrowserComparison(base,comparison([]))).toBe('unaffected');
  expect(classifyBrowserComparison(base,comparison([
    file('docs/upgrade.md'),file('apps/web-tools/tool.ts'),file('tests/math.test.ts'),file('scripts/build-windows-control-bridge.ts'),
  ]))).toBe('unaffected');
});

it('includes old paths for renames out of scope and paths removed altogether',()=>{
  expect(classifyBrowserComparison(base,comparison([
    {status:'renamed',filename:'packages/core/Modal.tsx',previous_filename:'packages/ui-shell/Modal.tsx'},
  ]))).toBe('matched');
  expect(classifyBrowserComparison(base,comparison([{status:'removed',filename:'tests/e2e/app.spec.ts'}]))).toBe('matched');
});

it('does not skip on missing, malformed, mismatched, or capped compare results',()=>{
  for(const result of [null,{},comparison(undefined),comparison([file('../unknown')]),
    comparison([{status:'renamed',filename:'docs/new.md'}]),{...comparison([]),base_commit:{sha:head}},
    comparison(Array.from({length:300},(_,i)=>file('docs/'+i+'.md'))),
  ]) expect(classifyBrowserComparison(base,result)).toBe('uncertain');
});

it('asks for the first page of the exact three-dot comparison, never moving refs',async()=>{
  const request=vi.fn(async()=>new Response(JSON.stringify(comparison([file('docs/readme.md')]))));
  expect(await detectBrowserPaths({repository,base,head,token:'test-token',request})).toBe('unaffected');
  expect(request).toHaveBeenCalledExactlyOnceWith(
    `https://api.github.com/repos/${repository}/compare/${base}...${head}?per_page=1`,
    expect.objectContaining({headers:expect.objectContaining({authorization:'Bearer test-token'}),redirect:'error'}),
  );
});

it('does not skip if the revision or API is unavailable',async()=>{
  const request=vi.fn(async()=>new Response('',{status:404}));
  expect(await detectBrowserPaths({repository,base,head:'main',request})).toBe('uncertain');
  expect(request).not.toHaveBeenCalled();
  expect(await detectBrowserPaths({repository,base,head,request})).toBe('uncertain');
  expect(await detectBrowserPaths({repository,base,head,request:async()=>{throw Error('timeout');}})).toBe('uncertain');
  expect(await detectBrowserPaths({repository,base,head,request:async()=>new Response('invalid JSON')})).toBe('uncertain');
});

it('selects the agents evidence inputs without reserving Windows for unrelated changes',()=>{
  const decide=(files:unknown)=>classifyBrowserComparison(base,comparison(files),'agents-ui-evidence');
  for(const path of ['apps/web/src/styles.css','packages/contracts/workspace.ts','packages/desktop-contract/index.ts',
    'packages/core/split-workspace-layout.ts','third-party/vespin/inbox-columns.ts','.nvmrc','tests/e2e/agents-workspace-fixture.tsx',
    'tests/e2e/vite.config.ts','pnpm-lock.yaml','.github/actions/setup/action.yml','.github/workflows/agents-ui-evidence.yml'])
    expect(decide([file(path)]),path).toBe('matched');
  expect(decide([file('SECURITY.md'),file('docs/guide.md'),file('apps/server/index.ts')])).toBe('unaffected');
  expect(decide([{filename:'docs/moved.md',previous_filename:'apps/web/src/App.tsx',status:'renamed'}])).toBe('matched');
  expect(decide(Array(300).fill(file('docs/guide.md')))).toBe('uncertain');
});

it('cancels superseded evidence per PR and runs Windows only for ready, relevant or uncertain changes',()=>{
  const workflow=parse(readFileSync(new URL('../.github/workflows/agents-ui-evidence.yml',import.meta.url),'utf8'));
  expect(workflow.on.pull_request.types).toEqual(['opened','synchronize','reopened','ready_for_review','converted_to_draft','closed']);
  expect(Object.keys(workflow.on)).toEqual(['pull_request']);
  expect(workflow.concurrency).toEqual({group:'agents-ui-evidence-pr-${{ github.event.pull_request.number }}','cancel-in-progress':true});
  expect(workflow.jobs.evidence.needs).toBe('changes');
  const runs=(job:'changes'|'evidence',action:string,draft:boolean,skip?:string,cancelled=false)=>runInNewContext(workflow.jobs[job].if,{
    github:{event:{action,pull_request:{draft}}},needs:{changes:{outputs:{skip}}},cancelled:()=>cancelled,
  });
  expect(runs('changes','ready_for_review',false)).toBe(true);
  expect(runs('changes','converted_to_draft',true)).toBe(false);
  expect(runs('evidence','synchronize',false,'true')).toBe(false);
  expect(runs('evidence','synchronize',false,'false')).toBe(true);
  expect(runs('evidence','synchronize',false)).toBe(true);
  expect(runs('evidence','converted_to_draft',true)).toBe(false);
  expect(runs('evidence','closed',false)).toBe(false);
  expect(runs('evidence','synchronize',false,'false',true)).toBe(false);
});
