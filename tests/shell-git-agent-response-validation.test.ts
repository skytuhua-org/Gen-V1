import {expect,it} from 'vitest';
import {GitHistoryCommitDetailSchema,GitHistoryPageSchema,GitHistoryPatchSchema} from '../packages/contracts/code-review.ts';
import {gitSyncResultSchema} from '../packages/contracts/workspace-sync.ts';

const oid='a'.repeat(40),digest='b'.repeat(64),comparisonId='c'.repeat(64);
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
