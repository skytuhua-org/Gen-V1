import * as fsPromises from 'node:fs/promises';
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm,copyFile,readFile,readdir,truncate,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {ChildProcess,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {snapshot,compare} from '../scripts/rc-review/profile-manifest.ts';
import {flagsOff} from '../scripts/rc-review/flags-off.ts';
import {hash,pnpm,run,sha} from '../scripts/rc-review/common.ts';
import {archiveProfile,restoreProfile} from '../scripts/rc-review/profile-archive.ts';
import {assertCleanLifecycle,collectNativeVerification,installedEvidenceDirectories,parseInterruptMs,runRcReview,waitForSetupProcess} from '../scripts/rc-review/run-rc-review.ts';
import {compareNativeGeometry,reattachNotes} from '../scripts/rc-review/upgrade-check.ts';
import {closeInstalledSession,withInstalledSessionCleanup} from '../scripts/rc-review/installed-session.ts';

vi.mock('node:fs/promises',async importOriginal=>({...await importOriginal<typeof import('node:fs/promises')>()}));

const roots:string[]=[];
it.each([1,2])('does not publish a profile snapshot if a listed directory disappears on pass %s',async(pass)=>{
 const root=await mkdtemp(join(tmpdir(),'rc-snapshot-race-'));roots.push(root);
 const profile=join(root,'profile'),host=join(root,'host'),sub=join(host,'captured');
 await mkdir(profile);await mkdir(sub,{recursive:true});await writeFile(join(sub,'note.txt'),'fixture');
 const original=fsPromises.readdir;let visits=0;
 const spy=vi.spyOn(fsPromises,'readdir').mockImplementation(((...args:Parameters<typeof fsPromises.readdir>)=>{
  if(args[0]===sub&&++visits===pass)return Promise.reject(Object.assign(new Error('Listed directory disappeared'),{code:'ENOENT'}));
  return original(...args);
 }) as typeof fsPromises.readdir);
 try{await expect(snapshot(profile,host)).rejects.toMatchObject({code:'ENOENT'});}
 finally{spy.mockRestore();}
});
it('rejects overflowed interruption delays before scheduling and keeps supported positive integers',()=>{for(const value of ['2147483648','999999999999','0','-5','1.5','abc'])expect(()=>parseInterruptMs(value)).toThrow('Invalid --interrupt-ms');for(const value of ['1','500','2147483647'])expect(parseInterruptMs(value)).toBe(Number(value));});
it('proves Node coerces an overflowed timer delay to 1 ms with a synthetic timer-only probe',async()=>{const started=Date.now(),output=await run(process.execPath,['-e','setTimeout(()=>console.log("fired"),2147483648)'],{capture:true});expect(output).toBe('fired');expect(Date.now()-started).toBeLessThan(15000);});
const runningChild=()=>({exitCode:null,signalCode:null}) as ChildProcess;
it('keeps the installed RC action and teardown failures together',async()=>{
 const actionError=Error('installed action failed'),cleanupError=Error('teardown failed'),cleanup=vi.fn(async()=>{throw cleanupError;});
 const failure=await withInstalledSessionCleanup(async()=>{throw actionError;},cleanup).catch(error=>error);
 expect(cleanup).toHaveBeenCalledOnce();
 expect(failure).toBeInstanceOf(AggregateError);
 expect((failure as AggregateError).errors).toEqual([actionError,cleanupError]);
 expect((failure as AggregateError).message).toMatch(/installed action failed.*teardown failed/);
 await expect(withInstalledSessionCleanup(async()=>{throw null;},async()=>{})).rejects.toBeNull();
 await expect(withInstalledSessionCleanup(async()=>{},cleanup)).rejects.toBe(cleanupError);
});
it('still runs owned child cleanup when the browser session close rejects',async()=>{let terminated=false;await expect(closeInstalledSession(true,{close:()=>Promise.reject(Error('close failed'))},runningChild(),async()=>{terminated=true;})).rejects.toThrow('close failed');expect(terminated).toBe(true);});
it('keeps close and termination failures observable together',async()=>{let terminated=false;const failure=await closeInstalledSession(true,{close:()=>Promise.reject(Error('close failed'))},runningChild(),async()=>{terminated=true;throw Error('terminate failed');}).catch(error=>error);expect(terminated).toBe(true);expect(failure).toBeInstanceOf(AggregateError);expect((failure as AggregateError).errors.map(String)).toEqual([expect.stringContaining('close failed'),expect.stringContaining('terminate failed')]);});
it('skips termination once the child already exited and leaves an unverified browser session untouched',async()=>{let terminated=false,closed=false;const browser={close:()=>{closed=true;return Promise.reject(Error('must not run'));}};await closeInstalledSession(false,browser,{exitCode:0,signalCode:null} as ChildProcess,async()=>{terminated=true;});expect(terminated).toBe(false);expect(closed).toBe(false);});
it('bounds RC profile file lookups and preserves first matches within each exact root',()=>{
 const base={version:2 as const,identifiers:{appId:null,profile:'profile',host:'host',accounts:[]},entities:{},counts:{}};
 const file=(root:string,path:string,sha256='same')=>({root,path,bytes:1,sha256});
 const before=Array.from({length:1200},(_,i)=>file('profile','projects/file-'+i));
 let reads=0;
 const after=before.map(({root,path,bytes,sha256})=>({root,get path(){reads++;return path;},bytes,sha256}));
 const owner=before[0]!;
 const result=compare({...base,files:[...before,file('host',owner.path,'old')]},
  {...base,files:[file('host',owner.path,'new'),...after,file('profile',owner.path,'duplicate')]});
 expect(result.changedFiles).toEqual([{...file('host',owner.path,'old'),afterBytes:1,afterSha256:'new'}]);
 expect(result.missingFiles).toEqual([]);
 expect(reads).toBeLessThanOrEqual(2400);
});
it('accepts notes reattachment with an empty reply or destroyed sender but propagates live-window errors',async()=>{await reattachNotes(async()=>undefined,()=>true);const closed=Error('Target page, context or browser has been closed');await reattachNotes(async()=>{throw closed;},()=>true);await expect(reattachNotes(async()=>{throw closed;},()=>false)).rejects.toBe(closed);});
it('compares native geometry in one API space without throwing on a mismatch',()=>{const expected={left:80,top:80,width:1100,height:780};expect(compareNativeGeometry(expected,expected).status).toBe('passed');expect(compareNativeGeometry(expected,{left:72,top:80,width:1116,height:788}).status).toBe('passed');expect(compareNativeGeometry(expected,{...expected,left:113}).status).toBe('failed');expect(compareNativeGeometry(expected,undefined).status).toBe('failed');expect(compareNativeGeometry({},expected).status).toBe('failed');});
it('removes a previous phase success before a failed retry can reuse it',async()=>{
 const {root}=await fixture(),current=join(root,'flags-phase.json'),other=join(root,'upgrade-phase.json'),attempt=JSON.stringify({phase:'flags',passed:true,candidate:'old'});
 await writeFile(current,attempt);await writeFile(other,'other phase evidence');
 await expect(runRcReview({phase:'flags',out:root,build:join(root,'missing-build.json')})).rejects.toMatchObject({code:'ENOENT'});
 await expect(readFile(current,'utf8')).rejects.toMatchObject({code:'ENOENT'});
 expect(await readFile(join(root,'flags-last-success.json'),'utf8')).toBe(attempt);
 expect(await readFile(other,'utf8')).toBe('other phase evidence');
 const install=join(root,'install'),core=join(install,'resources/host/packages/core'),build=join(root,'build.json'),fixtureFile=join(root,'build-input');
 await mkdir(core,{recursive:true});for(const file of ['capability-flags.ts','host-flags.ts'])await copyFile(join('packages/core',file),join(core,file));
 await writeFile(fixtureFile,'synthetic candidate descriptor');const descriptor={path:fixtureFile,sha256:await hash(fixtureFile)};
 await writeFile(build,JSON.stringify({commit:'retry',setup:descriptor,buildManifest:descriptor}));
 const quiet=vi.spyOn(console,'log').mockImplementation(()=>{});
 vi.stubEnv('APPDATA',root);vi.stubEnv('LOCALAPPDATA',root);
 try{await runRcReview({phase:'flags',out:root,build,install});}finally{vi.unstubAllEnvs();quiet.mockRestore();}
 expect(JSON.parse(await readFile(current,'utf8'))).toMatchObject({phase:'flags',passed:true,candidate:'retry'});
 expect(await readFile(join(root,'flags-last-success.json'),'utf8')).toBe(attempt);
});
it('keeps the native subprocess failure when diagnostic receipt collection fails',async()=>{
 const failed=Object.assign(Error('verifier exited 2'),{stdout:'not a receipt',exitCode:2});
 const parse=Error('unreadable receipt'),collect=vi.fn(async()=>{throw parse;}),capture=async()=>{throw failed;};
 await expect(collectNativeVerification(capture,collect)).rejects.toBe(failed);
 expect(collect).toHaveBeenCalledWith('not a receipt',false);
 await expect(collectNativeVerification(async()=>'{receipt}',collect)).rejects.toBe(parse);
 expect(collect).toHaveBeenLastCalledWith('{receipt}',true);
});
it('rethrows the original failure after a successful best-effort receipt and skips empty stdout',async()=>{
 const primary=Object.assign(new Error('verify exited 2'),{stdout:'partial log'}),collect=vi.fn(async()=>{});
 await expect(collectNativeVerification(async()=>{throw primary;},collect)).rejects.toBe(primary);
 expect(collect).toHaveBeenCalledExactlyOnceWith('partial log',false);
 const empty=new Error('no stdout');
 await expect(collectNativeVerification(async()=>{throw empty;},collect)).rejects.toBe(empty);
 expect(collect).toHaveBeenCalledTimes(1);
});
it('requires candidate-bound completed cleanup and explicit opt-in after a failed clean lifecycle',()=>{const receipt={passed:true,setupSha256:'candidate',memoryRetentionRequested:true,cleanup:{status:'uninstalled-owned-installation'}};expect(()=>assertCleanLifecycle(receipt,'candidate')).not.toThrow();expect(()=>assertCleanLifecycle({...receipt,passed:false},'candidate')).toThrow('explicit');expect(()=>assertCleanLifecycle({...receipt,passed:false},'candidate',true)).not.toThrow();for(const invalid of [{},{...receipt,setupSha256:'other'},{...receipt,cleanup:{status:'preserved-for-inspection'}}])expect(()=>assertCleanLifecycle(invalid,'candidate',true)).toThrow('candidate-bound');});
it('finds current and legacy installed evidence directories without accepting lookalikes',async()=>{
 const {root}=await fixture(),legacy=join(root,'.harness-desktop-installed','run-owned'),modern=join(root,'.harness-e-abcdef123456');
 await mkdir(legacy,{recursive:true});await mkdir(modern);await mkdir(join(root,'.harness-e-abcdef1234567'));await mkdir(join(root,'.harness-e-ABCDEF123457'));await mkdir(join(root,'.harness-other'));await writeFile(join(root,'.harness-e-000000000000'),'file, not directory');
 expect(await installedEvidenceDirectories(root)).toEqual([legacy,modern].sort());
});
it('retains captured failure output for review evidence',async()=>{await expect(run(process.execPath,['-e',"console.log('failure evidence');process.exit(3)"],{capture:true})).rejects.toMatchObject({stdout:'failure evidence',exitCode:3});});
it('keeps an early child stdin closure in the RC subprocess result',async()=>{
 const probe=`import {run} from './scripts/rc-review/common.ts';
 for(const exit of [0, 3]) {
  try {await run(process.execPath,['-e','process.exit('+exit+')'],{capture:true,input:'x'.repeat(4*1024*1024)});console.log('misreported success');}
  catch(error){console.log(error.exitCode+':'+error.message);}
 }`;
 const result=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',probe],{timeout:8000});
 expect(result.stdout).toContain('0:RC subprocess did not accept its input');
 expect(result.stdout).toContain('exited 3');
},10000);
it('refuses outdated manifest versions before comparison or restore writes',async()=>{const {root,profile,host}=await fixture(),before=await snapshot(profile,host),old=structuredClone(before);Reflect.set(old,'version',1);expect(()=>compare(old,before)).toThrow('re-snapshot needed');expect(()=>compare(before,old)).toThrow('re-snapshot needed');const seed=join(root,'seed.json'),manifest=join(root,'old.json'),archive=join(root,'archive');await writeFile(seed,'{}');await writeFile(manifest,JSON.stringify(before));await archiveProfile(profile,host,seed,manifest,archive);const oldBytes=JSON.stringify(old),inventoryPath=join(archive,'archive.json'),inventory=JSON.parse(await readFile(inventoryPath,'utf8'));await writeFile(join(archive,'pre-upgrade-manifest.json'),oldBytes);await writeFile(inventoryPath,JSON.stringify({...inventory,manifestSha256:sha(oldBytes)}));await expect(restoreProfile(archive,profile,host,join(root,'refused'))).rejects.toThrow('re-snapshot needed');expect(await readdir(profile)).toEqual([]);expect(await readdir(host)).toEqual([]);});
async function fixture(){const root=await mkdtemp(join(tmpdir(),'rc-manifest-'));roots.push(root);const profile=join(root,'GenerativeHarnessDesktop'),host=join(root,'GenerativeHarness');await mkdir(profile);await mkdir(host);return {root,profile,host};}
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})))});
it.each([0,3])('preserves split UTF-8 in captured RC subprocess output (exit %i)',async exitCode=>{
 const probe='process.stdout.write(Buffer.from([0xe8]));setTimeout(()=>{process.stdout.write(Buffer.from([0xb3,0x87]),()=>{process.exitCode='+exitCode+';});},200);';
 const result=run(process.execPath,['-e',probe],{capture:true});
 if(exitCode===0)await expect(result).resolves.toBe('資');
 else await expect(result).rejects.toMatchObject({stdout:'資',exitCode});
});

