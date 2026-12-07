import {expect,it} from 'vitest';
import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const path=new URL('../.github/workflows/ci-queue-guard.yml',import.meta.url);
const workflow=existsSync(path)?readFileSync(path,'utf8').replaceAll('\r\n','\n'):'';
const script=(workflow.split('          script: |\n')[1]??'').split('\n').map(line=>line.replace(/^ {12}/,'')).join('\n');
const admission=/^    if: >-\n((?: {6}.+\n)+)/m.exec(workflow)?.[1]??'false';
const oldSha='a'.repeat(40),newSha='b'.repeat(40);
const automaticWorkflows=[
  ['CI','ci.yml',true],
  ['Agents UI evidence','agents-ui-evidence.yml',true],
  ['CodeQL','codeql.yml',false],
  ['Docs links','docs-links.yml',false],
  ['M01 M02 M03 integration audit','m01-m03-audit.yml',true],
  ['M05 bounded purge qualification','m05-purge-qualification.yml',true],
] as const;
const makeRun=()=>({id:501,name:'CI',path:'.github/workflows/ci.yml',event:'pull_request',status:'queued',head_sha:oldSha,head_branch:'stack/feature',repository:{id:71},head_repository:{id:72},pull_requests:[{number:42,base:{repo:{id:71}},head:{repo:{id:72},ref:'stack/feature',sha:oldSha}}]});
const makePull=()=>({number:42,state:'open',draft:true as boolean|undefined,base:{ref:'stack/base',repo:{id:71}},head:{repo:{id:72},ref:'stack/feature',sha:oldSha}});
type Run=ReturnType<typeof makeRun>;
type Pull=ReturnType<typeof makePull>;
type Options={run?:Run;pull?:Pull;pulls?:Pull[];source?:Partial<Run>|null;readRun?:(index:number,run:Run)=>Run;readPull?:(index:number,pull:Pull)=>Pull;readCommits?:(index:number,commits:{sha:string}[])=>{sha:string}[];cancelStatus?:number;eventName?:string;action?:string;ref?:string;queued?:Run[];running?:Run[];commits?:{sha:string}[];commitStatus?:number};
function makeContext(options:Options={}){return {repo:{owner:'owner',repo:'repo'},runId:900,eventName:options.eventName??'schedule',ref:options.ref??'refs/heads/main',payload:{action:options.action??'requested',repository:{id:71,default_branch:'main'},workflow_run:options.source===null?undefined:{...makeRun(),...options.source}}};}
function admitted(options:Options={}){
  const context=makeContext(options),github={event_name:context.eventName,run_id:String(context.runId),ref:context.ref,event:{...context.payload,workflow_run:context.payload.workflow_run??{}}};
  // Boolean/string/numeric comparisons agree with Actions for these fixtures.
  return runInNewContext('('+admission+')',{github,format:(template:string,value:string)=>template.replace('{0}',value)},{timeout:100});
}
async function execute(options:Options={}){
  const requests:{method:string;id?:number;workflow?:string;status?:string;page?:number;per_page?:number}[]=[],cancelled:number[]=[],logs:string[]=[];
  let runReads=0,pullReads=0,commitReads=0,listActive=0,listMaxConcurrent=0;
  const check=(args:{owner:string;repo:string})=>{expect(args.owner).toBe('owner');expect(args.repo).toBe('repo');};
  const github={rest:{actions:{
    listWorkflowRuns:async(args:{owner:string;repo:string;workflow_id:string;event:string;status:string;page:number;per_page:number})=>{
      check(args);expect(automaticWorkflows.map(([,file])=>file)).toContain(args.workflow_id);expect(args.event).toBe('pull_request');
      requests.push({method:'list',workflow:args.workflow_id,status:args.status,page:args.page,per_page:args.per_page});
      listActive++;listMaxConcurrent=Math.max(listMaxConcurrent,listActive);
      await Promise.resolve();listActive--;
      const path='.github/workflows/'+args.workflow_id;
      const runs=(args.status==='queued'?(options.queued??[options.run??makeRun()]):(options.running??[])).filter(run=>run.path===path);
      return {data:{total_count:runs.length,workflow_runs:runs.slice((args.page-1)*args.per_page,args.page*args.per_page)}};
    },
    getWorkflowRun:async(args:{owner:string;repo:string;run_id:number})=>{
      check(args);requests.push({method:'run',id:args.run_id});
      const source=options.source?.id===args.run_id?options.source:undefined;
      const run=structuredClone([...(options.queued??[]),...(options.running??[])].find(run=>run.id===args.run_id)??{...makeRun(),...options.run,...source,id:args.run_id});
      return {data:options.readRun?.(++runReads,run)??run};
    },
    cancelWorkflowRun:async(args:{owner:string;repo:string;run_id:number})=>{
      check(args);requests.push({method:'cancel',id:args.run_id});
      if(options.cancelStatus&&options.cancelStatus!==202)throw Object.assign(Error('cancel failed'),{status:options.cancelStatus});
      cancelled.push(args.run_id);return {status:202};
    }
  },pulls:{listCommits:async(args:{owner:string;repo:string;pull_number:number;page:number;per_page:number})=>{
    check(args);expect(args.pull_number).toBe(42);expect(args.per_page).toBe(100);
    requests.push({method:'commits',id:args.pull_number,page:args.page,per_page:args.per_page});
    if(options.commitStatus)throw Object.assign(Error('commit lookup failed'),{status:options.commitStatus});
    const commits=(options.commits??[]).slice((args.page-1)*args.per_page,args.page*args.per_page);
    return {data:options.readCommits?.(++commitReads,commits)??commits};
  },get:async(args:{owner:string;repo:string;pull_number:number})=>{
    check(args);requests.push({method:'pull',id:args.pull_number});
    const pull=structuredClone(options.pulls?.find(pull=>pull.number===args.pull_number)??options.pull??makePull());
    return {data:options.readPull?.(++pullReads,pull)??pull};
  }}}};
  const context=makeContext(options);
  const result=await runInNewContext('(async()=>{'+script+'\n})()',{github,context,core:{info:(value:string)=>logs.push(value)}},{timeout:1000});
  return {result,requests,cancelled,logs,listMaxConcurrent};
}

