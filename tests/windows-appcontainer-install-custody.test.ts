import {describe, expect, it} from 'vitest';
import type {SecuredObject} from '../packages/core/windows-appcontainer-approval-host.ts';
import {ancestorProblem, installCustodyPlan, installCustodyProblem, recheckInstallCustody, type InstallCustodyIo} from '../packages/core/windows-appcontainer-install-custody.ts';

const ADMINS='S-1-5-32-544',SYSTEM='S-1-5-18',USERS='S-1-5-32-545',AAP='S-1-15-2-1',CREATOR_OWNER='S-1-3-0',USER='S-1-5-21-1-2-3-1001';
const w=(path:string)=>path.replaceAll('/',String.fromCharCode(92));
const READ=0x1200a9,FULL=0x1f01ff;
const ace=(sid:string,rights:number,flags:{inheritOnly?:boolean;objectInherit?:boolean}={})=>({sid,allow:true,rights,inheritOnly:!!flags.inheritOnly,objectInherit:!!flags.objectInherit});
const admin=(path:string,extra:SecuredObject['entries']=[]):SecuredObject=>({path,exists:true,ownerSid:ADMINS,entries:[ace(SYSTEM,FULL),ace(ADMINS,FULL),ace(USERS,READ),ace(AAP,READ),...extra]});
const PLAN=installCustodyPlan({launcherPath:w('C:/Program Files/Gen/appcontainer/launcher.exe'),workerEntryPath:w('C:/Program Files/Gen/worker/entry.cjs'),nodePath:w('C:/Program Files/Gen/node/node.exe'),hostRuntime:[]});
const layout=(over:Record<string,Partial<SecuredObject>>={},plan=PLAN)=>[...[...plan.custody,...plan.ancestors].map(path=>({...(path===w('C:/')?admin(path,[ace(USERS,0x6),ace(CREATOR_OWNER,0x10000000,{inheritOnly:true})]):admin(path)),...over[path]})),...plan.moduleLookup.map(path=>({path,exists:false,...over[path]}))];