const emptySnapshot=(entities:Record<string,{id:string;sha256:string;count?:number}[]>,databases?:Parameters<typeof compare>[0]['databases'])=>({version:2,identifiers:{appId:null,profile:'p',host:'h',accounts:[]},files:[],entities,databases,counts:{}}) as Parameters<typeof compare>[0];
it('does not rescan every current row for each prior entity or table row',()=>{const size=64;let accesses=0;const counted=(id:string)=>({sha256:'s-'+id,get id(){accesses++;return id;}});
 const entities=[...Array(size)].map((_,index)=>counted('row-'+index));accesses=0;expect(compare(emptySnapshot({thread:entities}),emptySnapshot({thread:entities})).passed).toBe(true);expect(accesses).toBeLessThanOrEqual(size*4);
 const rows=[...Array(size)].map((_,index)=>counted('cell-'+index)),databases=()=>[{root:'host',path:'data.sqlite',tables:{entries:size},rows:{entries:rows}}];accesses=0;expect(compare(emptySnapshot({},databases()),emptySnapshot({},databases())).passed).toBe(true);expect(accesses).toBeLessThanOrEqual(size*4);});

it('compares every SQLite row without rescanning the whole current table',()=>{
 const rows=Array.from({length:1024},(_,id)=>({id:String(id),sha256:'digest',count:2}));
 const changed=rows.slice(1).reverse();changed[0]={...changed[0],sha256:'changed'};changed[1]={...changed[1],count:1};
 let reads=0;const current=new Proxy(changed,{get(target,key,receiver){if(typeof key==='string'&&/^\d+$/.test(key))reads++;return Reflect.get(target,key,receiver);}});
 const manifest=(records:typeof rows)=>({version:2 as const,identifiers:{appId:null,profile:'profile',host:'host',accounts:[]},files:[],entities:{},counts:{},databases:[{root:'host',path:'local.sqlite',tables:{messages:records.length},rows:{messages:records}}]});
 const result=compare(manifest(rows),manifest(current));
 expect(result.passed).toBe(false);
 expect(result.rowLosses.map(row=>[row.id,row.reason])).toEqual([['0','Row missing'],['1022','Row missing'],['1023','Row changed']]);
 expect(reads).toBeLessThanOrEqual(2*rows.length);
});
it('inventories empty profiles without inventing a database or app identity',async()=>{const {profile,host}=await fixture();const value=await snapshot(profile,host);expect(value.files).toEqual([]);expect(value.entities).toEqual({});expect(value.identifiers.appId).toBeNull();expect(compare(value,value).passed).toBe(true);});
it('rejects a snapshot when a submitted root is missing, a file or a symlink instead of silently inventorying empty',async()=>{const {root,profile,host}=await fixture(),missing=join(root,'missing'),mistyped=join(root,'mistyped'),linked=join(root,'linked'),real=join(root,'real');await mkdir(real);await writeFile(mistyped,'file');await symlink(real,linked);for(const [rootLabel,bad]of [['profile',missing],['profile',mistyped],['profile',linked]]as const)await expect(snapshot(bad,host)).rejects.toThrow('snapshot root is not a directory: '+rootLabel);for(const bad of [missing,mistyped,linked])await expect(snapshot(profile,bad)).rejects.toThrow('snapshot root is not a directory: host');const value=await snapshot(profile,host);expect(value.files).toEqual([]);expect(value.entities).toEqual({});});
it('includes IndexedDB/Local Storage, excludes cache and detects entity removal/change and additive kinds',async()=>{const {profile,host}=await fixture();await mkdir(join(profile,'session/IndexedDB'),{recursive:true});await mkdir(join(profile,'session/Local Storage'),{recursive:true});await mkdir(join(profile,'session/Cache'),{recursive:true});await writeFile(join(profile,'session/IndexedDB/draft'),'draft');await writeFile(join(profile,'session/Local Storage/layout'),'layout');await writeFile(join(profile,'session/Cache/ignored'),'cache');const db=new DatabaseSync(join(host,'harness.sqlite'));db.exec("CREATE TABLE entities(kind TEXT,id TEXT,body TEXT);INSERT INTO entities VALUES ('thread','one','{}'),('thread','two','{}')");db.close();const before=await snapshot(profile,host);expect(before.files.some(file=>file.path.endsWith('ignored'))).toBe(false);expect(before.files.some(file=>file.path.includes('IndexedDB'))).toBe(true);const update=new DatabaseSync(join(host,'harness.sqlite'));update.exec("DELETE FROM entities WHERE id='one';UPDATE entities SET body='null' WHERE id='two';INSERT INTO entities VALUES ('projectMemoryItem','new','{}')");update.close();const value=compare(before,await snapshot(profile,host));expect(value.passed).toBe(false);expect(value.missingEntities).toEqual([{kind:'thread',id:'one'}]);expect(value.changedEntities).toEqual([{kind:'thread',id:'two'}]);expect(value.additiveKinds).toEqual(['projectMemoryItem']);});

