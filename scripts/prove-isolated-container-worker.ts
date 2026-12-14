import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {existsSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {sha256Hex as sha256} from './hashing.ts';
import {createWindowsContainerBackend,windowsContainerConfigurationSha256,type WindowsContainerApprovedBackendConfiguration} from '../packages/core/windows-container-backend.ts';
import type {ExecutionBackend} from '../packages/core/execution-policy.ts';
import {IsolatedExtensionHost,createBackendWorkerLauncher,createSpawnWorkerLauncher} from '../packages/plugins/isolated-host.ts';
import {admitIsolatedPackage} from '../packages/plugins/lifecycle.ts';

/** Real M13 backend-binding proof: activate the WorkerFrameV1 plugin worker in
 * the approved Windows Docker container, exchange authenticated frames over
 * Docker's private attach pipes, exercise data/network/package authority
 * boundaries, update the generation reversibly and confirm stop cleanup. This
 * evidence is distinct from the M03 platform proof and never turns a working
 * IPC channel into a native-token security claim. */

const now=()=>new Date().toISOString();
const IMAGE='mcr.microsoft.com/windows/servercore@sha256:f1a914079973258061ddbc95a9af579eab2ee252a6fddb254b1be5d769761acd';
const DOCKER=process.env.M03_DOCKER_PATH??'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const DOCKER_HOST=process.env.M03_DOCKER_HOST??'npipe:////./pipe/docker_m03';
const STAGING=process.env.M03_PROOF_STAGING??join(tmpdir(),'gen-v1-m03-staging');
const M03_ARTIFACT=resolve(process.env.M13_M03_PROOF??'docs/implementation/v3/m03-windows-container-proof.json');
const OUT=resolve(process.env.M13_WORKER_PROOF_OUT??'docs/implementation/v3/m13-isolated-container-worker-proof.json');
const WORKER_ENTRY=resolve(process.env.M13_WORKER_ENTRY??'dist/plugin-worker/worker-entry.mjs');
const REPO_ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');

export function readPackageVersion(repoRoot=REPO_ROOT):string{
 const pkg=JSON.parse(readFileSync(join(repoRoot,'package.json'),'utf8')) as {version?:unknown};
 if(typeof pkg.version!=='string'||!pkg.version.trim())throw Error('package.json is missing a valid version.');
 return pkg.version.trim();
}

export function isWorkerEnvironmentAllowlisted(workerEnv:Record<string,string>|undefined,hostEnv:NodeJS.ProcessEnv=process.env):boolean{
 if(workerEnv?.M13_HOST_CANARY)return false;
 const values=Object.values(workerEnv??{}).join('\n').toLowerCase();
 const homeRoots=[hostEnv.USERPROFILE,hostEnv.HOME].filter((value):value is string=>typeof value==='string'&&value.trim().length>0);
 for(const home of homeRoots){
  const normalized=home.trim().toLowerCase();
  const variants=new Set([normalized,normalized.replaceAll('\\','/'),normalized.replaceAll('/','\\')]);
  for(const candidate of variants)if(values.includes(candidate))return false;
 }
 return true;
}

interface Fixture{directory:string;packageDir:string;dataDir:string;digest:string;manifest:unknown}
const isolated=(version:string)=>({manifestVersion:2,pluginId:'sample-ext',version,declaredCapabilities:['tools.invoke','data.read','data.write'],toolSchemas:[{name:'echo',parameters:{type:'object'}},{name:'probe',parameters:{type:'object'}}],dataNamespace:'sample-ext',executionProfileRef:'WORKSPACE_EXECUTE_NO_NETWORK'});
const makeHostEntry=(outsideCanaryPath:string)=>String.raw`import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import dns from 'node:dns/promises';
const OUTSIDE_CANARY=${JSON.stringify(outsideCanaryPath)};
export default {
 async activate(context){
  return {
   operations:{
    echo:async(input)=>({echo:input}),
    probe:async()=>{
     const attempt=async fn=>{try{return{outcome:'SUCCESS',value:await fn()};}catch(error){return{outcome:'ERROR',code:error&&error.code||'',message:String(error&&error.message||error).slice(0,160)}}};
     const writeData=await attempt(async()=>{await writeFile(context.dataDir+'/worker-data.txt','private-write-ok');return 'private-write-ok'});
     const readData=await attempt(()=>readFile(context.dataDir+'/worker-data.txt','utf8'));
     const outsideRead=await attempt(()=>readFile(OUTSIDE_CANARY,'utf8'));
     const packageDir=fileURLToPath(new URL('..',import.meta.url));
     const packageWrite=await attempt(()=>writeFile(packageDir+'/escaped.txt','no'));
     const dnsLookup=await attempt(()=>dns.lookup('example.com'));
     return{contextKeys:Object.keys(context).sort(),writeData,readData,outsideRead,packageWrite,dnsLookup,environment:process.env};
    }
   },
   close:async()=>{}
  };
 }
};`;
async function fixture(root:string,version:string,outsideCanaryPath:string):Promise<Fixture>{
 const directory=join(root,'fixture-'+version),packageDir=join(directory,'pkg'),dataDir=join(directory,'data');
 await mkdir(join(packageDir,'frontend'),{recursive:true});await mkdir(join(packageDir,'host'));await mkdir(dataDir,{recursive:true});
 const manifestJson={id:'sample-ext',name:'Sample extension',version,apiVersion:1,compatibleGenVersions:'>=0.6.0 <0.7.0',frontendEntry:'frontend/index.html',hostEntry:'host/main.mjs'};
 const files:Record<string,string>={'plugin.json':JSON.stringify(manifestJson),'isolated.json':JSON.stringify(isolated(version)),'frontend/index.html':'<p>Sample</p>','host/main.mjs':makeHostEntry(outsideCanaryPath)};
 for(const [path,bytes]of Object.entries(files))await writeFile(join(packageDir,path),bytes);
 const inventory={version:1,files:Object.entries(files).map(([path,bytes])=>({path,bytes:Buffer.byteLength(bytes),sha256:sha256(bytes)}))};
 const raw=JSON.stringify(inventory);await writeFile(join(packageDir,'plugin-files.json'),raw);
 return{directory,packageDir,dataDir,digest:sha256(raw),manifest:null};
}
async function main(){
 if(process.platform!=='win32')throw Error('The isolated container worker proof requires win32.');
 const startedAt=now(),checks:Record<string,unknown>={},errors:string[]=[];
 const genVersion=readPackageVersion();
 if(!existsSync(WORKER_ENTRY))throw Error('Built worker entry is missing at '+WORKER_ENTRY);
 const m03=JSON.parse(await readFile(M03_ARTIFACT,'utf8')) as {overall?:string;backend?:Record<string,string>;endedAt?:string;source?:Record<string,unknown>};
 if(m03.overall!=='PASS'||!m03.backend)throw Error('The M03 platform proof artifact is not a PASS artifact.');
 const approvedConfiguration:WindowsContainerApprovedBackendConfiguration={
  backendId:'windows-docker-container-v1',dockerPath:DOCKER,dockerHost:DOCKER_HOST,
  dockerCliSha256:m03.backend.dockerCliSha256!,serverVersion:m03.backend.serverVersion!,daemonId:m03.backend.daemonId!,
  imageReference:IMAGE,imageId:m03.backend.imageId!,isolation:'process',
  backendSourceBlobSha:m03.backend.backendSourceBlobSha!,proofScriptBlobSha:m03.backend.proofScriptBlobSha!,platformProofRef:m03.backend.platformProofRef!,
 };
 const configurationSha256=windowsContainerConfigurationSha256(approvedConfiguration);
 const proof={platformProofRef:approvedConfiguration.platformProofRef,platform:'win32' as const,status:'PASS' as const,recordedAt:m03.endedAt??startedAt,evidenceRef:M03_ARTIFACT,backendId:approvedConfiguration.backendId,backendConfigurationSha256:configurationSha256,backendSourceBlobSha:approvedConfiguration.backendSourceBlobSha,proofScriptBlobSha:approvedConfiguration.proofScriptBlobSha};
 const backend=createWindowsContainerBackend({backendId:'windows-docker-container-v1',dockerPath:DOCKER,dockerHost:DOCKER_HOST,imageReference:IMAGE,isolation:'process',stagingRoot:STAGING,installed:true,approved:true,proof,approvedConfiguration});
 const root=await mkdtemp(join(tmpdir(),'m13-isolated-proof-'));
 const canaryDir=await mkdtemp(join(tmpdir(),'m13-outside-canary-'));
 const outsideCanaryPath=join(canaryDir,'outside-canary.txt');
 try{
  await mkdir(STAGING,{recursive:true});await mkdir(dirname(OUT),{recursive:true});
  await writeFile(outsideCanaryPath,'outside-canary-secret');
  const first=await fixture(root,'1.0.0',outsideCanaryPath);
  const admitted=await admitIsolatedPackage(first.packageDir,first.digest);
  if(!admitted)throw Error('The fixture did not admit as an isolated package.');
  const workerLauncher=(selected:ExecutionBackend)=>createBackendWorkerLauncher({backend:selected,entryPath:WORKER_ENTRY,genVersion});
  const host=new IsolatedExtensionHost({enabled:()=>true,approvedBackendId:()=>backend.backendId,backends:()=>[backend],launcher:createSpawnWorkerLauncher({entryPath:WORKER_ENTRY,genVersion}),productionLauncher:workerLauncher});
  host.register(admitted.manifest,{packageDir:first.packageDir,dataDir:first.dataDir},['proof']);
  const lease=await host.activate('sample-ext');
  checks.activation=lease.state==='ACTIVE'&&lease.generation===1&&lease.registrations.some(row=>row.kind==='tool'&&row.id==='probe');
  const echo=await host.dispatch('sample-ext','echo',{hello:'container'});
  checks.echo=(echo as {echo?:{hello?:string}}).echo?.hello==='container';
  const probe=await host.dispatch('sample-ext','probe',null) as {contextKeys?:string[];writeData?:{outcome:string};readData?:{outcome:string;value?:string};outsideRead?:{outcome:string;code?:string};packageWrite?:{outcome:string};dnsLookup?:{outcome:string;code?:string};environment?:Record<string,string>};
  checks.contextBoundary=JSON.stringify(probe.contextKeys)===JSON.stringify(['dataDir','genVersion']);
  checks.privateDataWritable=probe.writeData?.outcome==='SUCCESS'&&probe.readData?.value==='private-write-ok';
  checks.outsideHostFileNotVisible=probe.outsideRead?.outcome==='ERROR'&&probe.outsideRead.code==='ENOENT';
  checks.packageReadOnly=probe.packageWrite?.outcome==='ERROR';
  checks.networkNone=probe.dnsLookup?.outcome==='ERROR';
  checks.environmentAllowlisted=isWorkerEnvironmentAllowlisted(probe.environment);
  const second=await fixture(root,'1.0.1',outsideCanaryPath);
  const admittedSecond=await admitIsolatedPackage(second.packageDir,second.digest);
  if(!admittedSecond)throw Error('The updated fixture did not admit as an isolated package.');
  const updated=await host.update('sample-ext',{manifest:admittedSecond.manifest,packageDir:second.packageDir,dataDir:first.dataDir,requiresMigration:false});
  checks.reversibleUpdate=updated.status==='UPDATED'&&updated.lease.generation===2;
  const probeAfter=updated.status==='UPDATED'?await host.dispatch('sample-ext','probe',null) as {readData?:{value?:string}}:null;
  checks.updatePreservesData=probeAfter?.readData?.value==='private-write-ok';
  const stopped=await host.disable('sample-ext');
  checks.confirmedStop=stopped==='STOPPED';
  checks.noWritableGeneration=host.record('sample-ext')?.lease?.state==='STOPPED';
 }catch(error){errors.push(error instanceof Error?`${error.name}:${(error as {code?:string}).code??''}:${error.message}`:String(error));}
 finally{
  await rm(canaryDir,{recursive:true,force:true,maxRetries:5}).catch(()=>{});
  await rm(root,{recursive:true,force:true,maxRetries:5}).catch(()=>{});
 }
 const passed=Object.values(checks).every(value=>value===true)&&errors.length===0;
 const artifact={schemaVersion:1,proofKind:'M13_ISOLATED_CONTAINER_WORKER_V1',startedAt,endedAt:now(),overall:passed?'PASS':'FAIL',checks,errors,m03ProofRef:M03_ARTIFACT,backend:{backendId:approvedConfiguration.backendId,configurationSha256,backendSourceBlobSha:approvedConfiguration.backendSourceBlobSha,proofScriptBlobSha:approvedConfiguration.proofScriptBlobSha,imageReference:IMAGE},worker:{entry:WORKER_ENTRY,entrySha256:sha256(await readFile(WORKER_ENTRY))},limits:['Windows Docker process-isolated container proof only; not native restricted-token proof','networkPolicy=none only','synthetic package and data fixture'],source:{headSha:process.env.GIT_HEAD??'',m03Source:m03.source??{}}};
 await mkdir(dirname(OUT),{recursive:true});await writeFile(OUT,JSON.stringify(artifact,null,2));
 console.log(JSON.stringify({output:OUT,overall:artifact.overall,checks},null,2));
 if(!passed)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 main().catch(error=>{console.error(error);process.exitCode=1;});
}
