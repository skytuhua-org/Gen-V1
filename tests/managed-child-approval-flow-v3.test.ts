import {expect,it} from 'vitest';
import {mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {loadProvenWindowsContainerBackend} from '../packages/workspace/managed-child.ts';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
it.skipIf(process.platform!=='win32')('fails closed instead of throwing for malformed or bounded proof artifacts',async()=>{
 const root=await mkdtemp(join(tmpdir(),'gen-managed-child-proof-')),proofPath=join(root,'proof.json');
 try{
  for(const content of [
   'null',
   '{}',
   '[]',
   JSON.stringify({overall:'PASS',proofKind:'WINDOWS_CONTAINER_PROCESS_NO_NETWORK',source:null}),
   JSON.stringify({overall:'PASS',proofKind:'WINDOWS_CONTAINER_PROCESS_NO_NETWORK',source:{worktreeCleanBeforeProof:true}}),
  ]){
   await writeFile(proofPath,content);
   await expect(loadProvenWindowsContainerBackend({proofPath})).resolves.toBeNull();
  }
  await writeFile(proofPath,' '.repeat(257*1024));
  await expect(loadProvenWindowsContainerBackend({proofPath})).resolves.toBeNull();
 }finally{await rm(root,{recursive:true,force:true});}
});

it.skipIf(process.platform!=='win32')('does not follow a symlinked proof artifact',async()=>{
 const root=await mkdtemp(join(tmpdir(),'gen-managed-child-proof-link-')),target=join(root,'target.json'),proofPath=join(root,'proof.json');
 try{
  await writeFile(target,'null');
  await symlink(target,proofPath,'file');
  await expect(loadProvenWindowsContainerBackend({proofPath})).resolves.toBeNull();
 }finally{await rm(root,{recursive:true,force:true});}
});