it('inventories host cache-named data without reclassifying desktop caches',async()=>{
 const {profile,host}=await fixture();
 await mkdir(join(profile,'session','Cache'),{recursive:true});
 await mkdir(join(host,'Cache'));await mkdir(join(host,'GPUCache'));
 await writeFile(join(profile,'session','Cache','ignored.txt'),'chromium');
 await writeFile(join(host,'Cache','kept.txt'),'ordinary host data');
 await writeFile(join(host,'GPUCache','kept.txt'),'other host data');
 const before=await snapshot(profile,host);
 expect(before.files.map(file=>[file.root,file.path])).toEqual([['host','Cache/kept.txt'],['host','GPUCache/kept.txt']]);
 await writeFile(join(host,'Cache','kept.txt'),'changed');await rm(join(host,'GPUCache','kept.txt'));
 const result=compare(before,await snapshot(profile,host));
 expect(result.passed).toBe(false);
 expect(result.changedFiles.map(file=>file.path)).toEqual(['Cache/kept.txt']);
 expect(result.missingFiles.map(file=>file.path)).toEqual(['GPUCache/kept.txt']);
});
it('does not ignore host cache-named entries already present in a profile manifest',()=>{
 const before=emptySnapshot({});
 before.files.push({root:'host',path:'Cache/kept.txt',bytes:7,sha256:'old'});
 const result=compare(before,emptySnapshot({}));
 expect(result.passed).toBe(false);
 expect(result.missingFiles).toEqual(before.files);
});
it('fails missing files and identifier changes and refuses malformed databases',async()=>{const {profile,host}=await fixture();await writeFile(join(profile,'kept'),'value');const before=await snapshot(profile,host);await rm(join(profile,'kept'));const after=await snapshot(profile,host);after.identifiers.profile='renamed';const result=compare(before,after);expect(result.passed).toBe(false);expect(result.missingFiles).toHaveLength(1);expect(result.identifierChanges).toEqual(['profile']);await writeFile(join(host,'harness.sqlite'),'not sqlite');await expect(snapshot(profile,host)).rejects.toThrow();});
it('counts loss of host data even when its filenames resemble Chromium diagnostics', async () => {
 const {profile,host}=await fixture();
 await writeFile(join(host,'LOG'),'host history');await writeFile(join(host,'LOCK'),'host record');
 const before=await snapshot(profile,host);
 await writeFile(join(host,'LOG'),'changed');await rm(join(host,'LOCK'));
 const result=compare(before,await snapshot(profile,host));
 expect(result.passed).toBe(false);
 expect(result.changedFiles.map(file=>[file.root,file.path])).toEqual([['host','LOG']]);
 expect(result.missingFiles.map(file=>[file.root,file.path])).toEqual([['host','LOCK']]);
});
it('fails truncated non-SQLite user files, including LevelDB data logs, but classifies SQLite/diagnostic churn',async()=>{const {profile,host}=await fixture();await mkdir(join(profile,'IndexedDB'));for(const name of ['draft','000001.log','LOG','LOCK'])await writeFile(join(profile,'IndexedDB',name),'retained data');const before=await snapshot(profile,host);for(const name of ['draft','000001.log','LOG','LOCK'])await writeFile(join(profile,'IndexedDB',name),'');const after=await snapshot(profile,host),result=compare(before,after);expect(result.passed).toBe(false);expect(result.changedFiles.map(file=>file.path)).toEqual(['IndexedDB/000001.log','IndexedDB/draft']);expect(result.ignoredFileChanges).toHaveLength(2);const unchanged=structuredClone(before);unchanged.files=unchanged.files.filter(file=>!['LOG','LOCK'].includes(file.path.split('/').at(-1)!));expect(compare(before,unchanged).passed).toBe(true);before.files.push({root:'host',path:'harness.sqlite-wal',bytes:1,sha256:'before'});expect(compare(before,unchanged).passed).toBe(true);});
it('checks installed registry custody, rejects ambient activation and registry drift, and fails missing registries',async()=>{const {root}=await fixture(),install=join(root,'install'),core=join(install,'resources/host/packages/core');await mkdir(core,{recursive:true});for(const file of ['capability-flags.ts','host-flags.ts'])await copyFile(join('packages/core',file),join(core,file));const quiet=vi.spyOn(console,'log').mockImplementation(()=>{});try{expect((await flagsOff(install,join(root,'normal'))).passed).toBe(true);process.env.HARNESS_FLAG_RC_TEST='true';try{await expect(flagsOff(install,join(root,'ambient'))).rejects.toThrow('Flags-off');}finally{delete process.env.HARNESS_FLAG_RC_TEST;}const path=join(core,'host-flags.ts');await writeFile(path,(await readFile(path,'utf8')).replace("'coding.debuggerV1'","'coding.unknownV1'"));await expect(flagsOff(install,join(root,'drift'))).rejects.toThrow('Flags-off');await rm(path);await expect(flagsOff(install,join(root,'missing'))).rejects.toThrow();}finally{quiet.mockRestore();}},60000);
it('rejects installed flags-off registry byte drift even when the keys and defaults still match',async()=>{
 const {root}=await fixture(),install=join(root,'install'),core=join(install,'resources/host/packages/core'),out=join(root,'byte-drift');
 await mkdir(core,{recursive:true});for(const file of ['capability-flags.ts','host-flags.ts'])await copyFile(join('packages/core',file),join(core,file));
 const altered=join(core,'host-flags.ts');await writeFile(altered,(await readFile(altered,'utf8'))+'\n// Synthetic different candidate bytes.\n');
 const quiet=vi.spyOn(console,'log').mockImplementation(()=>{});
 try{await expect(flagsOff(install,out)).rejects.toThrow('Flags-off');expect(JSON.parse(await readFile(join(out,'flags-off.json'),'utf8'))).toMatchObject({passed:false,keySetMatches:true,registryBytesMatch:false});}finally{quiet.mockRestore();}
},60000);
it('runs Windows corepack without shell interpolation and handles stdin/empty/error exits',async()=>{
 const root=await mkdtemp(join(tmpdir(),'rc-corepack-shim-'));roots.push(root);
 const shim=join(root,process.platform==='win32'?'corepack.cmd':'corepack');
 await writeFile(shim,process.platform==='win32'?'@echo off\r\necho 1.2.3\r\n':'#!/bin/sh\necho 1.2.3\n',{mode:0o755});
 const pathKey=Object.keys(process.env).find(key=>key.toLowerCase()==='path')??'PATH';
 vi.stubEnv(pathKey,root+delimiter+(process.env[pathKey]??''));
 vi.stubEnv('COMSPEC',join(tmpdir(),'missing-comspec-cmd.exe'));
 try{expect(await pnpm(['--version'],true)).toBe('1.2.3');}finally{vi.unstubAllEnvs();}
 expect(await run(process.execPath,[],{capture:true,input:"console.log('stdin probe')"})).toBe('stdin probe');
 expect(await run(process.execPath,['-e',''],{capture:true})).toBe('');
 await expect(run(process.execPath,['-e','process.exit(2)'],{capture:true})).rejects.toThrow('exited 2');
});
it('hashes empty, multi-chunk and missing files with identical digests and unchanged errors',async()=>{const {root}=await fixture(),empty=join(root,'empty'),body=join(root,'multi-chunk'),missing=join(root,'missing');await writeFile(empty,'');await writeFile(body,randomBytes(200*1024+13));expect(await hash(empty)).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');expect(await hash(body)).toBe(sha(await readFile(body)));await expect(hash(missing)).rejects.toMatchObject({code:'ENOENT'});});
it('hashes a sparse file above the 2 GiB whole-read limit without an allocation error',async()=>{const {root}=await fixture(),path=join(root,'sparse.bin');await writeFile(path,'');if(process.platform==='win32')await run('fsutil',['sparse','setflag',path]);await truncate(path,2*1024*1024*1024+1024*1024);expect(await hash(path)).toBe('f9c8466cdac8f598a9dbbe999b62b47c2745c7b7368cd6bfcee1b636368a9071');},90000);
it('inventories SQLite WAL sidecars created by a read-only connection before archiving',async()=>{const {root,profile,host}=await fixture(),db=new DatabaseSync(join(host,'harness.sqlite'));db.exec("PRAGMA journal_mode=WAL;CREATE TABLE entities(kind TEXT,id TEXT,body TEXT);INSERT INTO entities VALUES('thread','wal-thread','{}')");db.close();const before=await snapshot(profile,host);expect(before.files.map(file=>file.path)).toContain('harness.sqlite-wal');expect(before.files.map(file=>file.path)).toContain('harness.sqlite-shm');const seed=join(root,'seed.json'),manifest=join(root,'before.json'),archive=join(root,'archive');await writeFile(seed,'{}');await writeFile(manifest,JSON.stringify(before));await archiveProfile(profile,host,seed,manifest,archive);await rm(profile,{recursive:true});await rm(host,{recursive:true});expect((await restoreProfile(archive,profile,host,join(root,'restored'))).passed).toBe(true);});
it('detects deleted empty-entity databases, missing empty tables and lost non-entity rows in every SQLite file',async()=>{const {profile,host}=await fixture(),path=join(host,'harness.sqlite'),db=new DatabaseSync(path);db.exec('CREATE TABLE entities(kind TEXT,id TEXT,body TEXT);CREATE TABLE receipts(id TEXT);CREATE TABLE events(id TEXT);INSERT INTO events VALUES(1)');db.close();const otherPath=join(profile,'History'),other=new DatabaseSync(otherPath);other.exec('CREATE TABLE urls(id TEXT)');other.close();const before=await snapshot(profile,host);expect(before.entities).toEqual({});expect(before.databases?.find(item=>item.path==='harness.sqlite')?.tables).toEqual({entities:0,events:1,receipts:0});expect(compare(before,await snapshot(profile,host)).passed).toBe(true);const edit=new DatabaseSync(path);edit.exec('DELETE FROM events;DROP TABLE receipts');edit.close();const reduced=compare(before,await snapshot(profile,host));expect(reduced.passed).toBe(false);expect(reduced.databaseLosses.map(item=>item.reason)).toEqual(['Table lost rows','Table missing']);await rm(otherPath);await rm(path);const deleted=compare(before,await snapshot(profile,host));expect(deleted.passed).toBe(false);expect(deleted.databaseLosses.filter(item=>item.reason==='Database missing')).toHaveLength(2);});
it('does not publish a complete archive when copied files no longer match the pre-upgrade snapshot',async()=>{
 const {root,profile,host}=await fixture(),archive=join(root,'archive'),seed=join(root,'seed.json'),manifest=join(root,'before.json'),draft=join(profile,'draft');
 await writeFile(draft,'before');await writeFile(seed,'{}');await writeFile(manifest,JSON.stringify(await snapshot(profile,host)));
 await writeFile(draft,'edited');
 await expect(archiveProfile(profile,host,seed,manifest,archive)).rejects.toThrow('Archive does not match pre-upgrade manifest: profile/draft');
 await expect(readFile(join(archive,'archive.json'),'utf8')).rejects.toMatchObject({code:'ENOENT'});
 expect(await readFile(draft,'utf8')).toBe('edited');
});
it('archives/restores empty and populated profiles exactly and refuses overwrite/corruption/traversal',async()=>{for(const populated of [false,true]){const {root,profile,host}=await fixture(),archive=join(root,'archive'),seed=join(root,'seed.json'),manifest=join(root,'before.json');if(populated){await mkdir(join(host,'accounts/synthetic'),{recursive:true});await writeFile(join(host,'accounts/synthetic/metadata'),'no tokens');await mkdir(join(profile,'IndexedDB'));await writeFile(join(profile,'IndexedDB/draft'),'unsent');}await writeFile(seed,'{"synthetic":true}');await writeFile(manifest,JSON.stringify(await snapshot(profile,host)));await archiveProfile(profile,host,seed,manifest,archive);await rm(profile,{recursive:true});await rm(host,{recursive:true});expect((await restoreProfile(archive,profile,host,join(root,'restored'))).passed).toBe(true);expect(await readFile(join(root,'restored/seed.json'),'utf8')).toBe('{"synthetic":true}');if(populated){await expect(restoreProfile(archive,profile,host,join(root,'overwrite'))).rejects.toThrow('must be empty');await writeFile(join(archive,'profile/IndexedDB/draft'),'corrupt');await expect(restoreProfile(archive,profile,host,join(root,'corrupt'))).rejects.toThrow('SHA-256 mismatch');}else{const path=join(archive,'archive.json'),inventory=JSON.parse(await readFile(path,'utf8'));inventory.directories.push({root:'profile',path:'../escape'});await writeFile(path,JSON.stringify(inventory));await expect(restoreProfile(archive,profile,host,join(root,'escape'))).rejects.toThrow('Unsafe archive path');}}});
it('fails overwritten non-host SQLite rows by rowid/content multiset but classifies Chromium session churn',async()=>{const {profile,host}=await fixture(),path=join(profile,'app-data.sqlite'),db=new DatabaseSync(path);db.exec("CREATE TABLE records(id TEXT PRIMARY KEY,value BLOB);INSERT INTO records VALUES('kept',X'0102');CREATE TABLE notes(value TEXT);INSERT INTO notes VALUES('retained');CREATE TABLE composite(a TEXT,b INTEGER,value TEXT,PRIMARY KEY(a,b)) WITHOUT ROWID;INSERT INTO composite VALUES('a',9223372036854775807,'retained')");db.close();await mkdir(join(profile,'session/Default'),{recursive:true});const browserPath=join(profile,'session/Default/History'),browser=new DatabaseSync(browserPath);browser.exec("CREATE TABLE urls(url TEXT);INSERT INTO urls VALUES('old')");browser.close();const before=await snapshot(profile,host);expect(compare(before,await snapshot(profile,host)).passed).toBe(true);const edit=new DatabaseSync(path);edit.exec("UPDATE records SET value=X'0304';UPDATE notes SET value='overwritten';UPDATE composite SET value='overwritten'");edit.close();const result=compare(before,await snapshot(profile,host));expect(result.passed).toBe(false);expect(result.rowLosses.map(row=>row.table).sort()).toEqual(['composite','notes','records']);expect(result.rowLosses.find(row=>row.table==='composite')?.reason).toBe('Row missing');expect(result.rowLosses.filter(row=>row.table!=='composite').every(row=>row.reason==='Row changed')).toBe(true);const browserEdit=new DatabaseSync(browserPath);browserEdit.exec('DELETE FROM urls');browserEdit.close();const current=await snapshot(profile,host),volatileOnly=compare(current,await snapshot(profile,host));expect(volatileOnly.ignoredDatabases).toHaveLength(1);await rm(browserPath);expect(compare(current,await snapshot(profile,host)).passed).toBe(true);});
it('preserves duplicate NULL composite primary keys using ordinary-table rowids across an exact copy',async()=>{const {root,profile,host}=await fixture(),path=join(profile,'nullable.sqlite'),backup=join(root,'backup.sqlite'),db=new DatabaseSync(path);db.exec("CREATE TABLE records(a TEXT,b TEXT,value TEXT,PRIMARY KEY(a,b));INSERT INTO records VALUES(NULL,'same','first'),(NULL,'same','second')");db.close();const before=await snapshot(profile,host);await copyFile(path,backup);await copyFile(backup,path);expect(compare(before,await snapshot(profile,host)).passed).toBe(true);expect(new Set(before.databases?.[0].rows?.records.map(row=>row.id)).size).toBe(2);const edit=new DatabaseSync(path);edit.exec("UPDATE records SET value='overwritten' WHERE rowid=2");edit.close();const result=compare(before,await snapshot(profile,host));expect(result.passed).toBe(false);expect(result.rowLosses).toHaveLength(1);expect(result.rowLosses[0].reason).toBe('Row changed');});

it('preserves original teardown errors and their order', async () => {
 const closeError = new Error('browser disconnected');
 const browser = { close: async () => { throw closeError; } };
 const stopError = new Error('child exit unconfirmed');
 const terminate = vi.fn(async () => { throw stopError; });
 await expect(closeInstalledSession(false, undefined, runningChild(), terminate)).rejects.toBe(stopError);
 await expect(closeInstalledSession(true, browser, runningChild(), async () => {})).rejects.toBe(closeError);
 const failure = await closeInstalledSession(true, browser, runningChild(), terminate).catch(error => error);
 expect(failure).toBeInstanceOf(AggregateError);
 expect(failure.errors[0]).toBe(closeError);
 expect(failure.errors[1]).toBe(stopError);
 expect(terminate).toHaveBeenCalledTimes(2);
});

it('keeps the previous RC build receipt out of the current path when a retry fails',async()=>{
 const {root}=await fixture(),receipt=join(root,'rc-build.json'),previous=join(root,'rc-build.last-success.json'),unrelated=join(root,'flags-phase.json');
 await writeFile(receipt,'{"commit":"prior-build"}');await writeFile(unrelated,'{"passed":true}');
 const windowsFixture="data:text/javascript,Object.defineProperty(process,'platform',{value:'win32'});Object.defineProperty(process,'arch',{value:'x64'})";
 await expect(promisify(execFile)(process.execPath,['--import',windowsFixture,'scripts/rc-review/build-candidate.ts','--commit','HEAD','--label','invalid','--out',root],{timeout:8000})).rejects.toMatchObject({code:1,stderr:expect.stringContaining('Label must be freeze or dry-run.')});
 await expect(readFile(receipt,'utf8')).rejects.toMatchObject({code:'ENOENT'});
 expect(await readFile(previous,'utf8')).toBe('{"commit":"prior-build"}');
 expect(await readFile(unrelated,'utf8')).toBe('{"passed":true}');
});
it('does not complete the interrupted setup drill until process-tree termination confirms',async()=>{
 vi.useFakeTimers();
 try{
  const child=new ChildProcess(),failure=new Error('fixture termination unconfirmed');let rejectStop!:(error:Error)=>void;
  const terminate=vi.fn(async()=>new Promise<void>((_resolve,reject)=>{rejectStop=reject;}));
  let settled=false;
  const finish=waitForSetupProcess(child,10,terminate).then(()=>{settled=true;return undefined;},error=>{settled=true;return error;});
  await vi.advanceTimersByTimeAsync(10);
  expect(terminate).toHaveBeenCalledOnce();
  child.emit('close',1,null);
  await vi.advanceTimersByTimeAsync(0);
  const early=settled;
  rejectStop(failure);
  expect(early).toBe(false);
  expect(await finish).toBe(failure);
 }finally{vi.useRealTimers();}
});
it('rejects a clean completion after the interrupt timer, but accepts a confirmed nonzero close',async()=>{
 vi.useFakeTimers();
 try{
  for(const code of [0,1]){
   const child=new ChildProcess();const terminate=vi.fn(async()=>{});
   const finish=waitForSetupProcess(child,10,terminate).catch(error=>error);
   await vi.advanceTimersByTimeAsync(10);
   child.emit('close',code,null);
   if(code===0)expect(await finish).toBeInstanceOf(Error);else expect(await finish).toBeUndefined();
  }
 }finally{vi.useRealTimers();}
});
it('clears the interruption timer when an installer cannot start and preserves ordinary exit results',async()=>{
 vi.useFakeTimers();
 try{
  const child=new ChildProcess(),failure=new Error('fixture no spawn'),terminate=vi.fn(async()=>{});
  const finish=waitForSetupProcess(child,10,terminate).catch(error=>error);
  child.emit('error',failure);await vi.advanceTimersByTimeAsync(10);
  expect(await finish).toBe(failure);expect(terminate).not.toHaveBeenCalled();
  for(const code of [0,4]){
   const regular=new ChildProcess(),result=waitForSetupProcess(regular).catch(error=>error);
   regular.emit('close',code,null);
   if(code===0)expect(await result).toBeUndefined();else expect(await result).toMatchObject({message:'Setup exited 4'});
  }
 }finally{vi.useRealTimers();}
});
