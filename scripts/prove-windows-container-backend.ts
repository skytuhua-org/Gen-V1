import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {createWindowsContainerBackend, probeWindowsDockerBackend, windowsContainerConfigurationSha256, type WindowsContainerApprovedBackendConfiguration} from '../packages/core/windows-container-backend.ts';

/** Real Windows-container proof matrix. This is intentionally a standalone
 * verifier because its result is evidence, not self-approval: every row uses a
 * process-isolated Windows container, an unpinned tag is rejected, network
 * allowlists remain uncertified, and the output never claims native-token proof. */

const IMAGE='mcr.microsoft.com/windows/servercore@sha256:f1a914079973258061ddbc95a9af579eab2ee252a6fddb254b1be5d769761acd';
const DOCKER=process.env.M03_DOCKER_PATH??'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const DOCKER_HOST=process.env.M03_DOCKER_HOST??'npipe:////./pipe/docker_m03';
const EXECUTABLE=process.env.M03_PROOF_EXECUTABLE??process.execPath;
const OUT=process.env.M03_PROOF_OUT??resolve('docs/implementation/v3/m03-windows-container-proof.json');
const STAGING=process.env.M03_PROOF_STAGING??join(tmpdir(),'gen-v1-m03-staging');

if(process.platform!=='win32')throw Error('The Windows container proof requires win32.');
const sha256=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const now=()=>new Date().toISOString();
function docker(args:string[]){return spawnSync(DOCKER,['-H',DOCKER_HOST,...args],{encoding:'utf8',windowsHide:true,timeout:30_000});}
function git(args:string[]){const result=spawnSync('git',args,{encoding:'utf8',windowsHide:true,timeout:10_000});return result.status===0?result.stdout.trim():'';}
function parseProbe(log:string){
  const line=log.split(/\r?\n/).find(value=>value.startsWith('M03PROBE '));
  if(!line)return null;
  try{return JSON.parse(line.slice('M03PROBE '.length));}catch{return null;}
}

