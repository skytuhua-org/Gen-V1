import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {publicSourceAllowed,publicRuntimeSourceAllowed} from '../scripts/public-source.ts';

const workflow=readFileSync(new URL('../.github/workflows/stale-claim-release.yml',import.meta.url),'utf8').replaceAll('\r\n','\n');
const script=(workflow.split('          script: |\n')[1]??'').split('\n').map(line=>line.replace(/^ {12}/,'')).join('\n');
const now=Date.UTC(2026,10,25,22),a='codex-cloud-alpha',b='devin-web-bravo';
type Comment={id:number;body:string;created_at:string;updated_at?:string;html_url:string;user:{type:string;id:number;login?:string};author_association:string};
const comment=(id:number,body:string,age=120):Comment=>({id,body,created_at:new Date(now-age*60000).toISOString(),html_url:'https://github.com/owner/repo/issues/42#issuecomment-'+id,user:{type:'User',id:123},author_association:'COLLABORATOR'});
const claim=(worker:string,scope:string)=>`[${worker}] CLAIM | SCOPE=${scope} | OWNER=${worker}`;
const release=(worker:string,scope='')=>`[${worker}] RELEASE | ${scope?'SCOPE='+scope+' | ':''}OWNER=NONE`;
type Issue={number:number;title:string;html_url:string;assignees:{login:string}[];labels:string[];pull_request?:object;body?:string};
const issue=(number=42):Issue=>({number,title:'Shared work',html_url:'https://github.com/owner/repo/issues/'+number,assignees:[{login:'worker-a'},{login:'worker-b'}],labels:['in-progress','active']});
async function execute(comments:Comment[],options:{eventName?:string;dryRun?:boolean|string;issues?:Issue[];readError?:boolean;permission?:string;permissionError?:boolean}={}){
  const writes:{method:string;args:unknown}[]=[],reads:number[]=[],logs:string[]=[],tables:string[][][]=[],raw:string[]=[];
  let summaryWrites=0;
  const record=(method:string)=>async(args:unknown)=>{writes.push({method,args});};
  const methods={listForRepo:async()=>{},listComments:async()=>{},removeAssignees:record('removeAssignees'),removeLabel:record('removeLabel'),createComment:record('createComment')};
  const github={rest:{issues:methods,repos:{getCollaboratorPermissionLevel:async()=>{if(options.permissionError)throw Error('permission denied');return {data:{permission:options.permission??'write',role_name:options.permission??'write'}};}}},paginate:async(method:unknown,args:{owner:string;repo:string;issue_number?:number;per_page:number;state?:string})=>{
    expect(args.owner).toBe('owner');expect(args.repo).toBe('repo');expect(args.per_page).toBe(100);
    if(method===methods.listForRepo){expect(args.state).toBe('open');return options.issues??[issue()];}
    expect(method).toBe(methods.listComments);reads.push(args.issue_number!);
    if(options.readError)throw Error('comment pagination denied');
    return comments;
  }};
  const summary={addHeading:(_text:string)=>summary,addRaw:(text:string)=>{raw.push(text);return summary;},addTable:(rows:string[][])=>{tables.push(rows);return summary;},write:async()=>{summaryWrites++;}};
  class Clock extends Date{static now(){return now;}}
  await runInNewContext('(async()=>{'+script+'\n})()',{github,context:{repo:{owner:'owner',repo:'repo'},eventName:options.eventName??'schedule',payload:{inputs:{dry_run:options.dryRun??true}}},core:{info:(message:string)=>logs.push(message),summary},Date:Clock},{timeout:1000});
  return {writes,reads,logs,tables,raw,summaryWrites,overdue:tables[0]?.slice(1).map(row=>({worker:row[1],scope:row[2]}))??[],diagnostics:tables[1]?.slice(1).map(row=>row.join(' '))??[]};
}

