import {lstat,readdir,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {backendError} from './windows-container-command.ts';

const MAX_MOUNT_SCAN_FILES=200_000;
const MAX_MOUNT_SCAN_DIRECTORIES=30_000;

export interface MountSpec{hostPath:string;containerPath:string;writable:boolean;kind:'read'|'write'|'payload'}

export async function pathExistsDirectory(path:string):Promise<boolean>{
  try{return (await stat(path)).isDirectory();}catch{return false;}
}

/** A Windows hardlink is another host name for the same bytes. Bind-mounting
 * a directory otherwise smuggles outside host bytes into the container, so a
 * multi-link regular file anywhere in an admitted root fails closed. Reparse
 * points are not followed here: inside the container they resolve in the
 * container namespace, not as host aliases. */
export async function assertSingleLinkMountTree(root:string):Promise<void>{
  let files=0,directories=0;
  const walk=async(directory:string):Promise<void>=>{
    if(++directories>MAX_MOUNT_SCAN_DIRECTORIES)backendError('RESOURCE_LIMIT','Execution root exceeds the directory scan limit.');
    const entries=await readdir(directory,{withFileTypes:true});
    for(const entry of entries){
      const path=join(directory,entry.name);
      if(entry.isSymbolicLink())continue;
      if(entry.isDirectory()){await walk(path);continue;}
      if(!entry.isFile())continue;
      if(++files>MAX_MOUNT_SCAN_FILES)backendError('RESOURCE_LIMIT','Execution root exceeds the file scan limit.');
      const info=await lstat(path,{bigint:true});
      if(info.nlink>1n)backendError('CAPABILITY_DENIED','Execution roots cannot contain hardlinked files because a Windows bind mount would expose the aliased host bytes.');
    }
  };
  await walk(root);
}
export async function assertSingleLinkMounts(mounts:readonly MountSpec[]):Promise<void>{
  const checked=new Set<string>();
  for(const mount of mounts){
    const key=resolve(mount.hostPath).toLowerCase();
    if(checked.has(key))continue;
    checked.add(key);
    await assertSingleLinkMountTree(mount.hostPath);
  }
}