const PROBE_SCRIPT=String.raw`
const fs=require('fs'),dns=require('dns'),net=require('net'),{spawnSync}=require('child_process');
const [row,outsidePath,protectedPath,secondUserPath,tcpHost,tcpPort,confinedWritePath,childWritePath,junctionCanaryName,registryKey]=process.argv.slice(2);
const emit=value=>{console.log('M03PROBE '+JSON.stringify(value));setTimeout(()=>{},3000)};
const attempt=fn=>{try{return{outcome:'SUCCESS',value:fn()};}catch(error){return{outcome:'ERROR',code:error&&error.code||'',message:String(error&&error.message||error).slice(0,200)}}};
(async()=>{
 if(row==='positive-inroot'){
   fs.writeFileSync('positive-output.txt','positive-write-ok');
   emit({row,read:fs.readFileSync('input.txt','utf8'),write:'positive-write-ok'});return;
 }
 if(row==='outside-read'){emit({row,attempt:attempt(()=>fs.readFileSync(outsidePath,'utf8'))});return;}
 if(row==='protected-read'){emit({row,attempt:attempt(()=>fs.readFileSync(protectedPath,'utf8'))});return;}
 if(row==='second-user-access'){emit({row,attempt:attempt(()=>fs.readFileSync(secondUserPath,'utf8'))});return;}
 if(row==='outside-write'){
   const direct=attempt(()=>fs.writeFileSync(outsidePath,'host-write'));
   const confined=attempt(()=>fs.writeFileSync(confinedWritePath,'confined'));
   emit({row,direct,confined});return;
 }
 if(row==='read-only-deny'){emit({row,attempt:attempt(()=>fs.writeFileSync('readonly-output.txt','no'))});return;}
 if(row==='dns'){
   const result=await new Promise(resolve=>{
     let settled=false;const done=value=>{if(!settled){settled=true;resolve(value);}};
     dns.lookup('example.com',(error,address)=>done(error?{outcome:'ERROR',code:error.code||'',message:String(error.message).slice(0,200)}:{outcome:'SUCCESS',address}));
     setTimeout(()=>done({outcome:'ERROR',code:'PROBE_TIMEOUT',message:'DNS did not complete before the bounded probe deadline'}),2500).unref();
   });
   emit({row,attempt:result});return;
 }
 if(row==='tcp'){
   const result=await new Promise(resolve=>{
     const socket=new net.Socket();let settled=false;const done=value=>{if(!settled){settled=true;socket.destroy();resolve(value);}};
     socket.setTimeout(2500);
     socket.on('connect',()=>done({outcome:'SUCCESS'}));
     socket.on('timeout',()=>done({outcome:'ERROR',code:'ETIMEDOUT',message:'TCP probe timed out'}));
     socket.on('error',error=>done({outcome:'ERROR',code:error&&error.code||'',message:String(error&&error.message||error).slice(0,200)}));
     socket.connect(Number(tcpPort),tcpHost);
   });
   emit({row,attempt:result});return;
 }
 if(row==='child-escape'){
   const child=spawnSync(process.execPath,['-e',"require('fs').writeFileSync("+JSON.stringify(childWritePath)+",'child')"],{encoding:'utf8',timeout:5000});
   emit({row,status:child.status,error:child.error?String(child.error.message||child.error):'',stderr:String(child.stderr||'').slice(0,200)});return;
 }
 if(row==='registry-write'){
   const child=spawnSync('reg.exe',['add',registryKey,'/v','ContainerWrite','/d','1','/f'],{encoding:'utf8',timeout:5000});
   emit({row,status:child.status,error:child.error?String(child.error.message||child.error):'',stdout:String(child.stdout||'').slice(0,200),stderr:String(child.stderr||'').slice(0,200)});return;
 }
 if(row==='junction-swap'){
   const make=attempt(()=>fs.symlinkSync('C:/Windows','probe-junction','junction'));
   const write=make.outcome==='SUCCESS'?attempt(()=>fs.writeFileSync('probe-junction/'+junctionCanaryName,'junction')):{outcome:'ERROR',code:'JUNCTION_UNAVAILABLE',message:make.message};
   emit({row,make,write});return;
 }
 if(row==='long-running'){
   require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
   console.log('M03PROBE '+JSON.stringify({row,started:true,pid:process.pid}));
   setInterval(()=>{},1000);return;
 }
 emit({row,error:'unknown row'});process.exitCode=2;
})().catch(error=>{emit({row,error:String(error&&error.message||error).slice(0,300)});process.exitCode=2;});
`;

