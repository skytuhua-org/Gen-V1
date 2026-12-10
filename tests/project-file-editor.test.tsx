import {expect,it,vi} from 'vitest';
import {ApiError} from '../apps/web/src/api';
import {saveProjectFileEdit} from '../apps/web/src/files/ProjectFileEditor';
import {editSaveText} from '../apps/web/src/files/manual-edit-state';

const saved={sha256:'new-sha',bytes:12,checkpoint:'captured' as const};

it('saves exact edited bytes with BOM, thread custody, expected SHA, and cancellation signal',async()=>{
 const saver=vi.fn(async()=>saved);
 const controller=new AbortController();
 const outcome=await saveProjectFileEdit('/api/project',{
  threadId:'thread-1',path:'docs/a.txt',text:editSaveText(true,'alpha\n'),expectedSha256:'old-sha',signal:controller.signal,
 },saver);
 expect(outcome).toEqual({kind:'saved',sha256:'new-sha'});
 expect(saver).toHaveBeenCalledWith('/api/project',{
  threadId:'thread-1',path:'docs/a.txt',text:'\ufeffalpha\n',expectedSha256:'old-sha',
 },controller.signal);
});

it('omits thread custody for a project-level editor save',async()=>{
 const saver=vi.fn(async()=>saved);
 await saveProjectFileEdit('/api/project',{threadId:null,path:'a.txt',text:'a',expectedSha256:'old'},saver);
 const request=(saver.mock.calls as unknown as [string,Record<string,unknown>][])[0][1];
 expect(request).toEqual({path:'a.txt',text:'a',expectedSha256:'old'});
 expect(request).not.toHaveProperty('threadId');
});

it('classifies a precondition failure as a disk conflict and preserves the observed disk SHA',async()=>{
 const saver=vi.fn(async()=>{throw new ApiError('PRECONDITION_FAILED','stale',{sha256:'disk-sha'});});
 const outcome=await saveProjectFileEdit('/api/project',{threadId:'thread-1',path:'a.txt',text:'edit',expectedSha256:'old'},saver);
 expect(outcome).toEqual({kind:'conflict',sha256:'disk-sha'});
});

it('keeps transient save failures retryable without discarding the draft',async()=>{
 const saver=vi.fn(async()=>{throw new ApiError('HTTP_500','offline');});
 const outcome=await saveProjectFileEdit('/api/project',{threadId:'thread-1',path:'a.txt',text:'edit',expectedSha256:'old'},saver);
 expect(outcome).toEqual({kind:'failed',copy:{text:"Couldn't save. Your changes are kept.",retry:true}});
});

it('classifies an aborted/cancelled save as a kept-draft failure rather than a conflict',async()=>{
 const saver=vi.fn(async()=>{throw new DOMException('The operation was aborted.','AbortError');});
 const outcome=await saveProjectFileEdit('/api/project',{threadId:'thread-1',path:'a.txt',text:'edit',expectedSha256:'old'},saver);
 expect(outcome).toMatchObject({kind:'failed',copy:{retry:true}});
});
