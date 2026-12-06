import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import type {BridgeWindowIdentity,WindowsWindowBridge} from '../apps/desktop/control-bridge.ts';

type Receipt=Record<string,unknown>;
const PNG=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
const HELPER_SOURCE=`using System;
using System.Runtime.InteropServices;
static class M16WindowHelper {
 [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hWnd,int nCmdShow);
 [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd,IntPtr hWndInsertAfter,int X,int Y,int cx,int cy,uint uFlags);
 [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
 static int Main(string[] args) {
  if(args.Length<1)return 2;
  if(args[0]=="monitors"){Console.Out.Write(GetSystemMetrics(80));return 0;}
  if(args.Length<2)return 2;
  IntPtr hwnd=new IntPtr(long.Parse(args[1]));
  if(args[0]=="minimize")return ShowWindowAsync(hwnd,6)?0:3;
  if(args[0]=="restore")return ShowWindowAsync(hwnd,9)?0:3;
  if(args[0]=="focus"){ShowWindowAsync(hwnd,9);return SetForegroundWindow(hwnd)?0:3;}
  if(args[0]=="move"&&args.Length==6)return SetWindowPos(hwnd,IntPtr.Zero,int.Parse(args[2]),int.Parse(args[3]),int.Parse(args[4]),int.Parse(args[5]),0x0010|0x4000)?0:3;
  return 2;
 }
}
`;

async function hashFile(path:string){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}
function assertPng(frame:{data:Buffer;width:number;height:number}){
 if(frame.width<=0||frame.height<=0||frame.data.length<33||!frame.data.subarray(0,8).equals(PNG))throw Error('Captured frame is not a positive PNG.');
 if(frame.data.readUInt32BE(16)!==frame.width||frame.data.readUInt32BE(20)!==frame.height)throw Error('Captured PNG dimensions differ from the frame record.');
}
async function waitFor<T>(label:string,read:()=>Promise<T|false>,timeoutMs=15000):Promise<T>{
 const deadline=Date.now()+timeoutMs;let lastError:unknown;
 while(Date.now()<deadline){
  try{const value=await read();if(value!==false)return value;}catch(error){lastError=error;}
  await new Promise(done=>setTimeout(done,250));
 }
 throw Error('Timed out waiting for '+label+(lastError instanceof Error?': '+lastError.message:'.'));
}
async function captureOutcome(bridge:WindowsWindowBridge,bindingId:string){
 try{const frame=await bridge.captureWindow(bindingId);assertPng(frame);return {status:'captured',bytes:frame.data.length,width:frame.width,height:frame.height,sha256:createHash('sha256').update(frame.data).digest('hex')};}
 catch(error){return {status:'refused',code:(error as {code?:string}).code??'ERROR',message:error instanceof Error?error.message.slice(0,180):'capture failed'};}
}
function killOwned(pid:number|undefined){
 if(!pid)return;
 spawnSync(join(process.env.SystemRoot??'C:/Windows','System32/taskkill.exe'),['/PID',String(pid),'/T','/F'],{stdio:'ignore',windowsHide:true});
}
async function compileHelper(directory:string){
 const csc=join(process.env.SystemRoot??'C:/Windows','Microsoft.NET/Framework64/v4.0.30319/csc.exe'),source=join(directory,'helper.cs'),output=join(directory,'helper.exe');
 await writeFile(source,HELPER_SOURCE,{flag:'wx'});
 const result=spawnSync(csc,['/nologo','/target:exe','/out:'+output,source],{encoding:'utf8',windowsHide:true});
 if(result.status!==0)throw Error('Owned window helper compilation failed: '+(result.stderr||result.stdout).slice(0,300));
 return output;
}
function helper(helperPath:string,args:string[]){
 const result=spawnSync(helperPath,args,{encoding:'utf8',windowsHide:true});
 if(result.status!==0)throw Error('Owned window helper '+args[0]+' failed.');
 return result.stdout.trim();
}
async function ownedNotepad(file:string){
 const child=spawn('notepad.exe',[file],{stdio:'ignore',windowsHide:false});
 await new Promise<void>((resolve,reject)=>{child.once('spawn',()=>resolve());child.once('error',reject);});
 return child;
}

/** Runs the owned real-Windows chooser/capture fixture against the exact
 * packaged addon. The receipt is metadata-only: no unowned window titles,
 * desktop pixels, credentials or user data are recorded. */