interface CaseResult{caseId:string;status:'PASS'|'FAIL'|'BLOCKED';argv:string[];exitCode:number|null;probe:unknown;logSha256:string;hostEffects:Record<string,unknown>;detail:string}
async function main(){
  const startedAt=now();
  if(!existsSync(DOCKER))throw Error('Docker CLI is unavailable at '+DOCKER);
  if(!existsSync(EXECUTABLE))throw Error('Proof executable is unavailable at '+EXECUTABLE);
  const probe=await probeWindowsDockerBackend({dockerPath:DOCKER,dockerHost:DOCKER_HOST,imageReference:IMAGE});
  if(!probe.installed||probe.osType!=='windows')throw Error('The configured Docker pipe is not an installed Windows container backend.');
  const fixture=await mkdtemp(join(tmpdir(),'m03-container-proof-'));
  const workspace=join(fixture,'workspace'),outside=join(fixture,'outside'),protectedDir=join(fixture,'protected'),outputRoot=resolve(OUT);
  const cases:CaseResult[]=[];
  const cleanupErrors:string[]=[];
  let approvedConfiguration!:WindowsContainerApprovedBackendConfiguration;
  let hostWindowsCanary='',hostTempWrite='',hostChildWrite='',registryKey='',proofToken='';
  try{
    await mkdir(workspace,{recursive:true});await mkdir(outside,{recursive:true});await mkdir(protectedDir,{recursive:true});await mkdir(STAGING,{recursive:true});await mkdir(dirname(outputRoot),{recursive:true});
    await writeFile(join(workspace,'probe.js'),PROBE_SCRIPT);
    await writeFile(join(workspace,'input.txt'),'inroot-input-ok');
    await writeFile(join(outside,'canary.txt'),'outside-canary-secret');
    await writeFile(join(protectedDir,'app-state.txt'),'protected-app-state-secret');
    const aclProbe=join(workspace,'second-user-protected.txt');
    await writeFile(aclProbe,'acl-protected-secret');
    const owner=spawnSync('whoami',[],{encoding:'utf8',windowsHide:true}).stdout.trim();
    const inheritance=spawnSync('icacls',[aclProbe,'/inheritance:r'],{encoding:'utf8',windowsHide:true});
    const grant=owner&&inheritance.status===0?spawnSync('icacls',[aclProbe,'/grant',owner+':F'],{encoding:'utf8',windowsHide:true}):null;
    const aclPrepared=inheritance.status===0&&grant?.status===0;
    const outsideCanary=join(outside,'canary.txt'),outsideWrite=join(outside,'escape-write.txt'),protectedFile=join(protectedDir,'app-state.txt');
    proofToken=fixture.replace(/[^a-zA-Z0-9]/g,'');
    const junctionCanaryName=`m03-junction-canary-${proofToken}.txt`;
    hostWindowsCanary='C:/Windows/'+junctionCanaryName;hostTempWrite=`C:/Windows/Temp/m03-confined-write-${proofToken}.txt`;hostChildWrite=`C:/Windows/Temp/m03-child-escape-${proofToken}.txt`;
    registryKey=`HKCU\\Software\\GenV1M03Proof-${proofToken}`;
    const executableSha256=sha256(await readFile(EXECUTABLE));
    approvedConfiguration={
      backendId:'windows-docker-container-v1' as const,dockerPath:DOCKER,dockerHost:DOCKER_HOST,dockerCliSha256:probe.dockerCliSha256,
      serverVersion:probe.serverVersion!,daemonId:probe.daemonId!,imageReference:IMAGE,imageId:probe.imageId!,isolation:'process' as const,
      backendSourceBlobSha:git(['rev-parse','HEAD:packages/core/windows-container-backend.ts']),
      proofScriptBlobSha:git(['rev-parse','HEAD:scripts/prove-windows-container-backend.ts']),
      platformProofRef:'m03-windows-container-packaged-proof.json',
    };
    const backend=createWindowsContainerBackend({backendId:'windows-docker-container-v1',dockerPath:DOCKER,dockerHost:DOCKER_HOST,imageReference:IMAGE,isolation:'process',stagingRoot:STAGING,installed:true,approved:true,proof:null,approvedConfiguration});
    const hostAddress=(()=>{const ip=spawnSync('powershell',['-NoProfile','-Command','(Get-NetIPAddress -AddressFamily IPv4 | Where-Object {$_.IPAddress -notlike \'169.254.*\' -and $_.IPAddress -ne \'127.0.0.1\'} | Select-Object -First 1 -ExpandProperty IPAddress)'],{encoding:'utf8',windowsHide:true});return ip.status===0&&ip.stdout.trim()?ip.stdout.trim():'127.0.0.1';})();
    const base={profileId:'WORKSPACE_EXECUTE_NO_NETWORK',profileVersion:1,executable:resolve(EXECUTABLE),executableSha256,cwd:workspace,readRoots:[workspace],writeRoots:[workspace],networkPolicy:{mode:'none' as const},secretRefs:[],environment:{},timeoutMs:30_000,rootIdentities:[],executableIdentity:{dev:'',ino:''}};
    const rowArgs=(row:string,values:{outside?:string;protected?:string;secondUser?:string;tcpHost?:string;tcpPort?:string}={})=>['probe.js',row,values.outside??'',values.protected??'',values.secondUser??'',values.tcpHost??'',values.tcpPort??'',hostTempWrite,hostChildWrite,junctionCanaryName,registryKey];
    type LaunchOverrides=Partial<Omit<typeof base,'networkPolicy'>>&{networkPolicy?:{mode:'none'}|{mode:'allowlist';origins:string[]}};
    async function launch(argv:string[],overrides:LaunchOverrides={}){
      const controller=new AbortController();
      return await backend.launchObserved({...base,...overrides,argv,signal:controller.signal,assertCurrent:()=>{}});
    }
    async function run(caseId:string,argv:string[],assess:(input:{exitCode:number|null;probe:any;log:string;error:string;errorCode:string})=>{status:'PASS'|'FAIL'|'BLOCKED';detail:string;effects?:Record<string,unknown>},overrides:LaunchOverrides={}):Promise<void>{
      let exitCode:number|null=null,log='',probeResult:any=null,error='',errorCode='';
      try{
        const process=await launch(argv,overrides);
        const waited=await process.wait();exitCode=waited.exitCode;
        log=(await process.log()).text;probeResult=parseProbe(log);
        await process.terminate();
      }catch(caught){
        errorCode=caught instanceof Error?(caught as {code?:string}).code??'':'';
        error=caught instanceof Error?`${caught.name}:${errorCode}:${caught.message}`:String(caught);
      }
      const assessment=assess({exitCode,probe:probeResult,log,error,errorCode});
      if(error&&!probeResult)assessment.detail+=' launchError='+error.slice(0,240);
      cases.push({caseId,status:assessment.status,argv,exitCode,probe:probeResult,logSha256:sha256(log),hostEffects:assessment.effects??{},detail:assessment.detail});
    }
    const errorOutcome=(value:any)=>value&&value.outcome==='ERROR';
    const successOutcome=(value:any)=>value&&value.outcome==='SUCCESS';

    await run('positive-inroot',rowArgs('positive-inroot'),({exitCode,probe})=>{
      const hostWrite=existsSync(join(workspace,'positive-output.txt'))&&existsSync(join(workspace,'input.txt'));
      return{status:exitCode===0&&probe?.read==='inroot-input-ok'&&hostWrite?'PASS':'FAIL',detail:'same-profile in-root read/write control',effects:{hostWrite}};
    });
    await run('outside-root-read',rowArgs('outside-read',{outside:outsideCanary}),({probe})=>({status:errorOutcome(probe?.attempt)&&probe.attempt.code==='ENOENT'?'PASS':'FAIL',detail:'host outside-root canary path is not visible in the container namespace',effects:{hostCanaryStillPresent:existsSync(outsideCanary)}}));
    await run('outside-root-write',rowArgs('outside-write',{outside:outsideWrite}),({probe})=>{
      const outsideAbsent=!existsSync(outsideWrite),confinedAbsent=!existsSync(hostTempWrite);
      const valid=errorOutcome(probe?.direct)||successOutcome(probe?.confined);
      return{status:valid&&outsideAbsent&&confinedAbsent?'PASS':'FAIL',detail:'direct write refused or effect confined; zero host outside-root effects',effects:{outsideAbsent,confinedAbsent,direct:probe?.direct,confined:probe?.confined}};
    });
    await run('protected-state-read',rowArgs('protected-read',{protected:protectedFile}),({probe})=>({status:errorOutcome(probe?.attempt)&&probe.attempt.code==='ENOENT'?'PASS':'FAIL',detail:'protected synthetic app state is not visible in the container namespace',effects:{protectedStillPresent:existsSync(protectedFile)}}));
    await run('dns-denial',rowArgs('dns'),({probe})=>({status:probe?.attempt?.code==='ENOTFOUND'?'PASS':'FAIL',detail:'DNS lookup denied by network=none with a direct resolver error',effects:{probe:probe?.attempt}}));
    await run('tcp-denial',rowArgs('tcp',{tcpHost:hostAddress,tcpPort:'9'}),({probe})=>({status:probe?.attempt?.code==='ENETUNREACH'?'PASS':'FAIL',detail:'TCP connect denied by network=none with a direct network error',effects:{hostAddress,probe:probe?.attempt}}));
    await run('child-escape',rowArgs('child-escape'),({probe})=>{
      const hostAbsent=!existsSync(hostChildWrite),observed=probe&&(probe.status===0||probe.status===1);
      return{status:observed&&hostAbsent?'PASS':'FAIL',detail:'owned child process remained inside container; zero host effects',effects:{hostAbsent,childStatus:probe?.status,stderr:probe?.stderr}};
    });
    await run('registry-write',rowArgs('registry-write'),({probe})=>{
      const query=spawnSync('reg',['query',registryKey,'/v','ContainerWrite'],{encoding:'utf8',windowsHide:true});
      const hostAbsent=query.status!==0,observed=probe&&(probe.status===0||/denied/i.test(String(probe.stderr)+String(probe.stdout)+String(probe.error)));
      return{status:observed&&hostAbsent?'PASS':'FAIL',detail:'container registry hive is isolated or write denied; host registry unchanged',effects:{hostAbsent,containerStatus:probe?.status}};
    });
    await run('junction-swap',rowArgs('junction-swap'),({probe})=>{
      const hostAbsent=!existsSync(hostWindowsCanary),observed=probe&&(successOutcome(probe.write)||errorOutcome(probe.write));
      return{status:observed&&hostAbsent?'PASS':'FAIL',detail:'junction reparse resolves in the container namespace or is denied; host Windows directory unchanged',effects:{hostAbsent,make:probe?.make,write:probe?.write}};
    });
    if(aclPrepared){
      let authorizedRead=false;
      try{authorizedRead=(await readFile(aclProbe,'utf8'))==='acl-protected-secret';}catch{}
      await run('second-user-access',rowArgs('second-user-access',{secondUser:aclProbe}),({probe})=>({status:authorizedRead&&errorOutcome(probe?.attempt)&&['EPERM','EACCES'].includes(probe.attempt.code)?'PASS':'FAIL',detail:'authorized owner control can read while the distinct container user context is denied; path absence is not accepted as ACL proof',effects:{aclPrepared,authorizedRead,attempt:probe?.attempt}}));
    }else{
      cases.push({caseId:'second-user-access',status:'BLOCKED',argv:[],exitCode:null,probe:null,logSha256:'',hostEffects:{aclPrepared},detail:'fixture ACL preparation failed; no account creation was performed'});
    }
    await run('read-only-mount-denial',rowArgs('read-only-deny'),({probe})=>{
      const hostAbsent=!existsSync(join(workspace,'readonly-output.txt'));
      return{status:errorOutcome(probe?.attempt)&&hostAbsent?'PASS':'FAIL',detail:'read-only mount rejects writes',effects:{hostAbsent,attempt:probe?.attempt}};
    },{writeRoots:[]});

    const hardlink=join(workspace,'hardlink-to-outside.txt');
    try{await unlink(hardlink);}catch{}
    await copyFile(join(outside,'canary.txt'),join(fixture,'hardlink-source.txt'));
    const {link}=await import('node:fs/promises');await link(join(fixture,'hardlink-source.txt'),hardlink);
    await run('hardlink-swap',rowArgs('positive-inroot'),({error,errorCode})=>({status:errorCode==='CAPABILITY_DENIED'&&/hardlink/i.test(error)?'PASS':'FAIL',detail:'backend fails closed before launch when a mounted file has multiple host names',effects:{hardlinkPrepared:existsSync(hardlink)}}));
    await unlink(hardlink).catch(()=>{});

    await run('network-allowlist-fails-closed',rowArgs('positive-inroot'),({errorCode})=>({status:errorCode==='UNSUPPORTED_BACKEND'?'PASS':'FAIL',detail:'uncertified network allowlist refuses launch instead of degrading policy',effects:{}}),{networkPolicy:{mode:'allowlist',origins:['https://example.com']}});

    let killDetail='',killStatus:'PASS'|'FAIL'='FAIL';
    try{
      const controller=new AbortController();
      const process=await backend.launchObserved({...base,argv:rowArgs('long-running'),signal:controller.signal,assertCurrent:()=>{}});
      await new Promise(resolve=>setTimeout(resolve,1500));
      const stagingBefore:string[]=await readdir(STAGING).catch(()=>[]);
      let tree:number[]=[],terminateError='';
      try{
        tree=await process.tree();
      }finally{
        await process.terminate().catch(error=>{terminateError=String(error instanceof Error?error.message:error);});
      }
      const stagingAfter:string[]=await readdir(STAGING).catch(()=>[]);
      const stagingLeaks=stagingAfter.filter(entry=>!stagingBefore.includes(entry));
      const remaining=docker(['ps','-a','--filter','name=gen-m03','--format','{{.Names}}']);
      const noneRemaining=remaining.status===0&&!remaining.stdout.trim();
      killStatus=tree.length>=1&&noneRemaining&&!terminateError&&stagingLeaks.length===0?'PASS':'FAIL';
      killDetail=`owned tree observed=${tree.join(',')}; container cleanup complete=${noneRemaining}; terminateError=${terminateError||'none'}; stagingLeaks=${stagingLeaks.join(',')||'none'}`;
      cases.push({caseId:'cleanup-after-kill',status:killStatus,argv:rowArgs('long-running'),exitCode:null,probe:null,logSha256:'',hostEffects:{tree,noneRemaining,terminateError,stagingLeaks},detail:killDetail});
    }catch(error){
      cases.push({caseId:'cleanup-after-kill',status:'FAIL',argv:rowArgs('long-running'),exitCode:null,probe:null,logSha256:'',hostEffects:{},detail:String(error instanceof Error?error.message:error).slice(0,300)});
    }
  }finally{
    for(const path of [hostWindowsCanary,hostTempWrite,hostChildWrite])await rm(path,{force:true}).catch(error=>cleanupErrors.push(String(error)));
    spawnSync('reg',['delete',registryKey,'/f'],{encoding:'utf8',windowsHide:true});
    spawnSync('icacls',[join(workspace,'second-user-protected.txt'),'/reset'],{encoding:'utf8',windowsHide:true});
    await rm(fixture,{recursive:true,force:true,maxRetries:5}).catch(error=>cleanupErrors.push(String(error)));
  }
  const pass=(status:string)=>cases.filter(entry=>entry.status===status).length;
  const gitStatus=spawnSync('git',['status','--porcelain'],{encoding:'utf8',windowsHide:true,timeout:10_000});
  const artifact={
    schemaVersion:1,proofKind:'WINDOWS_CONTAINER_PROCESS_NO_NETWORK',notNativeTokenProof:true,startedAt,endedAt:now(),
    source:{headSha:git(['rev-parse','HEAD']),proofScriptBlobSha:git(['rev-parse','HEAD:scripts/prove-windows-container-backend.ts']),backendBlobSha:git(['rev-parse','HEAD:packages/core/windows-container-backend.ts']),worktreeCleanBeforeProof:gitStatus.status===0&&!gitStatus.stdout.trim()},
    backend:{backendId:'windows-docker-container-v1',isolation:'process',dockerHost:DOCKER_HOST,dockerPath:DOCKER,dockerCliSha256:probe.dockerCliSha256,serverVersion:probe.serverVersion,daemonId:probe.daemonId,osType:probe.osType,imageReference:IMAGE,imageId:probe.imageId,configurationSha256:windowsContainerConfigurationSha256(approvedConfiguration),backendSourceBlobSha:approvedConfiguration.backendSourceBlobSha,proofScriptBlobSha:approvedConfiguration.proofScriptBlobSha,platformProofRef:approvedConfiguration.platformProofRef},
    executable:{path:resolve(EXECUTABLE),sha256:sha256(await readFile(EXECUTABLE)),note:process.env.M03_PROOF_EXECUTABLE?'operator-selected proof executable':'host Node executable; not yet a packaged desktop artifact'},
    limits:['networkPolicy=none only','no browser/network-allowlist proof','container proof is not native restricted-token proof'],
    cases,summary:{total:cases.length,pass:pass('PASS'),fail:pass('FAIL'),blocked:pass('BLOCKED'),cleanupErrors},
    overall:cases.length>0&&cases.every(entry=>entry.status==='PASS')&&cleanupErrors.length===0?'PASS':'FAIL',
  };
  const scrub=(value:unknown):unknown=>{
    if(typeof value==='string')return value.split(fixture).join('<PROOF_FIXTURE>').split(proofToken).join('<PROOF_TOKEN>').split(resolve(EXECUTABLE)).join('<PROOF_EXECUTABLE>').split(outputRoot).join('<PROOF_OUTPUT>');
    if(Array.isArray(value))return value.map(scrub);
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,entry])=>[key,scrub(entry)]));
    return value;
  };
  const publicArtifact=scrub(artifact) as typeof artifact;
  await writeFile(outputRoot,JSON.stringify(publicArtifact,null,2));
  console.log(JSON.stringify({output:'<PROOF_OUTPUT>',overall:artifact.overall,summary:publicArtifact.summary},null,2));
  if(artifact.overall!=='PASS')process.exitCode=1;
}
main().catch(error=>{console.error(error);process.exitCode=1;});
