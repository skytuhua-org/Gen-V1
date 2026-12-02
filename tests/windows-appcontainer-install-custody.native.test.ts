import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {checkInstallCustody,defaultInstallCustodyIo,installCustodyPlan,recheckInstallCustody,type InstallCustodyPlan} from '../packages/core/windows-appcontainer-install-custody.ts';

// Opt-in (GEN_M03_NATIVE_CUSTODY=1, elevated Windows runner): real owner/DACL/reparse
// mutations on a throwaway administrator-owned layout under %ProgramFiles%.
const enabled=process.platform==='win32'&&process.env.GEN_M03_NATIVE_CUSTODY==='1';
const sha256=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex');
describe.skipIf(!enabled)('windows-appcontainer install custody on real ACLs',()=>{
  const system32=join(process.env.SystemRoot??'C:/Windows','System32'),icacls=join(system32,'icacls.exe'),cmd=join(system32,'cmd.exe');
  let install='',plan:InstallCustodyPlan,digests:Map<string,string>;
  const files=()=>({launcher:join(install,'bin','launcher.exe'),entry:join(install,'worker','entry.cjs'),node:join(install,'node','node.exe')});
  const problem=()=>checkInstallCustody(plan,defaultInstallCustodyIo);
  beforeAll(async()=>{
    install=await mkdtemp(join(process.env.ProgramFiles!,'gen-m03-custody-'));
    for(const dir of ['bin','worker','node','worker-alt'])await mkdir(join(install,dir));
    const f=files();
    for(const path of [f.launcher,f.entry,f.node,join(install,'worker-alt','entry.cjs')])await writeFile(path,'synthetic');
    execFileSync(icacls,[install,'/setowner','*S-1-5-32-544','/T','/C','/Q']);execFileSync(icacls,[install,'/reset','/T','/C','/Q']);
    plan=installCustodyPlan({launcherPath:f.launcher,workerEntryPath:f.entry,nodePath:f.node,hostRuntime:[]});
    digests=new Map(Object.values(f).map(path=>[path,sha256(path)]));
  },60_000);
  afterAll(async()=>{if(install)await rm(install,{recursive:true,force:true,maxRetries:5});});
  it('accepts the administrator-owned layout, and the recheck agrees',async()=>{
    expect(problem()).toBeNull();
    expect(await recheckInstallCustody(plan,digests,defaultInstallCustodyIo)).toBeNull();
  },60_000);
  it('holds when a non-administrator can write a custody file, and recovers only when the ACE is gone',async()=>{
    execFileSync(icacls,[files().entry,'/grant','*S-1-5-32-545:(M)','/Q']);
    expect(problem()).toMatch(/entry\.cjs grants S-1-5-32-545 rights beyond read/);
    expect(await recheckInstallCustody(plan,digests,defaultInstallCustodyIo)).toMatch(/rights beyond read/);
    execFileSync(icacls,[files().entry,'/remove:g','*S-1-5-32-545','/Q']);
    expect(problem()).toBeNull();
  },60_000);
  it('holds when a custody file is owned by a user account',()=>{
    execFileSync(icacls,[files().node,'/setowner',process.env.USERNAME!,'/Q']);
    try{expect(problem()).toMatch(/node\.exe is not owned/);}finally{execFileSync(icacls,[files().node,'/setowner','*S-1-5-32-544','/Q']);}
    expect(problem()).toBeNull();
  },60_000);
  it('fails the recheck when admin-owned bytes change after approval',async()=>{
    const saved=readFileSync(files().launcher);
    await writeFile(files().launcher,'rewritten');
    try{expect(await recheckInstallCustody(plan,digests,defaultInstallCustodyIo)).toMatch(/launcher\.exe no longer matches/);}finally{await writeFile(files().launcher,saved);}
  },60_000);
  it('holds when a custody directory is swapped for a junction',()=>{
    const worker=join(install,'worker'),moved=join(install,'worker-orig');
    execFileSync(cmd,['/d','/c','move',worker,moved]);
    execFileSync(cmd,['/d','/c','mklink','/J',worker,join(install,'worker-alt')]);
    try{expect(problem()).toMatch(/worker is a reparse point/);}
    finally{execFileSync(cmd,['/d','/c','rmdir',worker]);execFileSync(cmd,['/d','/c','move',moved,worker]);}
    expect(problem()).toBeNull();
  },60_000);
  it('holds per-user and ProgramData layouts (inherited non-administrator write)',async()=>{
    for(const parent of [tmpdir(),process.env.ProgramData!]){
      const dir=await mkdtemp(join(parent,'gen-m03-custody-'));
      try{
        await writeFile(join(dir,'launcher.exe'),'x');
        expect(checkInstallCustody(installCustodyPlan({launcherPath:join(dir,'launcher.exe'),hostRuntime:[]}),defaultInstallCustodyIo)).not.toBeNull();
      }finally{await rm(dir,{recursive:true,force:true});}
    }
  },60_000);
  it('holds when a node_modules lookup folder above the bound files is user-owned or user-writable',async()=>{
    const folder=join(install,'node_modules');
    await mkdir(folder);
    execFileSync(icacls,[folder,'/setowner','*S-1-5-32-544','/Q']);execFileSync(icacls,[folder,'/reset','/Q']);
    try{
      expect(problem()).toBeNull();
      execFileSync(icacls,[folder,'/grant','*S-1-5-32-545:(OI)(CI)(M)','/Q']);
      expect(problem()).toMatch(/Module lookup folder .*node_modules grants S-1-5-32-545 rights beyond read/);
      execFileSync(icacls,[folder,'/remove:g','*S-1-5-32-545','/Q']);
      execFileSync(icacls,[folder,'/setowner',process.env.USERNAME!,'/Q']);
      expect(problem()).toMatch(/Module lookup folder .*node_modules is not owned/);
    }finally{await rm(folder,{recursive:true,force:true});}
    expect(problem()).toBeNull();
  },60_000);
  it('fails closed when a custody path does not exist',()=>{
    expect(checkInstallCustody(installCustodyPlan({launcherPath:join(install,'bin','missing.exe'),hostRuntime:[]}),defaultInstallCustodyIo)).toMatch(/does not exist/);
  },60_000);
});