describe('windows-appcontainer install custody (synthetic descriptions)',()=>{
  it('plans each bound file, its directory and every ancestor to the volume root',()=>{
    expect(PLAN.custody).toEqual(expect.arrayContaining([w('C:/Program Files/Gen/appcontainer/launcher.exe'),w('C:/Program Files/Gen/appcontainer'),w('C:/Program Files/Gen/node/node.exe')]));
    expect(PLAN.ancestors).toEqual(expect.arrayContaining([w('C:/Program Files/Gen'),w('C:/Program Files'),w('C:/')]));
    expect(()=>installCustodyPlan({launcherPath:w('C:/Gen/../x/launcher.exe'),hostRuntime:[]})).not.toThrow();
    expect(()=>installCustodyPlan({launcherPath:w('//server/share/launcher.exe'),hostRuntime:[]})).toThrow(/drive-absolute/);
  });
  it('accepts an administrator-owned layout readable by Users and ALL APPLICATION PACKAGES',()=>{
    expect(installCustodyProblem(PLAN,layout())).toBeNull();
  });
  it('holds a per-user install: user-owned or user-writable objects fail',()=>{
    expect(installCustodyProblem(PLAN,layout({[w('C:/Program Files/Gen/appcontainer')]:{ownerSid:USER}}))).toMatch(/not owned/);
    expect(installCustodyProblem(PLAN,layout({[w('C:/Program Files/Gen/node/node.exe')]:{entries:[ace(USER,FULL)]}}))).toMatch(/rights beyond read/);
    expect(installCustodyProblem(PLAN,layout({[w('C:/Program Files/Gen/worker')]:{entries:[ace(USERS,READ|0x2)]}}))).toMatch(/rights beyond read/);
    expect(installCustodyProblem(PLAN,layout({[w('C:/Program Files/Gen/worker')]:{entries:[ace(CREATOR_OWNER,FULL)]}}))).toMatch(/rights beyond read/);
    expect(installCustodyProblem(PLAN,layout({[w('C:/Program Files/Gen/worker')]:{entries:[ace(CREATOR_OWNER,FULL,{inheritOnly:true})]}}))).toBeNull();
  });
  it('rejects reparse points and missing or undescribed objects anywhere on the path',()=>{
    expect(installCustodyProblem(PLAN,layout({[w('C:/Program Files')]:{reparsePoint:true}}))).toMatch(/reparse point/);
    expect(installCustodyProblem(PLAN,layout({[w('C:/Program Files/Gen/appcontainer/launcher.exe')]:{reparsePoint:true}}))).toMatch(/reparse point/);
    expect(installCustodyProblem(PLAN,layout({[w('C:/Program Files/Gen/node/node.exe')]:{exists:false}}))).toMatch(/does not exist/);
    expect(installCustodyProblem(PLAN,layout().filter(object=>object.path!==w('C:/Program Files')))).toMatch(/could not be described/);
  });
  it('lets ancestors grant add-file/add-subdirectory but nothing that renames or re-permissions a child',()=>{
    expect(ancestorProblem(admin(w('C:/'),[ace(USERS,0x6)]))).toBeNull();
    expect(ancestorProblem(admin(w('C:/'),[ace(USERS,0x40)]))).toMatch(/rights beyond read/);
    expect(ancestorProblem(admin(w('C:/'),[ace(USERS,0x10000)]))).toMatch(/rights beyond read/);
    expect(ancestorProblem(admin(w('C:/'),[ace(USERS,0x40000)]))).toMatch(/rights beyond read/);
    expect(ancestorProblem({...admin(w('C:/Users')),ownerSid:USER})).toMatch(/not owned/);
  });
  it('applies the full custody rule to every folder inside the host root, the looser rule only above it',()=>{
    const host=installCustodyPlan({launcherPath:w('C:/Program Files/Gen/appcontainer/launcher.exe'),hostRoot:w('C:/Program Files/Gen/host'),hostRuntime:[w('C:/Program Files/Gen/host/apps/server/main.ts'),w('C:/Program Files/Gen/host/packages/core/windows-appcontainer-backend.ts')]});
    expect(host.custody).toEqual(expect.arrayContaining([w('C:/Program Files/Gen/host'),w('C:/Program Files/Gen/host/apps'),w('C:/Program Files/Gen/host/apps/server'),w('C:/Program Files/Gen/host/packages'),w('C:/Program Files/Gen/host/packages/core')]));
    expect([...host.ancestors].sort()).toEqual([w('C:/'),w('C:/Program Files'),w('C:/Program Files/Gen')]);
    expect(installCustodyProblem(host,layout({},host))).toBeNull();
    for(const folder of ['C:/Program Files/Gen/host','C:/Program Files/Gen/host/packages','C:/Program Files/Gen/host/apps'])
      expect(installCustodyProblem(host,layout({[w(folder)]:{entries:[ace(USERS,0x6)]}},host)),folder).toMatch(/rights beyond read/);
    expect(installCustodyProblem(host,layout({[w('C:/Program Files/Gen')]:{entries:[ace(USERS,0x6)]}},host))).toBeNull();
    expect(installCustodyPlan({launcherPath:w('C:/Program Files/Gen/appcontainer/launcher.exe'),hostRoot:w('C:/Program Files/Gen/host'),hostRuntime:[]}).custody).not.toContain(w('C:/Program Files/Gen/host'));
  });
  it('requires every node_modules lookup folder and Node global folder to be absent or administrator-custodied',()=>{
    const host=installCustodyPlan({launcherPath:w('C:/Program Files/Gen/appcontainer/launcher.exe'),workerEntryPath:w('C:/Program Files/Gen/worker/entry.cjs'),hostRoot:w('C:/Program Files/Gen/host'),hostRuntime:[w('C:/Program Files/Gen/host/apps/server/main.ts')],moduleGlobalFolders:[w('C:/Users/u/.node_modules'),w('C:/Users/u/.node_libraries')]});
    expect(host.moduleLookup).toEqual(expect.arrayContaining([w('C:/node_modules'),w('C:/Program Files/node_modules'),w('C:/Program Files/Gen/node_modules'),w('C:/Program Files/Gen/host/node_modules'),w('C:/Program Files/Gen/host/apps/server/node_modules'),w('C:/Program Files/Gen/worker/node_modules'),w('C:/Users/u/.node_modules'),w('C:/Users/u/.node_libraries')]));
    expect(installCustodyProblem(host,layout({},host))).toBeNull();
    expect(installCustodyProblem(host,layout({[w('C:/Program Files/Gen/host/node_modules')]:admin(w('C:/Program Files/Gen/host/node_modules'))},host))).toBeNull();
    expect(installCustodyProblem(host,layout({[w('C:/node_modules')]:{...admin(w('C:/node_modules')),ownerSid:USER}},host))).toMatch(/Module lookup folder .*node_modules is not owned/);
    expect(installCustodyProblem(host,layout({[w('C:/Program Files/Gen/host/node_modules')]:admin(w('C:/Program Files/Gen/host/node_modules'),[ace(USERS,0x6)])},host))).toMatch(/Module lookup folder .*rights beyond read/);
    expect(installCustodyProblem(host,layout({[w('C:/Program Files/Gen/host/node_modules')]:{...admin(w('C:/Program Files/Gen/host/node_modules')),reparsePoint:true}},host))).toMatch(/reparse point/);
    expect(installCustodyProblem(host,layout({[w('C:/Users/u/.node_modules')]:{...admin(w('C:/Users/u/.node_modules')),ownerSid:USER}},host))).toMatch(/not owned/);
    expect(installCustodyProblem(host,layout({},host).filter(object=>object.path!==w('C:/node_modules')))).toMatch(/could not be described/);
  });
  it('rechecks custody and every bound digest, failing closed when either cannot be confirmed',async()=>{
    const digests=new Map([[w('C:/Program Files/Gen/node/node.exe'),'a'.repeat(64)]]);
    const io=(over:Partial<InstallCustodyIo>={}):InstallCustodyIo=>({hostRuntimePaths:()=>[],describe:()=>layout(),describeAsync:async()=>layout(),sha256Async:async()=>'a'.repeat(64),...over});
    expect(await recheckInstallCustody(PLAN,digests,io())).toBeNull();
    expect(await recheckInstallCustody(PLAN,digests,io({sha256Async:async()=>'b'.repeat(64)}))).toMatch(/no longer matches/);
    expect(await recheckInstallCustody(PLAN,digests,io({describeAsync:async()=>layout({[w('C:/Program Files/Gen')]:{entries:[ace(USER,FULL)]}})}))).toMatch(/rights beyond read/);
    expect(await recheckInstallCustody(PLAN,digests,io({describeAsync:async()=>{throw new Error('timeout');}}))).toMatch(/could not be re-verified/);
    expect(await recheckInstallCustody(PLAN,digests,io({sha256Async:async()=>{throw new Error('EBUSY');}}))).toMatch(/could not be re-verified/);
  });
});
