import {afterEach,expect,it,vi} from 'vitest';
import {getAgentFollowUpTarget,getAgentInputTicket} from '../apps/web/src/agent-input-api';
import {AgentInputTicketSchema} from '../packages/contracts/agent-input.ts';
import {GitHistoryCommitDetailSchema,GitHistoryPageSchema,GitHistoryPatchSchema} from '../packages/contracts/code-review.ts';
import {gitSyncResultSchema} from '../packages/contracts/workspace-sync.ts';

vi.mock('../apps/web/src/api',()=>{
 const read=async(response:Response)=>response.json();
 return {
  authenticated:(action:()=>unknown)=>action(),
  command:vi.fn(),
  read,
  getJson:(url:string,signal?:AbortSignal)=>fetch(url,{credentials:'same-origin',cache:'no-store',...(signal?{signal}:{})}).then(read),
  postJson:(url:string,body:unknown={},signal?:AbortSignal)=>fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':'csrf'},body:JSON.stringify(body),...(signal?{signal}:{})}).then(read),
 };
});

afterEach(()=>vi.unstubAllGlobals());

const oid='a'.repeat(40),digest='b'.repeat(64),comparisonId='c'.repeat(64);
const run={runId:'run-001',epoch:1};
const target={
 authority:'personal',parentThreadId:'thread-parent',jobId:'job-001',parentRun:run,
 childRun:{...run,runId:'run-child',threadId:'thread-child'},
};
const ticket={
 ...(({authority,...rest})=>rest)(target),id:'input-001',messageId:'message-001',status:'queued',
 createdAt:'2026-12-05T22:00:00.000Z',updatedAt:'2026-12-05T22:00:00.000Z',
};
const comparisonFile={path:'src/example.ts',status:'M',untracked:false,additions:1,deletions:1};
const page={
 snapshotId:digest,branch:'main',headOid:oid,upstreamRef:'origin/main',
 commits:[{oid,subject:'Fixture commit',author:'Fixture author',authoredAt:'2026-11-10T18:42:00Z',filesChanged:1,pushState:'unknown'}],nextCursor:null,
};
const detail={comparisonId,oid,parentOid:null,basis:'root',files:[comparisonFile],filesTruncated:false};
const patch={comparisonId,file:comparisonFile,state:'text',text:'--- a/src/example.ts\n+++ b/src/example.ts\n'};
const sync={
 branch:'main',head:oid,revision:digest,remote:{name:'origin',repo:'owner/repo'},
 upstream:{ref:'refs/remotes/origin/main',short:'origin/main',oid},ahead:0,behind:1,state:'behind',
 lastFetchedAt:'2026-12-05T22:00:00.000Z',blockers:[],
};

it('validates agent follow-up targets and input tickets at the browser boundary',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(target))));
 await expect(getAgentFollowUpTarget('thread-parent','job-001')).resolves.toEqual(target);
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(ticket))));
 await expect(getAgentInputTicket('thread-parent','input-001')).resolves.toEqual(ticket);
});

it.each(['foreign-shape','missing-run','bad-status'])('rejects malformed agent input responses: %s',async kind=>{
 const value=structuredClone(ticket) as Record<string,unknown>;
 if(kind==='foreign-shape')value.unexpected=true;
 if(kind==='missing-run')delete value.parentRun;
 if(kind==='bad-status')value.status='done';
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(value))));
 await expect(getAgentInputTicket('thread-parent','input-001')).rejects.toThrow('agent input response is invalid');
 expect(AgentInputTicketSchema.safeParse(ticket).success).toBe(true);
});

it('accepts canonical Git sync and history evidence shapes',()=>{
 expect(gitSyncResultSchema.parse(sync)).toEqual(sync);
 expect(GitHistoryPageSchema.parse(page)).toEqual(page);
 expect(GitHistoryCommitDetailSchema.parse(detail)).toEqual(detail);
 expect(GitHistoryPatchSchema.parse(patch)).toEqual(patch);
});

it.each(['oversized-page','invalid-oid','foreign-detail','oversized-patch'])('rejects malformed Git history evidence: %s',kind=>{
 if(kind==='oversized-page')expect(GitHistoryPageSchema.safeParse({...page,commits:Array.from({length:51},()=>page.commits[0])}).success).toBe(false);
 if(kind==='invalid-oid')expect(GitHistoryPageSchema.safeParse({...page,commits:[{...page.commits[0],oid:'not-an-oid'}]}).success).toBe(false);
 if(kind==='foreign-detail')expect(GitHistoryCommitDetailSchema.safeParse({...detail,unexpected:true}).success).toBe(false);
 if(kind==='oversized-patch')expect(GitHistoryPatchSchema.safeParse({...patch,text:'x'.repeat(256*1024+1)}).success).toBe(false);
});