it.each(['draft','closed','superseded'])('cancels a proven %s PR run from a stacked base',async reason=>{
  const pull=makePull();if(reason==='closed'){pull.state='closed';pull.draft=false;}if(reason==='superseded'){pull.draft=false;pull.head.sha=newSha;}
  const result=await execute({pull});expect(result.cancelled).toEqual([501]);expect(result.result.cancellationRequested).toBe(1);
  expect(result.requests.map(request=>request.method)).toEqual([...Array.from({length:12},()=>'list'),'run','pull','run','pull','cancel']);
});
it.each(automaticWorkflows)('applies the draft policy for %s',async(name,file,cancelDraft)=>{
  const run=makeRun();run.name=name;run.path='.github/workflows/'+file;
  const result=await execute({run});
  expect(result.cancelled).toEqual(cancelDraft?[501]:[]);expect(result.result.cancellationRequested).toBe(cancelDraft?1:0);
});
it.each(automaticWorkflows.filter(([, , cancelDraft])=>!cancelDraft))('cancels only proven superseded draft work for %s',async(name,file)=>{
  const run=makeRun();run.name=name;run.path='.github/workflows/'+file;run.pull_requests[0].head.sha=newSha;
  const pull=makePull();pull.head.sha=newSha;
  const result=await execute({run,pull,commits:[{sha:oldSha},{sha:newSha}]});
  expect(result.cancelled).toEqual([501]);expect(result.result.cancellationRequested).toBe(1);
  const current=makeRun();current.name=name;current.path='.github/workflows/'+file;current.head_sha=newSha;current.pull_requests[0].head.sha=newSha;
  expect((await execute({run:current,pull})).cancelled).toEqual([]);
});
it.each(automaticWorkflows)('cancels a proven closed run for %s',async(name,file)=>{
  const run=makeRun();run.name=name;run.path='.github/workflows/'+file;
  const pull=makePull();pull.state='closed';pull.draft=false;
  const result=await execute({run,pull});
  expect(result.cancelled).toEqual([501]);expect(result.result.cancellationRequested).toBe(1);
});
it('discovers workflow lanes concurrently within the fixed sweep timeout',async()=>{
  const result=await execute();
  expect(result.listMaxConcurrent).toBe(12);
});
it('interleaves workflow lanes before spending the candidate budget',async()=>{
  const queued=Array.from({length:100},(_,index)=>({...makeRun(),id:1000+index}));
  const purge=makeRun();purge.id=2000;purge.name='M05 bounded purge qualification';purge.path='.github/workflows/m05-purge-qualification.yml';queued.push(purge);
  const result=await execute({queued});
  expect(result.cancelled).toContain(2000);expect(result.result.checked).toBe(100);
});
it('tracks the current automatic pull-request workflows without sweeping close-event no-op cleaners',()=>{
  const directory=new URL('../.github/workflows/',import.meta.url);
  const actual=readdirSync(directory).filter(file=>file.endsWith('.yml')).filter(file=>{
    const source=readFileSync(new URL(file,directory),'utf8').replaceAll('\r\n','\n');
    return /^  pull_request:\s*$/m.test(source)&&!file.includes('merged-pr-cleanup');
  }).sort();
  expect(actual).toEqual(automaticWorkflows.map(([,file])=>file).sort());
  for(const [name,file,cancelDraft] of automaticWorkflows){
    const source=readFileSync(new URL(file,directory),'utf8').replaceAll('\r\n','\n');
    expect(source, file).toMatch(new RegExp('^name: '+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$', 'm'));
    if(cancelDraft)expect(source,file).toContain('ready_for_review');
  }
});
it('uses periodic sweeps without a pending-replacing concurrency group',()=>{
  expect(workflow).toContain("    - cron: '7,27,47 * * * *'");
  expect(workflow).toMatch(/^  workflow_dispatch:$/m);
  expect(workflow).toMatch(/^    paths: \[\.github\/workflows\/ci-queue-guard\.yml\]$/m);
  expect(workflow).not.toMatch(/^  workflow_run:$/m);
  expect(workflow).not.toMatch(/^(?:concurrency:|    concurrency:)/m);
});
it('rejects legacy notifications, unsupported events and nondefault branch sweeps at admission',()=>{
  for(const eventName of ['workflow_run','pull_request','push','schedule','workflow_dispatch']){
    expect(admitted({eventName,ref:'refs/heads/feature'})).toBe(false);
  }
  for(const action of ['requested','in_progress','completed'])expect(admitted({eventName:'workflow_run',action})).toBe(false);
});
it('admits scheduled, manual and workflow-file main pushes without trusting legacy payloads',()=>{
  for(const options of [{eventName:'schedule',source:null},{eventName:'workflow_dispatch',source:{event:'push'}},{eventName:'push',action:'completed'}])expect(admitted(options)).toBe(true);
});
it('handles in-progress runs from live metadata, not event payload',async()=>{
  const run=makeRun();run.status='in_progress';expect((await execute({run,action:'in_progress',source:{head_sha:newSha,pull_requests:[]}})).cancelled).toEqual([501]);
});
it.each(['schedule','workflow_dispatch'])('uses a %s sweep to clean queued drafts while preserving ready work',async eventName=>{
  const draft=makeRun(),ready=makeRun();ready.id=502;ready.pull_requests[0].number=43;
  const readyPull=makePull();readyPull.number=43;readyPull.draft=false;
  const result=await execute({eventName,source:ready,queued:[ready,draft],pulls:[readyPull,makePull()]});
  expect(result.cancelled).toEqual([501]);expect(result.result.checked).toBe(2);expect(result.result.preserved).toBe(1);
});
it('sweeps queued work independently of stale notification payload',async()=>{
  const source=makeRun();source.id=502;source.status='completed';source.pull_requests=[];
  const result=await execute({source,queued:[makeRun()]});expect(result.cancelled).toEqual([501]);
  expect(result.requests.filter(request=>request.method==='run').map(request=>request.id)).toEqual([501,501]);
});
it('preserves a current ready PR and its complete check matrix',async()=>{
  const pull=makePull();pull.draft=false;const result=await execute({pull});expect(result.cancelled).toEqual([]);expect(result.result.preserved).toBe(1);
});
const preservedRuns:[string,(run:Run)=>void][]=[
  ['push',run=>{run.event='push';}],['manual',run=>{run.event='workflow_dispatch';}],
  ['other workflow',run=>{run.name='M15 evidence';}],['other path',run=>{run.path='.github/workflows/m15-evidence.yml';}],
  ['foreign repository',run=>{run.repository.id=99;}],['guard itself',run=>{run.id=900;}],
  ['completed',run=>{run.status='completed';}],['unassociated',run=>{run.pull_requests=[];}],
  ['ambiguous',run=>{run.pull_requests.push(structuredClone(run.pull_requests[0]));}],
  ['foreign associated base',run=>{run.pull_requests[0].base.repo.id=99;}],
  ['unproven associated head',run=>{run.pull_requests[0].head.repo.id=99;}],
  ['different associated branch',run=>{run.pull_requests[0].head.ref='other';}]
];
it.each(preservedRuns)('preserves %s runs without requesting cancellation',async(_name,change)=>{
  const run=makeRun();change(run);const result=await execute({run});expect(result.cancelled).toEqual([]);expect(result.requests.some(request=>request.method==='pull')).toBe(false);
});
it('preserves ready work when the run SHA is not proven to be the recorded PR head or a prior source commit',async()=>{
  const run=makeRun();run.pull_requests[0].head.sha=newSha;const pull=makePull();pull.draft=false;pull.head.sha=newSha;
  expect((await execute({run,pull})).cancelled).toEqual([]);
});
it('cancels an older run when GitHub refreshes its association to the current PR head and commit membership proves the old source',async()=>{
  const run=makeRun();run.pull_requests[0].head.sha=newSha;
  const pull=makePull();pull.draft=false;pull.head.sha=newSha;
  const result=await execute({run,pull,commits:[{sha:oldSha},{sha:newSha}]});
  expect(result.cancelled).toEqual([501]);expect(result.result.cancellationRequested).toBe(1);
});
it('finds a proven superseded revision beyond the first discovery page before spending the sweep on current work',async()=>{
  const queued=Array.from({length:150},(_,index)=>{const run=makeRun();run.id=1000+index;run.head_sha=newSha;run.pull_requests[0].head.sha=newSha;return run;});
  const stale=makeRun();stale.id=4000;stale.pull_requests[0].head.sha=newSha;queued.push(stale);
  const pull=makePull();pull.draft=false;pull.head.sha=newSha;
  const result=await execute({queued,pull,commits:[{sha:oldSha},{sha:newSha}]});
  expect(result.cancelled).toEqual([4000]);expect(result.result.checked).toBeLessThanOrEqual(100);
});
it('checks later PR commit pages while preserving current ready runs',async()=>{
  const run=makeRun();run.pull_requests[0].head.sha=newSha;
  const pull=makePull();pull.draft=false;pull.head.sha=newSha;
  const commits=[...Array.from({length:100},()=>({sha:'c'.repeat(40)})),{sha:oldSha},{sha:newSha}];
  expect((await execute({run,pull,commits})).cancelled).toEqual([501]);
  run.head_sha=newSha;expect((await execute({run,pull,commits})).cancelled).toEqual([]);
});
it('preserves a run when a changed PR head would require proof after the final authority read',async()=>{
  const run=makeRun();run.pull_requests[0].head.sha=newSha;
  const pull=makePull();pull.draft=false;
  let liveHead=newSha;
  const result=await execute({run,pull,commits:[{sha:oldSha},{sha:newSha}],readPull:(index,pr)=>{
    if(index===2)liveHead='c'.repeat(40);
    return {...pr,head:{...pr.head,sha:liveHead}};
  }});
  expect(result.cancelled).toEqual([]);expect(result.result.raced).toBe(1);
});
it('preserves a PR whose fetched identity does not match the run association',async()=>{
  const pull=makePull();pull.head.repo.id=99;expect((await execute({pull})).cancelled).toEqual([]);
});

it('cancels closed work when a deleted fork head no longer exposes exact repository metadata',async()=>{
  const pull=makePull();
  pull.state='closed';pull.draft=false;(pull.head as {repo:{id:number}|null}).repo=null;
  const result=await execute({pull});
  expect(result.cancelled).toEqual([501]);expect(result.result.cancellationRequested).toBe(1);
});
it('still preserves open work when exact head repository metadata is unavailable',async()=>{
  const pull=makePull();
  (pull.head as {repo:{id:number}|null}).repo=null;
  const result=await execute({pull});
  expect(result.cancelled).toEqual([]);expect(result.result.preserved).toBe(1);
});
it('cancels closed work when a deleted fork omits repository metadata from both run and PR',async()=>{
  const run=makeRun();(run as {head_repository:{id:number}|null}).head_repository=null;
  const pull=makePull();pull.state='closed';pull.draft=false;(pull.head as {repo:{id:number}|null}).repo=null;
  const result=await execute({run,pull});
  expect(result.cancelled).toEqual([501]);expect(result.result.cancellationRequested).toBe(1);
});
it('still preserves open work when the run omits head repository metadata',async()=>{
  const run=makeRun();(run as {head_repository:{id:number}|null}).head_repository=null;
  const pull=makePull();(pull.head as {repo:{id:number}|null}).repo=null;
  const result=await execute({run,pull});
  expect(result.cancelled).toEqual([]);expect(result.result.preserved).toBe(1);
});
it('preserves an unknown draft state instead of treating it as reviewable superseded work',async()=>{
  const pull=makePull();pull.draft=undefined;pull.head.sha=newSha;expect((await execute({pull})).cancelled).toEqual([]);
});
it.each(['draft','closed','superseded'])('preserves %s work that becomes current and ready during the final PR read',async reason=>{
  const pull=makePull();if(reason==='closed'){pull.state='closed';pull.draft=false;}if(reason==='superseded'){pull.draft=false;pull.head.sha=newSha;}
  const result=await execute({pull,readPull:(index,pr)=>index===1?pr:{...pr,state:'open',draft:false,head:{...pr.head,sha:oldSha}}});
  expect(result.cancelled).toEqual([]);expect(result.result.raced).toBe(1);
});
it('preserves a run that completes during the fresh check',async()=>{
  const result=await execute({readRun:(index,run)=>({...run,status:index===1?'queued':'completed'})});expect(result.cancelled).toEqual([]);expect(result.result.raced).toBe(1);
});
it.each([404,409])('tolerates cancellation race HTTP %s without force cancellation',async cancelStatus=>{
  const result=await execute({cancelStatus});expect(result.cancelled).toEqual([]);expect(result.result.raced).toBe(1);expect(result.result.cancellationRequested).toBe(0);
});
it('preserves a run whose association disappears or changes during the fresh check',async()=>{
  for(const readRun of [(index:number,run:Run)=>{if(index===2)throw Object.assign(Error('gone'),{status:404});return run;},(index:number,run:Run)=>{if(index===2)run.pull_requests[0].number=43;return run;}]){
    const result=await execute({readRun});expect(result.cancelled).toEqual([]);expect(result.result.raced).toBe(1);
  }
});
it('exposes a permission failure instead of claiming the queue was cleared',async()=>{
  await expect(execute({cancelStatus:403})).rejects.toMatchObject({status:403});
});
it.each(['push','schedule','workflow_dispatch'])('paginates the %s discovery before inspecting at most 100 distinct candidates',async eventName=>{
  const queued=Array.from({length:101},(_,index)=>({...makeRun(),id:501+index}));
  const running=[queued[0],{...makeRun(),id:1000}];
  const result=await execute({eventName,queued,running});
  expect(result.requests).toContainEqual({method:'list',workflow:'ci.yml',status:'queued',page:1,per_page:100});
  expect(result.requests).toContainEqual({method:'list',workflow:'ci.yml',status:'queued',page:2,per_page:100});
  expect(result.requests).toContainEqual({method:'list',workflow:'ci.yml',status:'in_progress',page:1,per_page:100});
  expect(result.requests.filter(request=>request.method==='list')).toHaveLength(13);
  expect(result.cancelled).toHaveLength(100);expect(new Set(result.cancelled).size).toBe(100);expect(result.result.checked).toBe(100);expect(result.result.limited).toBe(true);
});
it('reports a truncated discovery without reading an unbounded backlog',async()=>{
  const queued=Array.from({length:1100},(_,index)=>({...makeRun(),id:1000+index}));
  const pull=makePull();pull.draft=false;
  const result=await execute({queued,pull});
  const lists=result.requests.filter(request=>request.method==='list');
  expect(lists).toHaveLength(21);expect(lists.every(request=>request.page!<=10)).toBe(true);
  expect(result.result.checked).toBe(100);expect(result.result.limited).toBe(true);expect(result.cancelled).toEqual([]);
});
it.each([404,403])('preserves a run when commit proof lookup fails with HTTP %s',async commitStatus=>{
  const run=makeRun();run.pull_requests[0].head.sha=newSha;
  const pull=makePull();pull.draft=false;pull.head.sha=newSha;
  if(commitStatus===403)await expect(execute({run,pull,commitStatus})).rejects.toMatchObject({status:403});
  else expect((await execute({run,pull,commitStatus})).cancelled).toEqual([]);
});
it('keeps in-progress runs in the sweep when the queued page is full',async()=>{
  const queued=Array.from({length:100},(_,index)=>({...makeRun(),id:501+index}));
  const running=[{...makeRun(),id:9000,status:'in_progress'}];
  const result=await execute({queued,running});
  expect(result.requests).toContainEqual({method:'run',id:9000});
  expect(result.cancelled).toContain(9000);
});
it('does not sweep on feature branches or unsupported events',async()=>{
  for(const eventName of ['push','schedule','workflow_dispatch']){
    expect((await execute({eventName,ref:'refs/heads/feature'})).requests).toEqual([]);
  }
  for(const eventName of ['workflow_run','pull_request'])expect((await execute({eventName})).requests).toEqual([]);
});
it.each([null,{id:0},{id:1.5},{id:900},{event:'push'},{event:'workflow_dispatch'},{name:'CI queue guard'},{path:'.github/workflows/other.yml'},{repository:{id:99}}])('ignores unsupported workflow_run notifications before scanning: %j',async source=>{
  expect((await execute({eventName:'workflow_run',source})).requests).toEqual([]);
});