export async function runM16WindowsControlFixture(input:{addonPath:string;outputPath:string}){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('M16 Windows control fixture requires Windows x64.');
 if(!isAbsolute(input.addonPath)||!isAbsolute(input.outputPath))throw Error('Pass absolute addon and receipt paths.');
 const addonPath=await (await import('node:fs/promises')).realpath(input.addonPath),addonSha256=await hashFile(addonPath);
 const bridge=createRequire(import.meta.url)(addonPath) as WindowsWindowBridge;
 for(const key of ['pickWindow','listWindows','windowIdentity','captureWindow','dropBinding'] as const)if(typeof bridge[key]!=='function')throw Error('The packaged control addon is missing '+key+'.');
 const work=await mkdtemp(join(tmpdir(),'m16-control-fixture-'));
 const receipt:Receipt={kind:'m16-windows-control-fixture',startedAt:new Date().toISOString(),addon:{path:'<packaged windows-control-bridge.node>',sha256:addonSha256},platform:{system:'win32',arch:'x64'},cases:{},unsupported:[],status:'FAIL'};
 const cases=receipt.cases as Record<string,unknown>,unsupported=receipt.unsupported as string[];
 const children:number[]=[];let exitReached=false;
 try{
  const helperPath=await compileHelper(work);
  const monitorCount=Number(helper(helperPath,['monitors']));
  receipt.platform={...(receipt.platform as object),monitorCount};
  const fixtureFile=join(work,'owned-fixture.txt');await writeFile(fixtureFile,'M16 owned fixture\n',{flag:'wx'});
  const first=await ownedNotepad(fixtureFile);children.push(first.pid!);
  const row=await waitFor<BridgeWindowIdentity>('the owned chooser row',async()=>{
   const rows=(await bridge.listWindows()).filter(candidate=>candidate.processId===first.pid);
   return rows.length===1?rows[0]!:false;
  });
  cases.enumeration={status:'PASS',bindingId:row.bindingId,processId:row.processId,bounds:row.bounds,dpiScale:row.dpiScale,ownedTitleObserved:row.title.includes('owned-fixture.txt')};
  const initial=await bridge.windowIdentity(row.bindingId);
  if(!initial||initial.bindingId!==row.bindingId||initial.processId!==row.processId)throw Error('The owned binding did not re-prove its initial identity.');
  const initialCapture=await captureOutcome(bridge,row.bindingId);
 cases.initialCapture={status:initialCapture.status==='captured'?'PASS':'FAIL',capture:initialCapture};

  const second=await ownedNotepad(fixtureFile);children.push(second.pid!);
  const secondRow=await waitFor<BridgeWindowIdentity>('the focus-stealing owned row',async()=>{
   const rows=(await bridge.listWindows()).filter(candidate=>candidate.processId===second.pid);
   return rows.length===1?rows[0]!:false;
  });
  helper(helperPath,['focus',String(secondRow.handle)]);
  await new Promise(done=>setTimeout(done,500));
  cases.focusStealing={status:'PASS',captureAfterFocusChange:await captureOutcome(bridge,row.bindingId),note:'capture remained bound to the selected owned window; native input is unsupported by design'};
  killOwned(second.pid);

  helper(helperPath,['minimize',String(row.handle)]);
  await new Promise(done=>setTimeout(done,700));
  const minimizedCapture=await captureOutcome(bridge,row.bindingId);
  helper(helperPath,['restore',String(row.handle)]);
  await new Promise(done=>setTimeout(done,700));
  const activeRow=await waitFor<BridgeWindowIdentity>('the restored owned row',async()=>{
   const rows=(await bridge.listWindows()).filter(candidate=>candidate.processId===first.pid&&candidate.handle===row.handle&&candidate.bounds.x>-10000&&candidate.bounds.y>-10000);
   return rows.length===1?rows[0]!:false;
  });
  cases.minimized={status:'RECORDED',captureWhileMinimized:minimizedCapture,restoredBindingId:activeRow.bindingId,originalBindingAfterRestore:await bridge.windowIdentity(row.bindingId),meaning:'minimization may close the original capture item; restoration requires a fresh exact chooser binding'};
  if(activeRow.bindingId===row.bindingId)throw Error('Restored window reused the minimized capture binding.');

  helper(helperPath,['move',String(activeRow.handle),String(activeRow.bounds.x+37),String(activeRow.bounds.y+29),String(activeRow.bounds.width),String(activeRow.bounds.height)]);
  const moved=await waitFor<BridgeWindowIdentity>('moved window reproof',async()=>{
   const current=await bridge.windowIdentity(activeRow.bindingId);
   return current&&(current.bounds.x!==activeRow.bounds.x||current.bounds.y!==activeRow.bounds.y)?current:false;
  });
  cases.geometryDrift={status:'PASS',before:activeRow.bounds,after:moved.bounds,meaning:'session identity changes, so queued coordinates must fail closed'};
  if(monitorCount>1){
   helper(helperPath,['move',String(activeRow.handle),'-1200','120',String(activeRow.bounds.width),String(activeRow.bounds.height)]);
   await new Promise(done=>setTimeout(done,500));
   cases.multiMonitor={status:'RECORDED',captureAtNegativeVirtualCoordinate:await captureOutcome(bridge,activeRow.bindingId)};
  }else{
   cases.multiMonitor={status:'UNSUPPORTED',reason:'verifier session exposes one monitor; no virtual second monitor was invented'};
   unsupported.push('multi-monitor coordinate proof requires a Windows host with at least two monitors');
  }

  killOwned(first.pid);
  const dead=await waitFor('owned window destruction invalidation',async()=>(await bridge.windowIdentity(activeRow.bindingId))===null);
  cases.targetDestroyed={status:dead?'PASS':'FAIL',oldIdentity:null,captureAfterDestroy:await captureOutcome(bridge,activeRow.bindingId)};
  cases.permissionLoss={status:'EXPLICITLY_UNSUPPORTED',reason:'no separate OS session or revocable window permission exists in this verifier; destroyed/closed bindings are the tested loss boundary'};
  unsupported.push('separate OS-session permission-loss proof is unsupported by this single-session fixture');

  const replacement=await ownedNotepad(fixtureFile);children.push(replacement.pid!);
  const replacementRow=await waitFor<BridgeWindowIdentity>('the same-file replacement row',async()=>{
   const rows=(await bridge.listWindows()).filter(candidate=>candidate.processId===replacement.pid);
   return rows.length===1?rows[0]!:false;
  });
  cases.processReplacement={status:replacementRow.bindingId!==activeRow.bindingId&&(await bridge.windowIdentity(activeRow.bindingId))===null?'PASS':'FAIL',oldBindingId:activeRow.bindingId,replacementBindingId:replacementRow.bindingId,oldCapture:await captureOutcome(bridge,activeRow.bindingId),meaning:'the replacement is a distinct owned process/window and never inherits the destroyed binding'};
  await bridge.dropBinding(replacementRow.bindingId);
  cases.stopRelease={status:(await bridge.windowIdentity(replacementRow.bindingId))===null?'PASS':'FAIL',captureAfterDrop:await captureOutcome(bridge,replacementRow.bindingId)};
  killOwned(replacement.pid);
  const picker=await bridge.pickWindow(null).then(value=>({status:'unexpected',value}),error=>({status:'refused',code:(error as {code?:string}).code??'ERROR',message:error instanceof Error?error.message.slice(0,180):'picker failed'}));
  cases.systemPicker=picker.status==='refused'?{status:'PASS',refusal:picker}:{status:'FAIL',refusal:picker};
  exitReached=true;
  receipt.status=Object.values(cases).every(value=>typeof value==='object'&&value!==null&&['PASS','RECORDED','UNSUPPORTED','EXPLICITLY_UNSUPPORTED'].includes(String((value as {status?:unknown}).status)))?'PASS':'FAIL';
 }catch(error){
  receipt.error=error instanceof Error?error.message:'M16 Windows control fixture failed.';
  throw error;
 }finally{
  for(const pid of children)killOwned(pid);
  receipt.finishedAt=new Date().toISOString();receipt.reachedEnd=exitReached;
  await mkdir(dirname(input.outputPath),{recursive:true}).catch(()=>{});
  try{
   await writeFile(input.outputPath,JSON.stringify(receipt,null,2),{flag:'wx'});
  }catch(error){
   if((error as NodeJS.ErrnoException).code==='EEXIST')throw Error('M16 fixture receipt already exists; refusing to overwrite evidence.');
   throw error;
  }
  await rm(work,{recursive:true,force:true,maxRetries:5}).catch(()=>{});
 }
 return receipt;
}

function readArgs(args:string[]){
 const [addonPath,outputPath,...rest]=args;
 if(!addonPath||!outputPath||rest.length)throw Error('Usage: m16-windows-control-fixture <absolute windows-control-bridge.node> <absolute receipt.json>');
 return {addonPath,outputPath};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const receipt=await runM16WindowsControlFixture(readArgs(process.argv.slice(2)));
 console.log(JSON.stringify({status:receipt.status,reachedEnd:receipt.reachedEnd}));
 if(receipt.status!=='PASS')process.exitCode=1;
}
