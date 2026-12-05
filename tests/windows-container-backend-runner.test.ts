import {spawnSync} from 'node:child_process';
import {describe,expect,it} from 'vitest';
import {createWindowsContainerBackend,runBackendCommand} from '../packages/core/windows-container-backend.ts';
import {backendOptions,fakeDocker,ok,request,runnerFixture as fixture} from './fixtures/windows-container-backend.ts';
describe('Windows container backend command settlement',()=>{
 it.skipIf(process.platform!=='win32')('rejects an unconfirmed timed-out start instead of claiming launch evidence',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='start')return{exitCode:124,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0),truncated:true,terminationConfirmed:false};
    return base(file,args,options);
  }});
  await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'VERIFICATION_BACKEND_FAILED'});
  expect(calls.some(args=>args[2]==='rm'&&args.includes('--force'))).toBe(true);
 });
 it.skipIf(process.platform!=='win32')('fails cleanup when teardown absence cannot be confirmed',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='inspect'&&args.includes('{{.Id}}'))return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false};
    if(args[2]==='rm')return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('remove failed'),truncated:false};
    return base(file,args,options);
  }});
  const process=await backend.launchObserved(request(f));
  await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED'});
 });
 it.skipIf(process.platform!=='win32')('allows cleanup retry after uncertain teardown while preserving owned identity',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);let failRemove=true;
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='inspect'&&args.includes('{{.Id}}')&&failRemove)return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false};
    if(args[2]==='rm'&&failRemove)return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('remove failed'),truncated:false};
    return base(file,args,options);
  }});
  const process=await backend.launchObserved(request(f));
  await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{containerId:'a'.repeat(64)}});
  failRemove=false;
  await expect(process.terminate()).resolves.toBeUndefined();
 });
 it.skipIf(process.platform!=='win32')('preserves cleanup custody on daemon endpoint drift and allows same-daemon retry',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);let drift=false;
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='info'&&drift)return ok('replacement-daemon\n');
    return base(file,args,options);
  }});
  const process=await backend.launchObserved(request(f));
  drift=true;
  await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{containerId:'a'.repeat(64)}});
  expect(calls.some(args=>args[2]==='rm')).toBe(false);
  drift=false;
  await expect(process.terminate()).resolves.toBeUndefined();
  expect(calls.some(args=>args[2]==='rm'&&args.includes('--force'))).toBe(true);
 });
 it.skipIf(process.platform!=='win32')('preserves cleanup custody when post-inspect daemon identity becomes ambiguous',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);let inspected=false,driftedOnce=false;
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='inspect'&&args.includes('{{.Id}}'))inspected=true;
    if(args[2]==='info'&&inspected&&!driftedOnce){driftedOnce=true;return{...ok('ambiguous-daemon\n'),terminationConfirmed:false};}
    return base(file,args,options);
  }});
  const process=await backend.launchObserved(request(f));
  await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{containerId:'a'.repeat(64)}});
  expect(calls.some(args=>args[2]==='rm'&&args.includes('--force'))).toBe(true);
  await expect(process.terminate()).resolves.toBeUndefined();
 });
 it.skipIf(process.platform!=='win32')('does not treat uncertain inspection output as teardown absence',async()=>{
  for(const inspection of [
    {exitCode:1,terminationConfirmed:false},
    {exitCode:124,terminationConfirmed:true},
  ]){
    const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
    const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
      if(args[2]==='inspect'&&args.includes('{{.Id}}'))return{exitCode:inspection.exitCode,stdout:Buffer.alloc(0),stderr:Buffer.from('Error: No such container'),truncated:false,terminationConfirmed:inspection.terminationConfirmed};
      if(args[2]==='rm')return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('remove failed'),truncated:false};
      return base(file,args,options);
    }});
    const process=await backend.launchObserved(request(f));
    await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED'});
  }
 });
 it.skipIf(process.platform!=='win32')('requires confirmed absence even when remove exits successfully',async()=>{
  for(const inspection of [
    {exitCode:0,stdout:Buffer.from('a'.repeat(64)+'\n'),stderr:Buffer.alloc(0),truncated:false,terminationConfirmed:true},
    {exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('Error: No such container'),truncated:true,terminationConfirmed:true},
    {exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('Error: No such container'),truncated:false},
    {exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false,terminationConfirmed:true},
  ]){
    const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
    const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
      if(args[2]==='inspect'&&args.includes('{{.Id}}'))return inspection;
      if(args[2]==='rm')return ok();
      return base(file,args,options);
    }});
    const process=await backend.launchObserved(request(f));
    await expect(process.terminate()).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{containerId:'a'.repeat(64)}});
  }
 });
 it.skipIf(process.platform!=='win32')('fails closed when unknown-ID create-timeout teardown cannot be confirmed',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='create'){calls.push([...args]);return{exitCode:124,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0),truncated:true,terminationConfirmed:false};}
    if(args[2]==='inspect'&&args.includes('{{.Id}}')){calls.push([...args]);return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false};}
    if(args[2]==='rm'){calls.push([...args]);return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('remove failed'),truncated:false};}
    return base(file,args,options);
  }});
  await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{launchErrorCode:'VERIFICATION_BACKEND_FAILED'}});
  expect(calls.some(args=>args[2]==='rm'&&args.some(value=>value.startsWith('gen-m03-')))).toBe(true);
  expect(calls.some(args=>args[2]==='inspect'&&args.includes('{{.Id}}'))).toBe(true);
 });
 it.skipIf(process.platform!=='win32')('propagates cleanup uncertainty after a known-ID launch failure',async()=>{
  const f=await fixture(),calls:string[][]=[],base=fakeDocker(calls);
  const backend=createWindowsContainerBackend({...backendOptions(f),stagingRoot:f.staging,runner:async(file,args,options)=>{
    if(args[2]==='start')return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('start failed'),truncated:false};
    if(args[2]==='inspect'&&args.includes('{{.Id}}'))return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('daemon unavailable'),truncated:false};
    if(args[2]==='rm')return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('remove failed'),truncated:false};
    return base(file,args,options);
  }});
  await expect(backend.launchObserved(request(f))).rejects.toMatchObject({code:'CLEANUP_FAILED',details:{launchErrorCode:'VERIFICATION_BACKEND_FAILED'}});
 });
 it.skipIf(process.platform!=='win32')('bounds timeout settlement and reports unconfirmed termination',async()=>{
  let pid=0;
  const result=await runBackendCommand(process.execPath,['-e','setInterval(()=>{},1000)'],{timeoutMs:20,settlementTimeoutMs:20,terminateTree:value=>{pid=value;}});
  expect(result.exitCode).toBe(124);
  expect(result.terminationConfirmed).toBe(false);
  expect(pid).toBeGreaterThan(0);
  spawnSync('taskkill',['/pid',String(pid),'/t','/f'],{stdio:'ignore'});
 });
 it.skipIf(process.platform!=='win32')('ordinary timeout termination is confirmed without an unhandled error',async()=>{
  const result=await runBackendCommand(process.execPath,['-e','setInterval(()=>{},1000)'],{timeoutMs:20});
  expect(result.exitCode).toBe(124);
  expect(result.terminationConfirmed).toBe(true);
 });
});
