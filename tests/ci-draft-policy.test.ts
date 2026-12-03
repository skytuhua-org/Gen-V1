import {expect,it} from 'vitest';
import {existsSync,readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {publicSourceAllowed,publicRuntimeSourceAllowed} from '../scripts/public-source.ts';

const workflow=readFileSync(new URL('../.github/workflows/ci.yml',import.meta.url),'utf8').replaceAll('\r\n','\n');
const jobSource=workflow.split(/^jobs:\n/m)[1]??'';
const starts=[...jobSource.matchAll(/^  ([\w-]+):\n/gm)];
const jobs=starts.map((match,index)=>{
  const block=jobSource.slice(match.index,starts[index+1]?.index);
  const shards=/^        shard:\s*(\[[^\]\n]+\])/m.exec(block)?.[1];
  return {id:match[1],condition:/^    if:\s*(.+)$/m.exec(block)?.[1]??'true',needs:/^    needs:\s*(.+)$/m.exec(block)?.[1],shards:shards?JSON.parse(shards) as number[]:null};
});
const requiredJobs=['checks','test-1','test-2','test-3','test-4','browser','installed-memory'];
const linuxCleanupJob='linux-path-guard-cleanup';
const pullRequestJobs=['changes',linuxCleanupJob,'checks','browser-paths','test-linux','select','selected'];
const types=/^  pull_request:\n    types:\s*\[([^\]\n]+)\]/m.exec(workflow)?.[1].split(',').map(value=>value.trim())??['opened','synchronize','reopened'];
type CiEvent={name:'pull_request'|'push'|'workflow_dispatch'|'merge_group';action?:string;draft?:boolean;ref?:string;selectedShards?:number;queueProof?:'true'|'false';browserDetection?:{result:string;skip?:string};plansOnly?:string;classificationResult?:string};
function context(event:CiEvent){return {workflow:'CI',ref:event.ref??'refs/pull/42/merge',event_name:event.name,event:event.name==='pull_request'?{action:event.action,pull_request:{number:42,draft:event.draft}}:{}};}
function classifierResult(event:CiEvent){return event.classificationResult??(event.name==='pull_request'&&event.draft===false?'success':'skipped');}
function evaluate(expression:string,event:CiEvent,inputs:Record<string,boolean>={},dependencySuccess=true):unknown {
  // The policy uses boolean/string comparisons and property access, whose
  // JavaScript and Actions semantics agree for these boolean/string fixtures.
  // Actions adds success() when the condition has no explicit status function.
  // A failed/skipped ancestor still matters after an intermediate job recovers.
  if(!/\b(?:success|failure|always|cancelled)\s*\(/.test(expression)&&!dependencySuccess)return false;
  const detection=event.browserDetection??{result:'success',skip:'true'};
  const skipPlans=event.plansOnly==='true'&&classifierResult(event)==='success';
  // VM script scheduling can exceed 100ms under Windows full-suite load even though the evaluated policy expression is constant-size; keep other platforms strict.
  return runInNewContext('('+expression.replace(/^\$\{\{\s*|\s*\}\}$/g,'')+')',{github:context(event),inputs,cancelled:()=>false,needs:{changes:{result:classifierResult(event),outputs:{plans_only:event.plansOnly??'false'}},select:{result:skipPlans?'skipped':'success',outputs:{total:skipPlans?'':String(event.selectedShards??1)}},proof:{outputs:{verified:event.queueProof??''}},'browser-paths':{result:detection.result,outputs:{skip:detection.skip??''}}}},{timeout:process.platform==='win32'?1000:100});
}
function scheduledJobs(event:CiEvent):string[]|null {
  if(event.name==='pull_request'&&!types.includes(event.action??''))return null;
  if(event.name==='push'){
    const branches=/^  push:\n    branches:\s*\[([^\]\n]+)\]/m.exec(workflow)?.[1].split(',').map(value=>value.trim())??[];
    if(!branches.includes((event.ref??'').replace(/^refs\/heads\//,'')))return null;
  }
  if(event.name==='workflow_dispatch'&&!/^  workflow_dispatch:/m.test(workflow))return null;
  if(event.name==='merge_group'&&!/^  merge_group:/m.test(workflow))return null;
  const classifierSucceeded=classifierResult(event)==='success';
  return jobs.filter(job=>evaluate(job.condition,event,{},!job.needs?.includes('changes')||classifierSucceeded)).flatMap(job=>job.shards?job.shards.map(shard=>job.id+'/'+shard):[job.id]);
}

it.each(['opened','synchronize','reopened'])('keeps draft %s events out of every runner job',action=>{
  expect(scheduledJobs({name:'pull_request',action,draft:true})).toEqual([]);
});
it.each(['opened','synchronize','reopened'])('runs checks and diff-selected tests for reviewable %s events',action=>{
  expect(scheduledJobs({name:'pull_request',action,draft:false})).toEqual(pullRequestJobs);
});
it('uses no Windows runner for a proven plan-only pull request',()=>{
  expect(scheduledJobs({name:'pull_request',action:'synchronize',draft:false,plansOnly:'true'})).toEqual(['changes',linuxCleanupJob,'browser-paths']);
});
it('keeps application checks enabled when classification is absent or invalid',()=>{
  for(const plansOnly of ['','false','unknown'])expect(scheduledJobs({name:'pull_request',action:'synchronize',draft:false,plansOnly})).toEqual(pullRequestJobs);
  for(const classificationResult of ['failure','skipped',''])expect(scheduledJobs({name:'pull_request',action:'synchronize',draft:false,plansOnly:'true',classificationResult})).toEqual(pullRequestJobs);
  for(const id of ['checks','select']){
    const block=jobSource.split(new RegExp('^  '+id+':\\n','m'))[1]?.split(/^  \S/m)[0]??'';
    expect(block).toMatch(/^    needs: (?:\[proof, changes\]|changes)$/m);
    expect(block).toContain('!cancelled()');
  }
});
it('runs selected tests after selection recovers from a failed or skipped classifier ancestor',()=>{
  for(const classificationResult of ['failure','skipped']){
    expect(scheduledJobs({name:'pull_request',action:'synchronize',draft:false,classificationResult,selectedShards:2})).toContain('selected');
  }
});
it('classifies the merge diff without installing or executing application dependencies',()=>{
  const changes=jobSource.split(/^  changes:\n/m)[1]?.split(/^  proof:\n/m)[0]??'';
  expect(changes).toContain('node scripts/ci-plan-scope.mjs');
  expect(changes).toMatch(/^          fetch-depth: 2$/m);
  expect(changes).not.toMatch(/\.\/\.github\/actions\/setup|pnpm|npm install|continue-on-error/);
});
it.each([
  {result:'success',skip:'false'},
  {result:'success'},
  {result:'failure',skip:'true'},
  {result:'skipped'},
])('runs Browser tests for reviewable PRs without a successful skip result (%j)',browserDetection=>{
  expect(scheduledJobs({name:'pull_request',action:'opened',draft:false,browserDetection})).toEqual(['changes',linuxCleanupJob,'checks','browser-paths','test-linux','browser','select','selected']);
  expect(scheduledJobs({name:'pull_request',action:'opened',draft:true,browserDetection})).toEqual([]);
});
it('starts pull-request feedback when a draft becomes ready without another commit',()=>{
  expect(scheduledJobs({name:'pull_request',action:'opened',draft:true})).toEqual([]);
  expect(scheduledJobs({name:'pull_request',action:'ready_for_review',draft:false})).toEqual(pullRequestJobs);
});
it('cancels the same PR run when reviewable work becomes draft and admits no replacement jobs',()=>{
  const ready:CiEvent={name:'pull_request',action:'ready_for_review',draft:false};
  const draft:CiEvent={...ready,action:'converted_to_draft',draft:true};
  expect(scheduledJobs(ready)).toEqual(pullRequestJobs);
  expect(scheduledJobs(draft)).toEqual([]);
  const concurrency=/^concurrency:\n((?: {2}.*\n)+)/m.exec(workflow)?.[1]??'';
  const group=/^  group:\s*(.+)$/m.exec(concurrency)?.[1];
  const cancel=/^  cancel-in-progress:\s*(.+)$/m.exec(concurrency)?.[1];
  expect(group).toBeDefined();expect(cancel).toBeDefined();
  const groupFor=(event:CiEvent)=>group!.replace(/\$\{\{\s*([\s\S]*?)\s*\}\}/g,(_,expression:string)=>String(evaluate(expression,event)));
  expect(groupFor(draft)).toBe(groupFor(ready));
  expect(groupFor(draft)).not.toBe(groupFor({...draft,ref:'refs/pull/43/merge'}));
  expect(evaluate(cancel!,draft)).toBe(true);
});
it('preserves every job for pushes to agent/m05-v3 without a pull request payload or a proof lookup',()=>{
  expect(scheduledJobs({name:'push',ref:'refs/heads/agent/m05-v3'})).toEqual([linuxCleanupJob,'checks','test-1','test-2','test-3','test-4','test-linux','browser','installed-memory']);
});
it.each([undefined,'false'] as const)('runs every job for a push to main when the proof lookup reports %s',queueProof=>{
  // An absent output is what a failed, timed-out or skipped lookup job leaves behind.
  expect(scheduledJobs({name:'push',ref:'refs/heads/main',queueProof})).toEqual(['proof',linuxCleanupJob,'checks','test-1','test-2','test-3','test-4','test-linux','browser','installed-memory']);
});
it('skips the repeat suite on main only for a commit the merge queue already passed, and still refreshes the caches',()=>{
  expect(scheduledJobs({name:'push',ref:'refs/heads/main',queueProof:'true'})).toEqual(['proof','caches',linuxCleanupJob,'test-linux']);
});
it('looks for proof only on pushes to main, read-only, and never lets the lookup hide or replace a job',()=>{
  const proof=jobSource.split(/^  proof:\n/m)[1]?.split(/^  \S/m)[0]??'';
  expect(jobs.find(job=>job.id==='proof')?.condition).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'");
  expect(proof).toMatch(/^    permissions:\n      actions: read\n      contents: read\n    outputs:\n      verified: \$\{\{ steps\.proof\.outputs\.verified \}\}$/m);
  expect(proof).toContain('run: node scripts/ci-queue-verified.mjs');
  expect(proof).toMatch(/^          sparse-checkout: scripts\/ci-queue-verified\.mjs$/m);
  const caches=jobSource.split(/^  caches:\n/m)[1]?.split(/^  \S/m)[0]??'';
  expect(jobs.find(job=>job.id==='caches')?.condition).toBe("needs.proof.outputs.verified == 'true'");
  expect(caches).toMatch(/uses: \.\/\.github\/actions\/setup\n        with:\n          python: 'true'\n          playwright: 'true'$/m);
  for(const job of [proof,caches])expect(job).not.toMatch(/continue-on-error|always\(\)/);
  // Every required job waits for the lookup and runs unless it proved the commit.
  for(const id of requiredJobs){
    expect(jobSource.slice(jobSource.indexOf('  '+id+':\n')).split(/^  [^ \n]/m)[1]).toMatch(id==='checks'?/^    needs: \[proof, changes\]$/m:id==='browser'?/^    needs: \[proof, browser-paths\]$/m:/^    needs: proof$/m);
    expect(jobs.find(job=>job.id===id)?.condition).toContain("!cancelled() && needs.proof.outputs.verified != 'true' && ");
  }
  for(const event of [{name:'merge_group'},{name:'workflow_dispatch',ref:'refs/heads/main'},{name:'pull_request',action:'opened',draft:false},{name:'push',ref:'refs/heads/agent/m05-v3'}] as CiEvent[])
    expect(scheduledJobs(event)).not.toContain('proof');
});
it('requires the lookup to find exactly the jobs this workflow names as required',async()=>{
  const {requiredJobs:proven}=await import(pathToFileURL(resolve('scripts/ci-queue-verified.mjs')).href) as {requiredJobs:string[]};
  expect(proven).toEqual(requiredJobs.map(id=>/^    name:\s*(.+)$/m.exec(jobSource.slice(jobSource.indexOf('  '+id+':\n')))?.[1]));
});
it('preserves every job for a manual dispatch without a pull request payload',()=>{
  expect(scheduledJobs({name:'workflow_dispatch',ref:'refs/heads/main'})).toEqual([linuxCleanupJob,'checks','test-1','test-2','test-3','test-4','test-linux','browser','installed-memory']);
});
it('runs every job for a merge queue entry before it reaches main',()=>{
  expect(scheduledJobs({name:'merge_group',ref:'refs/heads/gh-readonly-queue/main/pr-42-'+'a'.repeat(40)})).toEqual([linuxCleanupJob,'checks','test-1','test-2','test-3','test-4','browser','installed-memory']);
});
it('reports every failing check in the folded job instead of stopping at the first',()=>{
  const checks=jobSource.split(/^  checks:\n/m)[1]?.split(/^  \S/m)[0]??'';
  const steps=checks.split(/^      - name:/m).slice(1);
  expect(steps.length).toBeGreaterThan(10);
  for(const step of steps.slice(2))expect(step).toMatch(/^        if: \$\{\{ !cancelled\(\) && steps\.(setup|visuals|build)\.outcome == 'success' \}\}$/m);
  for(const step of steps)expect(step).not.toMatch(/continue-on-error|always\(\)/);
  for(const command of ['pnpm lint','pnpm typecheck','pnpm build','pnpm desktop:build','pnpm test:ui-guard','tests/hermes_source_contract.py','tests/hermes_atomic_controls.py','tests/hermes_source_worker.py','tests/memory_native_checkpoint_v3.py','tests/memory_native_checkpoint_worker_v3.py','tests/plugin-api-package.test.mjs'])expect(checks).toContain(command);
});

it('does not let a successful visuals package build mask a failed typecheck',()=>{
  const checks=jobSource.split(/^  checks:\n/m)[1]?.split(/^  \S/m)[0]??'';
  const typecheck=checks.split(/^      - name:/m).find(block=>block.includes('pnpm --dir plugins/personal-visuals typecheck'));
  const build=checks.split(/^      - name:/m).find(block=>block.includes('pnpm --dir plugins/personal-visuals build'));
  expect(typecheck).toBeDefined();
  expect(build).toBeDefined();
  expect(typecheck).not.toBe(build);
  expect(typecheck).not.toMatch(/^        continue-on-error:/m);
  expect(build).not.toMatch(/^        continue-on-error:/m);
  // Both gate only on the shared dependency install, never on each other.
  expect(typecheck).not.toMatch(/steps\.(?!visuals\b)\w+\.outcome/);
  expect(build).not.toMatch(/steps\.(?!visuals\b)\w+\.outcome/);
});

const auditWorkflow=readFileSync(new URL('../.github/workflows/m01-m03-audit.yml',import.meta.url),'utf8').replaceAll('\r\n','\n');
const auditTypes=/^  pull_request:\n    types:\s*\[([^\]\n]+)\]/m.exec(auditWorkflow)?.[1].split(',').map(value=>value.trim())??['opened','synchronize','reopened'];
const auditPaths=[...auditWorkflow.matchAll(/^      - '([^'\n]+)'$/gm)].map(match=>match[1]);
const auditCondition=/^    if:\s*(.+)$/m.exec(auditWorkflow.split(/^  integration:\n/m)[1]??'')?.[1]??'true';
function scheduledAudit(event:CiEvent,paths=['.github/workflows/m01-m03-audit.yml']):string[]|null {
  if(event.name==='pull_request'&&(!auditTypes.includes(event.action??'')||!paths.some(path=>auditPaths.includes(path))))return null;
  if(event.name!=='pull_request'&&(event.name!=='workflow_dispatch'||!/^  workflow_dispatch:/m.test(auditWorkflow)))return null;
  return evaluate(auditCondition,event)?['integration']:[];
}
it.each(['opened','synchronize','reopened'])('keeps the Windows audit out of draft %s events',action=>{
  expect(scheduledAudit({name:'pull_request',action,draft:true})).toEqual([]);
});
it.each(['opened','synchronize','reopened'])('runs the Windows audit for reviewable %s events',action=>{
  expect(scheduledAudit({name:'pull_request',action,draft:false})).toEqual(['integration']);
});
it('restarts ordinary CI and matching audit work when a closed PR reopens ready for review',()=>{
  const reopened:CiEvent={name:'pull_request',action:'reopened',draft:false};
  expect(scheduledJobs(reopened)).toEqual(pullRequestJobs);
  expect(scheduledAudit(reopened)).toEqual(['integration']);
  expect(scheduledJobs({...reopened,draft:true})).toEqual([]);
  expect(scheduledAudit({...reopened,draft:true})).toEqual([]);
});
it('starts the audit when ready and cancels its same-PR run when converted back to draft',()=>{
  const ready:CiEvent={name:'pull_request',action:'ready_for_review',draft:false};
  const draft:CiEvent={...ready,action:'converted_to_draft',draft:true};
  expect(scheduledAudit(ready)).toEqual(['integration']);expect(scheduledAudit(draft)).toEqual([]);
  const concurrency=/^concurrency:\n((?: {2}.*\n)+)/m.exec(auditWorkflow)?.[1]??'';
  const group=/^  group:\s*(.+)$/m.exec(concurrency)?.[1],cancel=/^  cancel-in-progress:\s*(.+)$/m.exec(concurrency)?.[1];
  expect(group).toBe('m01-m03-audit-${{ github.ref }}');expect(cancel).toBeDefined();
  const groupFor=(event:CiEvent)=>group!.replace(/\$\{\{\s*([\s\S]*?)\s*\}\}/g,(_,expression:string)=>String(evaluate(expression,event)));
  expect(groupFor(draft)).toBe(groupFor(ready));expect(groupFor(draft)).not.toBe(groupFor({...draft,ref:'refs/pull/43/merge'}));
  expect(evaluate(cancel!,draft)).toBe(true);
});
it('retains manual audit dispatch without a PR payload or matching changed paths',()=>{
  expect(scheduledAudit({name:'workflow_dispatch',ref:'refs/heads/main'},[])).toEqual(['integration']);
});
it('keeps all four audit path filters and does not admit unrelated application changes',()=>{
  expect(auditPaths).toEqual(['.github/workflows/m01-m03-audit.yml','scripts/validate-m01-m03-integration.mjs','scripts/validate-m01-m03-integration.test.mjs','docs/implementation/v3/audits/2026-11-17/heads.json']);
  const ready:CiEvent={name:'pull_request',action:'synchronize',draft:false};
  for(const path of auditPaths)expect(scheduledAudit(ready,[path])).toEqual(['integration']);
  expect(scheduledAudit(ready,['apps/web/src/App.tsx'])).toBeNull();
});
it('selects pull-request tests from the merge commit diff and keeps the full suite for the merge queue',()=>{
  const select=jobSource.split(/^  select:\n/m)[1]?.split(/^  selected:\n/m)[0]??'';
  const selected=jobSource.split(/^  selected:\n/m)[1]??'';
  for(const job of [select,selected])expect(job).toMatch(/^          fetch-depth: 2$/m);
  // HEAD~1 names the same first parent as HEAD^1 but survives cmd.exe, which
  // pnpm.cmd runs through on Windows and which drops a caret: the shards then
  // compared against "HEAD1", found no changed file and passed with no test.
  expect(select).toContain('vitest list --changed HEAD~1 --filesOnly');
  expect(selected).toContain('pnpm test --maxWorkers=1 --changed HEAD~1 --passWithNoTests=false --shard $env:SHARD');
  for(const job of [select,selected])expect(job).not.toContain('^');
  expect(selected).toContain('shard: ${{ fromJSON(needs.select.outputs.shards) }}');
  for(const job of [select,selected])expect(job).not.toMatch(/continue-on-error|always\(\)|--passWithNoTests(?!=false\b)/);
  for(const id of ['test-1','test-2','test-3','test-4','installed-memory'])expect(jobs.find(job=>job.id===id)?.condition).toBe("${{ !cancelled() && needs.proof.outputs.verified != 'true' && github.event_name != 'pull_request' }}");
});
it('books no extra Windows test runner when the diff reaches no test or Browser paths',()=>{
  expect(scheduledJobs({name:'pull_request',action:'synchronize',draft:false,selectedShards:0})).toEqual(['changes',linuxCleanupJob,'checks','browser-paths','test-linux','select']);
  expect(scheduledJobs({name:'pull_request',action:'synchronize',draft:false,selectedShards:0,browserDetection:{result:'success',skip:'false'}})).toEqual(['changes',linuxCleanupJob,'checks','browser-paths','test-linux','browser','select']);
});
it('uses single-install verification by default and retains the manual two-install control',()=>{
  const installed=jobSource.split(/^  installed-memory:\n/m)[1]??'';
  const single=/^          INSTALLED_SINGLE_INSTALL: (.+)$/m.exec(installed)?.[1]??'';
  const control=/^      - name: Verify installed default-off retention and separate enabled opt-in\n        if: (.+)$/m.exec(installed)?.[1]??'';
  const dispatchDefault=/^      installed_single_install:\n(?:^        .*\n)*?^        default: (true|false)$/m.exec(workflow)?.[1];
  expect(dispatchDefault).toBe('true');
  expect(installed).toContain("if ($env:INSTALLED_SINGLE_INSTALL -eq 'true') { $verifyArgs += '--single-install-acceptance' }");
  for(const name of ['merge_group','push'] as const){
    expect(evaluate(single,{name})).toBe(true);
    expect(evaluate(control,{name})).toBe(false);
  }
  for(const input of [dispatchDefault==='true',false]){
    const event={name:'workflow_dispatch'} as const;
    const inputs={installed_single_install:input};
    expect(evaluate(single,event,inputs)).toBe(input);
    expect(evaluate(control,event,inputs)).toBe(!input);
  }
});
it('fails any job that exceeds its time budget',()=>{
  const budgets=Object.fromEntries(starts.map((match,index)=>[match[1],Number(/^    timeout-minutes: (\d+)$/m.exec(jobSource.slice(match.index,starts[index+1]?.index))?.[1])]));
  expect(budgets).toEqual({changes:5,proof:5,caches:10,[linuxCleanupJob]:5,checks:15,'test-1':22,'test-2':22,'test-3':22,'test-4':22,'browser-paths':3,'test-linux':30,browser:45,'installed-memory':60,select:5,selected:22});
});

it('gives every job skipped on pull requests a literal name so its required check still reports',()=>{
  const skipped=jobs.filter(job=>!evaluate(job.condition,{name:'pull_request',action:'opened',draft:false}));
  expect(skipped.map(job=>job.id)).toEqual(expect.arrayContaining(['test-1','test-2','test-3','test-4','browser','installed-memory']));
  for(const job of skipped){
    const block=jobSource.slice(jobSource.indexOf('  '+job.id+':\n'));
    expect(/^    name:\s*(.+)$/m.exec(block)?.[1]).not.toContain('${{');
    expect(job.shards).toBeNull();
  }
});

const purgeWorkflow=readFileSync(new URL('../.github/workflows/m05-purge-qualification.yml',import.meta.url),'utf8').replaceAll('\r\n','\n');
const purgeCleanupUrl=new URL('../.github/workflows/m05-purge-pr-cleanup.yml',import.meta.url);
const purgeCleanupWorkflow=existsSync(purgeCleanupUrl)?readFileSync(purgeCleanupUrl,'utf8').replaceAll('\r\n','\n'):'';
type PurgeEvent={name:'pull_request'|'pull_request_target'|'workflow_dispatch';action?:string;draft?:boolean;number?:number;sha?:string;runId?:number};
function purgeEvaluate(expression:string,event:PurgeEvent):unknown {
  const github={event_name:event.name,sha:event.sha??'a'.repeat(40),run_id:String(event.runId??900),event:{action:event.action,pull_request:{number:event.number??42,draft:event.draft,head:{sha:event.name==='pull_request'?event.sha??'a'.repeat(40):undefined}}}};
  const format=(template:string,...values:(string|number)[])=>template.replace(/\{(\d+)\}/g,(_,index:string)=>String(values[Number(index)]));
  return runInNewContext('('+expression.replace(/^\$\{\{\s*|\s*\}\}$/g,'')+')',{github,format},{timeout:100});
}
function purgeGroup(event:PurgeEvent,source=purgeWorkflow){
  const group=/^  group:\s*(.+)$/m.exec(source)?.[1]??'';
  return group.replace(/\$\{\{\s*([\s\S]*?)\s*\}\}/g,(_,expression:string)=>String(purgeEvaluate(expression,event)));
}
function purgeJobs(event:PurgeEvent){
  const types=/^  pull_request:\n    types:\s*\[([^\]\n]+)\]/m.exec(purgeWorkflow)?.[1].split(',').map(value=>value.trim())??['opened','synchronize','reopened'];
  if(event.name==='pull_request'&&!types.includes(event.action??''))return null;
  const condition=/^    if:\s*(.+)$/m.exec(purgeWorkflow)?.[1]??'true';
  return purgeEvaluate(condition,event)?['qualification']:[];
}
it('replaces obsolete automatic purge qualification revisions only within the same PR',()=>{
  const first:PurgeEvent={name:'pull_request',action:'synchronize',draft:false,number:42,sha:'a'.repeat(40)};
  expect(purgeGroup(first)).toBe(purgeGroup({...first,sha:'b'.repeat(40)}));
  expect(purgeGroup(first)).not.toBe(purgeGroup({...first,number:43}));
  const cancel=/^  cancel-in-progress:\s*(.+)$/m.exec(purgeWorkflow)?.[1]??'false';
  expect(purgeEvaluate(cancel,first)).toBe(true);
  expect(purgeEvaluate(cancel,{name:'workflow_dispatch'})).toBe(false);
  expect(purgeGroup({name:'workflow_dispatch',sha:'a'.repeat(40)})).not.toBe(purgeGroup({name:'workflow_dispatch',sha:'b'.repeat(40)}));
  expect(purgeGroup({name:'workflow_dispatch',sha:'a'.repeat(40),runId:900})).not.toBe(purgeGroup({name:'workflow_dispatch',sha:'a'.repeat(40),runId:901}));
  expect(purgeGroup(first)).not.toBe(purgeGroup({name:'workflow_dispatch',sha:'a'.repeat(40)}));
});
it('qualifies ready PRs and explicit manual runs without scheduling draft or closed qualifications',()=>{
  for(const action of ['opened','synchronize','reopened','ready_for_review'])expect(purgeJobs({name:'pull_request',action,draft:false})).toEqual(['qualification']);
  for(const action of ['opened','synchronize','reopened','converted_to_draft'])expect(purgeJobs({name:'pull_request',action,draft:true})).toEqual([]);
  for(const draft of [true,false])expect(purgeJobs({name:'pull_request',action:'closed',draft})).toBeNull();
  expect(purgeJobs({name:'workflow_dispatch'})).toEqual(['qualification']);
});
it('cancels conflicted, closed or draft purge PRs through a trusted runnerless event',()=>{
  expect(purgeCleanupWorkflow).toMatch(/^on:\n  pull_request_target:\n    types: \[closed, converted_to_draft\]\n/m);
  expect(purgeCleanupWorkflow).toMatch(/^permissions: \{\}$/m);
  expect(purgeCleanupWorkflow).toMatch(/^  cancel-in-progress: true$/m);
  const cleanupJobs=purgeCleanupWorkflow.split(/^jobs:\n/m)[1]??'';
  expect(cleanupJobs.trim()).toBe("cleanup:\n    if: ${{ false }}\n    runs-on: ubuntu-latest\n    timeout-minutes: 1\n    steps:\n      - run: ':'");
  expect(purgeCleanupWorkflow).not.toMatch(/\buses:|\bscript:|\bsecrets\b|\bgithub\.token\b|head\.sha|head_sha|paths:|mergeable/);
  for(const action of ['closed','converted_to_draft'])for(const number of [42,43]){
    const event:PurgeEvent={name:'pull_request_target',action,number,draft:true};
    expect(purgeGroup(event,purgeCleanupWorkflow)).toBe(purgeGroup({name:'pull_request',number}));
    expect(purgeGroup(event,purgeCleanupWorkflow)).not.toBe(purgeGroup({name:'pull_request',number:number+1}));
    expect(purgeGroup(event,purgeCleanupWorkflow)).not.toBe(purgeGroup({name:'workflow_dispatch'}));
    const condition=/^    if:\s*(.+)$/m.exec(cleanupJobs)?.[1]??'true';
    expect(purgeEvaluate(condition,event)).toBe(false);
  }
  for(const path of ['.github/workflows/m05-purge-pr-cleanup.yml','.github/workflows/m05-purge-qualification.yml']){
    expect(publicSourceAllowed(path),path).toBe(true);
    expect(publicRuntimeSourceAllowed(path),path).toBe(false);
  }
});
it('keeps exact-source Linux and Windows purge acceptance and all existing path filters',()=>{
  const paths=[...purgeWorkflow.matchAll(/^      - '([^'\n]+)'$/gm)].map(match=>match[1]);
  expect(paths).toEqual(['.github/workflows/m05-purge-qualification.yml','tests/project-memory-service-v3.test.ts','tests/memory-forget-v3.test.ts','packages/core/project-memory.ts','packages/contracts/project-memory.ts','apps/server/project-memory-routes.ts','packages/core/service.ts']);
  expect(purgeWorkflow).toContain('os: [ubuntu-24.04, windows-latest]');
  expect(purgeWorkflow).toContain('ref: ${{ github.event.pull_request.head.sha || github.sha }}');
  expect(purgeWorkflow).toContain("if ($actual -ne $expected) { throw 'Purge test checkout source SHA mismatch' }");
  expect(purgeWorkflow).toContain('timeout-minutes: 30');
  for(const text of ['numFailedTests -ne 0','numPendingTests -ne 0','numTodoTests -ne 0','assertionsFound.Count -ne 1'])expect(purgeWorkflow).toContain(text);
  expect(purgeWorkflow).not.toContain('continue-on-error');
});