it.each([['schedule',true],['workflow_dispatch',true],['workflow_dispatch',false],['workflow_dispatch','false']] as const)('never writes for %s with legacy dry_run=%s',async(eventName,dryRun)=>{
  const result=await execute([comment(1,claim(a,'T01'))],{eventName,dryRun});
  expect(result.writes).toEqual([]);expect(result.overdue).toEqual([{worker:a,scope:'T01'}]);expect(result.summaryWrites).toBe(1);
});
it('uses read-only issue permissions and preserves its scheduled/manual inspection path',()=>{
  expect(workflow).toMatch(/permissions:\n  issues: read\n/);expect(workflow).not.toMatch(/issues: write/);
  expect(workflow).toContain('cron: "*/15 * * * *"');expect(workflow).toContain('workflow_dispatch:');
});
it.each(['RESUME CLAIM','SCOPE CLAIM'])('opens qualified %s scopes after an explicit release',async marker=>{
  const body=`[${b}] ${marker} | UTC=2026-11-25T20:00:00Z | PLAN_REV=review-r2 | STATUS=IN_PROGRESS\nPREV=https://github.com/owner/repo/issues/42#issuecomment-3; ISSUE=https://github.com/owner/repo/issues/42; OWNER=${b}; RECIPIENT=lead; ROLE=verifier; SCOPE=T02,T03`;
  const result=await execute([comment(1,claim(a,'T01'),200),comment(2,claim(b,'T01'),180),comment(3,release(b,'T01'),150),comment(4,body),comment(5,release(b,'T03'),90)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'},{worker:b,scope:'T02'}]);expect(result.diagnostics).toEqual([]);expect(result.writes).toEqual([]);
});
it('keeps worker A visible after the newer worker B release',async()=>{
  const result=await execute([comment(1,claim(a,'T01')),comment(2,claim(b,'T02'),100),comment(3,release(b,'T02'),10)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'}]);expect(result.writes).toEqual([]);
});
it('does not let a fresh worker B checkpoint refresh worker A',async()=>{
  const result=await execute([comment(1,claim(a,'T01')),comment(2,claim(b,'T02'),110),comment(3,`[${b}] CHECKPOINT | SCOPE=T02 | OWNER=${b}`,5)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'}]);
});
it.each(['RELEASE','CHECKPOINT'])('applies a scoped %s only to its matching scope',async marker=>{
  const body=`[${a}] ${marker} | SCOPE=T02 | OWNER=${marker==='RELEASE'?'NONE':a}`;
  const result=await execute([comment(1,claim(a,'T01, T02')),comment(2,body,5)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'}]);
});
it.each(['RELEASE','CHECKPOINT'])('preserves ambiguous multi-scope %s records for manual review',async marker=>{
  const result=await execute([comment(1,claim(a,'T01, T02')),comment(2,`[${a}] ${marker} | OWNER=${marker==='RELEASE'?'NONE':a}`,5)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'},{worker:a,scope:'T02'}]);expect(result.diagnostics.join(' ')).toMatch(/ambiguous/i);
});
it('accepts a sole-scope release and a worker-local explicit ALL release',async()=>{
  expect((await execute([comment(1,claim(a,'T01')),comment(2,release(a),5)])).overdue).toEqual([]);
  const result=await execute([comment(1,claim(a,'T01,T02')),comment(2,claim(b,'T03')),comment(3,release(a,'ALL'),5)]);
  expect(result.overdue).toEqual([{worker:b,scope:'T03'}]);
});
it('preserves claims on OWNER conflicts and unmatched scope releases',async()=>{
  const result=await execute([comment(1,claim(a,'T01')),comment(2,claim(b,'T02')),comment(3,`[${a}] RELEASE | OWNER=${b} | SCOPE=T01`,10),comment(4,release(b,'T99'),5)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'},{worker:b,scope:'T02'}]);expect(result.diagnostics.join(' ')).toMatch(/OWNER conflict/i);expect(result.diagnostics.join(' ')).toMatch(/unmatched scope/i);
});
it('ignores quoted and fenced release headers and OWNER fields',async()=>{
  const result=await execute([comment(1,claim(a,'T01')),comment(2,`> ${release(a,'T01')}`,90),comment(3,`\`\`\`text\n${release(a,'T01')}\n\`\`\``,80),comment(4,`[${a}] CHECKPOINT | SCOPE=T01 | OWNER=${a}\n> OWNER=NONE\n\`\`\`\nOWNER=NONE\n\`\`\`\nDELTA=quoted history says OWNER=NONE`,70)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'}]);expect(result.writes).toEqual([]);
});
it('does not treat a release mentioned in header prose as a release marker',async()=>{
  const result=await execute([comment(1,claim(a,'T01')),comment(2,`[${a}] CHECKPOINT about an earlier RELEASE | SCOPE=T01 | OWNER=${a}`,90)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'}]);
});
it('ignores an untrusted release while accepting an explicit live OWNER=NONE field',async()=>{
  const untrusted={...comment(2,release(a,'T01'),5),author_association:'NONE'};
  expect((await execute([comment(1,claim(a,'T01')),untrusted])).overdue).toEqual([{worker:a,scope:'T01'}]);
  const released=await execute([comment(1,claim(a,'T01')),comment(3,`[${a}] CHECKPOINT | SCOPE=T01\nOWNER=NONE; RECIPIENT=NONE`,5)]);
  expect(released.overdue).toEqual([]);
});
it('replays creation time and comment ID, ignoring author UTC text and input order',async()=>{
  const result=await execute([comment(4,claim(a,'T01'),60.5),comment(2,release(a,'T01'),100),comment(3,claim(b,'T02'),60),comment(1,claim(a,'T01')+' | UTC=2099-01-01T00:00Z',120)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'}]);
  expect((await execute([comment(2,release(a,'T01'),90),comment(1,claim(a,'T01'),90)])).overdue).toEqual([]);
});
it('expands bounded task ranges and sends TASKS-only records to manual review without refreshing scopes',async()=>{
  const result=await execute([comment(1,claim(a,'T01-T03')),comment(2,`[${a}] CHECKPOINT | TASKS=T02:ACTIVE, T03:DONE | OWNER=${a}`,5)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'},{worker:a,scope:'T02'},{worker:a,scope:'T03'}]);expect(result.diagnostics.join(' ')).toMatch(/TASKS/);
  const invalid=await execute([comment(1,claim(a,'T01')),comment(2,release(a,'T01-T999'),5)]);
  expect(invalid.overdue).toEqual([{worker:a,scope:'T01'}]);expect(invalid.diagnostics.join(' ')).toMatch(/scope/i);
});
it('keeps semicolon scope lists whole and lets a sole-scope TASKS release run',async()=>{
  const semi=await execute([comment(1,`[${a}] CLAIM | SCOPE=T01;T02 | OWNER=${a}`,120),comment(2,`[${a}] RELEASE | SCOPE=T01;T02 | OWNER=NONE`,5)]);
  expect(semi.overdue).toEqual([]);expect(semi.diagnostics).toEqual([]);
  const sole=await execute([comment(1,claim(a,'T01')),comment(2,`[${a}] RELEASE | TASKS=T01:DONE | OWNER=NONE`,5)]);
  expect(sole.overdue).toEqual([]);expect(sole.diagnostics).toEqual([]);
  const trailing=await execute([comment(1,claim(a,'T01')),comment(2,`[${a}] CHECKPOINT | SCOPE=T01 | OWNER=NONE;`,5)]);
  expect(trailing.overdue).toEqual([]);expect(trailing.diagnostics).toEqual([]);
});
it('does not turn unmatched checkpoints or invalid timestamps into ownership decisions',async()=>{
  const result=await execute([comment(1,claim(a,'T01')),{...comment(2,release(a,'T01'),5),created_at:'invalid'},comment(3,`[${b}] CHECKPOINT | SCOPE=T02 | OWNER=${b}`,90)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'}]);expect(result.diagnostics.join(' ')).toMatch(/timestamp/i);expect(result.diagnostics.join(' ')).toMatch(/unmatched scope/i);
});
it('paginates every issue history, skips PRs and fails incomplete reads',async()=>{
  const result=await execute(Array.from({length:101},(_,i)=>comment(i+1,claim(a,'T'+i))),{issues:[issue(),{...issue(43),pull_request:{}},issue(44)]});
  expect(result.reads).toEqual([42,44]);expect(result.logs.filter(line=>line.startsWith('Overdue: '))).toHaveLength(202);expect(result.raw.join(' ')).toContain('complete untruncated records');
  await expect(execute([comment(1,claim(a,'T01'))],{readError:true})).rejects.toThrow('comment pagination denied');
});
it('escapes issue and scope text in the rendered summary',async()=>{
  const result=await execute([comment(1,claim(a,'<img src=x onerror=alert(1)>'))],{issues:[{...issue(),title:'<script>bad</script>'}]});
  const rendered=JSON.stringify(result.tables);expect(rendered).not.toContain('<script>');expect(rendered).not.toContain('<img');expect(rendered).toContain('&lt;img');expect(rendered).toContain('&lt;script&gt;');
});
const leasedClaim=(worker:string,scope:string)=>claim(worker,scope)+' | LEASE=120M';
const renew=(worker:string,scope:string,id:number)=>`[${worker}] CHECKPOINT | SCOPE=${scope} | OWNER=${worker} | LEASE=120M | CLAIM_ID=${id}`;
const leasedRelease=(worker:string,scope:string,id:number)=>release(worker,scope)+' | CLAIM_ID='+id;
const ownerRelease=(worker:string,target:string,scope:string,id:number)=>`[${worker}] MAINTAINER_RELEASE | TARGET_WORKER=${target} | SCOPE=${scope} | RECORD_ID=${id} | OWNER=NONE`;

it('expires only explicit leases at the 120-minute boundary and preserves older legacy claims',async()=>{
  const result=await execute([comment(1,leasedClaim(a,'T01'),120),comment(2,leasedClaim(b,'T02'),119),comment(3,claim(a,'T03'),200)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T03'},{worker:b,scope:'T02'}]);
  expect(result.tables[2].slice(1).map(row=>[row[1],row[2],row[4]])).toEqual([[a,'T01','1']]);
  expect(result.tables[3][1].slice(1,5)).toEqual(['2','2','1','0']);expect(result.writes).toEqual([]);
});
it('renews only the specified lease scope with its original claim ID before expiry',async()=>{
  const result=await execute([comment(1,leasedClaim(a,'T01,T02'),170),comment(2,renew(a,'T02',1),70)]);
  expect(result.overdue).toEqual([{worker:a,scope:'T02'}]);
  expect(result.tables[2].slice(1).map(row=>row[2])).toEqual(['T01']);
  expect(result.diagnostics).toEqual([]);
});
it('cannot revive an expired lease or replace it with a mismatched checkpoint',async()=>{
  const result=await execute([comment(1,leasedClaim(a,'T01'),170),comment(2,renew(a,'T01',1),50),comment(3,renew(a,'T01',2),10)]);
  expect(result.tables[2].slice(1).map(row=>row[4])).toEqual(['1']);
  expect(result.diagnostics.join(' ')).toMatch(/late checkpoint/i);expect(result.diagnostics.join(' ')).toMatch(/original CLAIM_ID/i);
});
it('requires the original GitHub author and rejects edited custody records',async()=>{
  const edited=comment(3,renew(a,'T01',1),5);
  const result=await execute([comment(1,leasedClaim(a,'T01'),100),{...comment(2,renew(a,'T01',1),10),user:{type:'User',id:456}},{...edited,updated_at:new Date(now).toISOString()}]);
  expect(result.overdue).toEqual([{worker:a,scope:'T01'}]);
  expect(result.diagnostics.join(' ')).toMatch(/original CLAIM_ID/i);expect(result.diagnostics.join(' ')).toMatch(/edited custody/i);
});
it('accepts exact scoped lease release and withdrawal without affecting other worker scopes',async()=>{
  const result=await execute([comment(1,leasedClaim(a,'T01,T02'),130),comment(2,claim(b,'T03'),150),comment(3,leasedRelease(a,'T01',1),20),comment(4,`[${a}] CLAIM_WITHDRAWN | SCOPE=T02 | OWNER=NONE | CLAIM_ID=1`,10)]);
  expect(result.overdue).toEqual([{worker:b,scope:'T03'}]);expect(result.tables[2].slice(1)).toEqual([]);expect(result.diagnostics).toEqual([]);
});
it('does not allow a legacy or ALL release to remove an explicit lease',async()=>{
  const result=await execute([comment(1,leasedClaim(a,'T01'),150),comment(2,release(a,'T01'),20),comment(3,leasedRelease(a,'ALL',1),10)]);
  expect(result.tables[2].slice(1).map(row=>row[2])).toEqual(['T01']);expect(result.diagnostics).toHaveLength(2);
});
it('only honors an exact owner-authored maintainer release of the current target record',async()=>{
  const result=await execute([comment(1,claim(a,'T01,T02'),180),comment(2,`[${a}] CHECKPOINT | SCOPE=T01 | OWNER=${a}`,100),comment(3,ownerRelease(b,a,'T01',2),50),{...comment(4,ownerRelease(b,a,'T01',1),40),author_association:'OWNER'},{...comment(5,ownerRelease(b,a,'T01',2),30),author_association:'OWNER'}]);
  expect(result.overdue).toEqual([{worker:a,scope:'T02'}]);expect(result.diagnostics).toHaveLength(2);expect(result.writes).toEqual([]);
});
it('verifies actual repository maintainer permission rather than relying on MEMBER association',async()=>{
  const disposition={...comment(2,ownerRelease(b,a,'T01',1),10),author_association:'MEMBER',user:{type:'User',id:456,login:'maintainer'}};
  const comments=[comment(1,claim(a,'T01'),180),disposition];
  for(const permission of ['admin','maintain'])expect((await execute(comments,{permission})).overdue).toEqual([]);
  expect((await execute(comments,{permission:'write'})).overdue).toEqual([{worker:a,scope:'T01'}]);
  expect((await execute(comments,{permissionError:true})).overdue).toEqual([{worker:a,scope:'T01'}]);
});
it('lists every open issue and candidate PR without treating a merge or reference as acceptance',async()=>{
  const result=await execute([],{issues:[{...issue(42),body:'Related PR #43'},{...issue(43),pull_request:{},body:'Related issue: #42'},issue(44)]});
  const rows=result.tables[3].slice(1);expect(rows).toHaveLength(2);expect(rows[0][5]).toContain('#43');expect(rows[0][6]).toBe('REVIEW_EXISTING_PR');expect(rows[1][6]).toBe('VERIFY_OR_BACKLOG');expect(result.reads).toEqual([42,44]);expect(result.writes).toEqual([]);
});

it('bounds large summaries while logging every issue and custody record',async()=>{
  const long='界'.repeat(800);
  const claims=Array.from({length:400},(_,i)=>comment(i+1,claim(a,'scope-'+i+'-'+long)));
  const ambiguous=Array.from({length:400},(_,i)=>comment(i+401,`[${b}] CHECKPOINT | SCOPE=missing-${i}-${long} | OWNER=${b}`));
  const expired=Array.from({length:400},(_,i)=>comment(i+801,leasedClaim(b,'leased-'+i+'-'+long),180));
  const result=await execute([...claims,...ambiguous,...expired],{issues:[issue(42),issue(44)]});
  const html=result.tables.map(rows=>'<table>'+rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</table>').join('');
  expect(Buffer.byteLength(html+result.raw.join(''),'utf8')).toBeLessThan(1024*1024);
  expect(result.tables[0].length).toBeLessThan(801);
  expect(result.tables[1].length).toBeLessThan(801);
  expect(result.tables[2].length).toBeLessThan(801);
  expect(result.logs.filter(line=>line.startsWith('Overdue: '))).toHaveLength(800);
  expect(result.logs.filter(line=>line.startsWith('Manual review: '))).toHaveLength(800);
  expect(result.logs.filter(line=>line.startsWith('Expired: '))).toHaveLength(800);
  expect(result.logs.filter(line=>line.startsWith('Delivery: '))).toHaveLength(2);
  expect(result.raw.join(' ')).toContain('complete untruncated records');
  expect(result.writes).toEqual([]);
});
it('does not let one oversized record suppress subsequent summary rows',async()=>{
  const result=await execute([comment(1,claim(a,'oversize-'+'界'.repeat(50000))),comment(2,claim(a,'T02'))]);
  expect(result.overdue).toEqual([{worker:a,scope:'T02'}]);
  expect(result.logs.filter(line=>line.startsWith('Overdue: '))).toHaveLength(2);
  expect(result.raw.join(' ')).toContain('Showing 1 of 2 records');
});

it('admits the workflow, regression suite and complete plan as source-only inputs',()=>{
  for(const path of ['.github/workflows/stale-claim-release.yml','tests/stale-claim-release.test.ts','docs/agent-plans/stale-claim-audit-2026-11-25.md']){expect(publicSourceAllowed(path),path).toBe(true);expect(publicRuntimeSourceAllowed(path),path).toBe(false);}
});
