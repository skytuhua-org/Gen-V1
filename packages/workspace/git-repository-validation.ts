import {lstat,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {HarnessError} from '../contracts/index.ts';
import {readBoundFile} from '../core/file-access.ts';

export interface GitRepositoryWorktreeBinding {
 gitDirectory:string;
 commonDirectory:string;
}

export async function validateGitRepositoryMetadata(path:string,workspace?:GitRepositoryWorktreeBinding){
 const dot=join(path,'.git'),info=await lstat(dot);let common=dot;
 if(workspace){if(!info.isFile()||info.nlink!==1)throw new HarnessError('CAPABILITY_DENIED','Managed Git binding changed.');const text=(await readBoundFile(dot,4096)).toString().trim();if(text!=='gitdir: '+workspace.gitDirectory.replaceAll('\\','/')){
   if(text!=='gitdir: '+workspace.gitDirectory)throw new HarnessError('CAPABILITY_DENIED','Managed worktree metadata changed.');
  }common=workspace.commonDirectory;const back=(await readBoundFile(join(workspace.gitDirectory,'gitdir'),4096)).toString().trim();const canonicalExisting=async(value:string)=>{const resolved=resolve(await realpath(value));return process.platform==='win32'?resolved.toLowerCase():resolved;};if(await canonicalExisting(back)!==await canonicalExisting(dot)||await canonicalExisting(resolve(workspace.gitDirectory,'../..'))!==await canonicalExisting(common)||(await readBoundFile(join(workspace.gitDirectory,'commondir'),4096)).toString().trim()!=='../..')throw new HarnessError('CAPABILITY_DENIED','Managed worktree family changed.');
 }else if(!info.isDirectory()||info.isSymbolicLink())throw new HarnessError('CAPABILITY_DENIED','Only ordinary repositories and verified application-managed worktrees are supported.');
 const config=(await readBoundFile(join(common,'config'),1024*1024)).toString().replace(/\\\r?\n/g,'');if(/\[\s*(?:include(?:if)?|filter|extensions)(?:\s|["\]])/i.test(config))throw new HarnessError('CAPABILITY_DENIED','Repository config redirects and executable filters are unsupported.');
 for(const file of ['objects/info/alternates','objects/info/http-alternates'])try{await lstat(join(common,file));throw new HarnessError('CAPABILITY_DENIED','Alternate object stores are unsupported.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 return{common,gitDirectory:workspace?.gitDirectory??common};
}
