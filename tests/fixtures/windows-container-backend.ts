import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {afterEach} from 'vitest';
import type {BackendCommandResult,BackendCommandRunner,WindowsContainerApprovedBackendConfiguration} from '../../packages/core/windows-container-backend.ts';

export const IMAGE='mcr.microsoft.com/windows/servercore@sha256:'+'a'.repeat(64);
export const IMAGE_ID='sha256:'+'b'.repeat(64);
export const SERVER_VERSION='29.9.2';
export const SOURCE_SHA='c'.repeat(64),PROOF_SHA='d'.repeat(64),PROOF_REF='unit-container-proof';
const roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true,maxRetries:5})));});

export function approvedConfiguration(dockerPath='C:/docker.exe',dockerCliSha256='e'.repeat(64),overrides:Partial<WindowsContainerApprovedBackendConfiguration>={}):WindowsContainerApprovedBackendConfiguration{
 return{backendId:'windows-docker-container-v1',dockerPath,dockerHost:'npipe:////./pipe/docker_m03',dockerCliSha256,serverVersion:SERVER_VERSION,daemonId:'daemon-test-id',imageReference:IMAGE,imageId:IMAGE_ID,isolation:'hyperv',backendSourceBlobSha:SOURCE_SHA,proofScriptBlobSha:PROOF_SHA,platformProofRef:PROOF_REF,...overrides};
}
export const baseOptions={
 backendId:'windows-docker-container-v1',dockerPath:'C:/docker.exe',dockerHost:'npipe:////./pipe/docker_m03',imageReference:IMAGE,isolation:'hyperv' as const,installed:true,approved:true,proof:null,approvedConfiguration:approvedConfiguration(),
};
export function ok(stdout=''):BackendCommandResult{return{exitCode:0,stdout:Buffer.from(stdout),stderr:Buffer.alloc(0),truncated:false,terminationConfirmed:true};}
export function fakeDocker(calls:string[][]):BackendCommandRunner{
 return async(_file,args)=>{
  calls.push([...args]);
  const command=args[2];
  if(command==='version')return ok(JSON.stringify({Version:SERVER_VERSION,Os:'windows'})+'\n');
  if(command==='image')return ok(IMAGE_ID+'\n');
  if(command==='info')return ok('daemon-test-id\n');
  if(command==='create')return ok('a'.repeat(64)+'\n');
  if(command==='inspect'){
   if(args.includes('{{.Id}}'))return{exitCode:1,stdout:Buffer.alloc(0),stderr:Buffer.from('Error: No such container'),truncated:false,terminationConfirmed:true};
   return ok(args.includes('{{.State.Status}}')?'running\n':'4321\n');
  }
  if(command==='wait')return ok('0\n');
  if(command==='logs')return ok('log-text\n');
  if(command==='top')return ok('PID\n4321\n');
  return ok();
 };
}
async function createFixture(prefix='windows-container-backend-',options:{writeInput?:boolean}={}){
 const root=await mkdtemp(join(tmpdir(),prefix));roots.push(root);
 const workspace=join(root,'workspace'),staging=join(root,'staging'),executable=join(root,'tool.exe');
 if(options.writeInput)await writeFile(join(root,'input'),'x');
 await writeFile(executable,'self-contained-test-bytes');
 const dockerPath=join(root,'docker.exe');await writeFile(dockerPath,'fake-docker-cli');
 await mkdir(workspace);
 return{root,workspace,staging,executable,dockerPath,sha256:createHash('sha256').update(await readFile(executable)).digest('hex'),dockerSha256:createHash('sha256').update('fake-docker-cli').digest('hex')};
}
export function backendFixture(){return createFixture('windows-container-backend-',{writeInput:true});}
export function runnerFixture(){return createFixture('windows-container-backend-runner-');}
export function backendOptions(f:Awaited<ReturnType<typeof createFixture>>,overrides:Record<string,unknown>={}){
 const configuration=approvedConfiguration(f.dockerPath,f.dockerSha256);
 return{...baseOptions,dockerPath:f.dockerPath,approvedConfiguration:configuration,...overrides};
}
export function request(f:Awaited<ReturnType<typeof createFixture>>,over:Record<string,unknown>={}){
 return{profileId:'WORKSPACE_EXECUTE_NO_NETWORK',profileVersion:1,executable:f.executable,executableSha256:f.sha256,argv:['probe.js'],cwd:f.workspace,readRoots:[f.workspace],writeRoots:[f.workspace],networkPolicy:{mode:'none' as const},secretRefs:[],environment:{},timeoutMs:1000,rootIdentities:[],executableIdentity:{dev:'',ino:''},signal:new AbortController().signal,assertCurrent:()=>{},...over};
}
