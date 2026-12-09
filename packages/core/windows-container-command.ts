import {spawn} from 'node:child_process';
import {HarnessError} from '../contracts/index.ts';
import {windowsSystemTool} from '../capabilities/windows-system-tools.ts';

export interface BackendCommandResult{exitCode:number;stdout:Buffer;stderr:Buffer;truncated:boolean;terminationConfirmed?:boolean}
export type BackendCommandRunner=(file:string,args:readonly string[],options?:{limitBytes?:number;timeoutMs?:number})=>Promise<BackendCommandResult>;

export const MAX_COMMAND_BYTES=64*1024;
export function backendError(code:string,message:string):never{throw new HarnessError(code,message);}
export function text(value:Buffer):string{return value.toString('utf8').trim();}

export async function runBackendCommand(file:string,args:readonly string[],options:{limitBytes?:number;timeoutMs?:number;settlementTimeoutMs?:number;terminateTree?:(pid:number)=>void}={}):Promise<BackendCommandResult>{
  const limit=options.limitBytes??MAX_COMMAND_BYTES,timeoutMs=options.timeoutMs??30_000,settlementTimeoutMs=options.settlementTimeoutMs??5_000;
  return await new Promise((accept,reject)=>{
    const child=spawn(file,[...args],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    const stdout:Buffer[]=[];const stderr:Buffer[]=[];let stdoutBytes=0,stderrBytes=0,truncated=false,timedOut=false,settled=false;
    let settlementTimeout:NodeJS.Timeout|null=null,killer:ReturnType<typeof spawn>|null=null;
    const finish=(exitCode:number|null,terminationConfirmed:boolean)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timeout);
      if(settlementTimeout)clearTimeout(settlementTimeout);
      accept({exitCode:timedOut?124:(exitCode??1),stdout:Buffer.concat(stdout),stderr:Buffer.concat(stderr),truncated,terminationConfirmed});
    };
    const timeout=setTimeout(()=>{
      timedOut=true;truncated=true;
      if(process.platform==='win32'&&child.pid){
        if(options.terminateTree){
          try{options.terminateTree(child.pid);}catch{child.kill();}
        }else{
          killer=spawn(windowsSystemTool('taskkill.exe'),['/pid',String(child.pid),'/t','/f'],{windowsHide:true,stdio:'ignore'});
          killer.on('error',()=>{child.kill();});
          killer.on('close',()=>{child.kill();});
        }
      }else child.kill();
      settlementTimeout=setTimeout(()=>{
        killer?.kill();
        finish(124,false);
      },settlementTimeoutMs);
    },timeoutMs);
    const append=(chunks:Buffer[],chunk:Buffer,current:number,limitBytes:number):number=>{
      const remaining=limitBytes-current;
      if(chunk.length>remaining){truncated=true;chunks.push(chunk.subarray(0,Math.max(0,remaining)));child.kill();return limitBytes;}
      chunks.push(chunk);return current+chunk.length;
    };
    child.stdout.on('data',(chunk:Buffer)=>{stdoutBytes=append(stdout,chunk,stdoutBytes,limit);});
    child.stderr.on('data',(chunk:Buffer)=>{stderrBytes=append(stderr,chunk,stderrBytes,limit);});
    child.on('error',error=>{
      if(settled)return;
      settled=true;
      clearTimeout(timeout);
      if(settlementTimeout)clearTimeout(settlementTimeout);
      reject(error);
    });
    child.on('close',exitCode=>{finish(exitCode,true);});
  });
}
