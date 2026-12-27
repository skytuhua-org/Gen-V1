import {resolve,join,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {resolveDataDir,resolvePluginDir} from '../../packages/host-environment/index.ts';
import {Store} from '../../packages/storage/store.ts';
import {Service} from '../../packages/core/service.ts';
import {createRuntime} from '../../packages/runtime/index.ts';
import {accountResolver} from '../../packages/core/accounts.ts';
import {buildServer,buildWidgetServer,type MountRegistry} from './server.ts';
import {DevicePairingHost,buildRemoteReadSyncServer} from './device-pairing.ts';
import {ReadSyncHost} from '../../packages/core/read-sync.ts';
import {acquireProfileLease,type ProfileLease} from './profile-lease.ts';
import {createProtectedHermesService,type EffectServiceOptions} from './effect-service.ts';
import {WorkspaceRepository} from '../../packages/core/workspace-layout.ts';
import {workspaceHost} from './workspace-host.ts';
import {AttentionRepository} from '../../packages/core/attention.ts';
import type {AttentionDelivery} from '../../packages/contracts/attention.ts';
import {parseDesktopLayout,type DesktopLayout,type DesktopProjectPathRequest} from '../../packages/desktop-contract/index.ts';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat} from 'node:fs/promises';
import {readBoundFile} from '../../packages/core/file-access.ts';
import {readPackageVersion} from './package-metadata.ts';
import {loadInstalledPlugins,type PluginRegistry} from '../../packages/plugins/host.ts';
import {checkInstalledCompatibility} from '../../packages/plugins/installation.ts';
import type {ExecutionBackend} from '../../packages/core/execution-policy.ts';
import {createPersonalSkillCatalog} from '../../packages/skill-catalog/adapters.ts';
import {configureHostCapabilityFlags,readCapabilityFlagOverrides,capabilityEnabled,type CapabilityFlagKey} from '../../packages/core/capability-flags.ts';
import {createSidecarControlDriver,type ControlSidecarChannel} from '../../packages/core/control-sidecar-driver.ts';
import {controlDriverManifestV1Schema,type ControlDriverRegistrationV1} from '../../packages/contracts/interactive-control.ts';
import {HarnessError} from '../../packages/contracts/index.ts';
import {z} from 'zod';

export interface HostOptions {dataDir:string;port:number;widgetPort:number;dev:boolean;pluginDir?:string;launchToken?:string;capabilityFlags?:Readonly<Partial<Record<CapabilityFlagKey,boolean>>>;toolEffectFlags?:EffectServiceOptions['toolEffectFlags'];approvedBackendId?:string;isolationBackends?:readonly ExecutionBackend[];controlChannel?:ControlSidecarChannel;remoteTransport?:unknown;captureModelAttemptUsage?:boolean;promptModules?:boolean;progressiveSchemaCandidate?:boolean;retryDisabled?:boolean;verificationExecutor?:EffectServiceOptions['verificationExecutor'];verificationQaRuntimeFactory?:EffectServiceOptions['verificationQaRuntimeFactory']}
export interface RunningHost {attentionRead?():Promise<AttentionDelivery>;attentionAction?(type:'open'|'dismiss',eventId:string):Promise<{threadId?:string;dismissed?:boolean}>;origin:string;widgetOrigin:string;pid:number;close():Promise<void>;nativeLayout?:DesktopLayout;stopAll():Promise<{stopped:number;errors?:string[]}>;saveNativeLayout(layout:unknown):Promise<void>;validatePluginSurface?(surface:unknown):Promise<boolean>;pluginCompatibility?(version:string):Promise<{allowed:boolean}>;updateReadiness?():Promise<{idle:boolean}>;prepareUpdateClose?():Promise<{idle:boolean}>;controlAttach?(manifest:unknown):Promise<{registered:boolean}>;projectPath?(request:DesktopProjectPathRequest):Promise<{path:string;kind:'file'|'directory';openable:boolean}>;powerRead?():Promise<{tasks:number;schedules:number;keepAwakeTasks:boolean;keepAwakeSchedules:boolean}>}
export interface HostFactories {
 acquireProfile:typeof acquireProfileLease;
 createStore(dataDir:string):Store;
 createRuntime:typeof createRuntime;
 createService(store:Store,runtime:ReturnType<typeof createRuntime>,options?:EffectServiceOptions):Service|Promise<Service>;
 buildServer:typeof buildServer;
 buildWidgetServer:typeof buildWidgetServer;
 loadPlugins:typeof loadInstalledPlugins;
 createSkillCatalog:typeof createPersonalSkillCatalog;
}

function port(value:unknown,name:string):number {
 if(typeof value==='string'&&!/^\d{1,5}$/.test(value))throw new Error(`${name} must be a port between 1 and 65535.`);
 const parsed=typeof value==='string'?Number(value):value;
 if(typeof parsed!=='number'||!Number.isSafeInteger(parsed)||parsed<1||parsed>65535)throw new Error(`${name} must be a port between 1 and 65535.`);
 return parsed;
}
function remoteTransportOptions(env:NodeJS.ProcessEnv):Pick<HostOptions,'remoteTransport'> {
 const values=[env.HARNESS_REMOTE_HOST,env.HARNESS_REMOTE_PORT,env.HARNESS_REMOTE_TLS_CERT,env.HARNESS_REMOTE_TLS_KEY];
 if(values.every(value=>value===undefined))return {};
 try {
  if(!env.HARNESS_REMOTE_HOST?.trim()||!env.HARNESS_REMOTE_PORT||!env.HARNESS_REMOTE_TLS_CERT?.trim()||!env.HARNESS_REMOTE_TLS_KEY?.trim())return {remoteTransport:null};
  return {remoteTransport:{host:env.HARNESS_REMOTE_HOST.trim(),port:port(env.HARNESS_REMOTE_PORT,'HARNESS_REMOTE_PORT'),tls:{certPath:resolve(env.HARNESS_REMOTE_TLS_CERT),keyPath:resolve(env.HARNESS_REMOTE_TLS_KEY)},clientAuth:true as const}};
 } catch { return {remoteTransport:null}; }
}

const LAUNCH_TOKEN_PATTERN=/^[a-f0-9]{32,128}$/i;
function validateLaunchToken(value:string|undefined):string|undefined {
 if(value===undefined)return undefined;
 if(!LAUNCH_TOKEN_PATTERN.test(value))throw new HarnessError('INVALID_INPUT','HARNESS_DESKTOP_LAUNCH_TOKEN must be 32 to 128 hexadecimal characters.');
 return value;
}

export function readHostOptions(env:NodeJS.ProcessEnv=process.env):HostOptions {
 if(env.HARNESS_DATA_DIR!==undefined&&!env.HARNESS_DATA_DIR.trim())throw new Error('HARNESS_DATA_DIR must be a nonempty directory.');
 const launchToken=validateLaunchToken(env.HARNESS_DESKTOP_LAUNCH_TOKEN);
 const capabilityFlags=readCapabilityFlagOverrides(env);
 // M02 authority is host-operator configuration, never a renderer preference.
 // The same finite env keys that expose the host capability snapshot activate
 // the protected effect service; without them remote input fails closed.
 const toolEffectFlags:Partial<Record<'audit.effectsV1'|'security.authorityV1',boolean>>={};
 for(const key of ['audit.effectsV1','security.authorityV1'] as const)if(capabilityFlags[key]!==undefined)toolEffectFlags[key]=capabilityFlags[key];
 return {dataDir:resolveDataDir(env,homedir()),port:port(env.HARNESS_PORT??4317,'HARNESS_PORT'),widgetPort:port(env.HARNESS_WIDGET_PORT??4318,'HARNESS_WIDGET_PORT'),dev:env.HARNESS_DEV==='1',launchToken,...(Object.keys(capabilityFlags).length?{capabilityFlags}:{}),...(Object.keys(toolEffectFlags).length?{toolEffectFlags}:{}),...remoteTransportOptions(env)};
}

const controlDriverPackageTrustSchema=z.strictObject({
 version:z.literal(1),
 artifactSha256:controlDriverManifestV1Schema.shape.artifactSha256,
 adapterModuleSha256:controlDriverManifestV1Schema.shape.artifactSha256,
});

async function readPackagedFile(path:string,maxBytes:number){
 const info=await lstat(path);
 if(!info.isFile()||info.isSymbolicLink()||info.size>maxBytes)throw new Error('Invalid packaged control driver resource.');
 return readBoundFile(path,maxBytes);
}
async function hashPackagedFile(path:string){
 const info=await lstat(path);
 if(!info.isFile()||info.isSymbolicLink())throw new Error('Invalid packaged control driver resource.');
 const digest=createHash('sha256');
 for await(const chunk of createReadStream(path))digest.update(chunk as Buffer);
 return digest.digest('hex');
}

/** The packager pins the native output and physical ASAR independently of IPC. */
export async function verifyPackagedControlDriver(hostRoot:string,version:string,manifest:unknown):Promise<ControlDriverRegistrationV1[]>{
 if(basename(hostRoot)!=='host')throw new HarnessError('DRIVER_UNAVAILABLE','No packaged control driver is available.');
 const artifact=join(hostRoot,'packages/core/windows-control-bridge.node');
 const adapterModule=join(dirname(hostRoot),'app.asar');
 const trust=await readPackagedFile(join(hostRoot,'control-driver-trust.json'),1024)
  .then(bytes=>controlDriverPackageTrustSchema.parse(JSON.parse(bytes.toString('utf8'))))
  .catch(()=>{throw new HarnessError('DRIVER_UNAVAILABLE','The packaged control driver trust resource is missing or invalid.');});

 const parsed=controlDriverManifestV1Schema.safeParse(manifest);
 const driverId='gen-v1-windows-control-bridge',backendProofRef=`electron/${version}`;
 const targetIdentityFormat='gen-v1.control-target.v1',stopRoute='HOST_CANCEL';
 const captureBounds={maxWidth:8192,maxHeight:8192,maxBytes:33554432};
 const protocols=['browser-tab','native-window'] as const;
 if(!parsed.success||parsed.data.artifact!==artifact||parsed.data.adapterModule!==adapterModule||
    parsed.data.artifactSha256!==trust.artifactSha256||parsed.data.adapterModuleSha256!==trust.adapterModuleSha256||
    parsed.data.driverId!==driverId||parsed.data.backendProofRef!==backendProofRef||
    parsed.data.targetIdentityFormat!==targetIdentityFormat||parsed.data.stopRoute!==stopRoute||
    parsed.data.captureBounds.maxWidth!==captureBounds.maxWidth||parsed.data.captureBounds.maxHeight!==captureBounds.maxHeight||
    parsed.data.captureBounds.maxBytes!==captureBounds.maxBytes||parsed.data.apiProtocols.length!==protocols.length||
    !protocols.every(protocol=>parsed.data.apiProtocols.includes(protocol))){
  throw new HarnessError('DRIVER_ARTIFACT_MISMATCH','The control driver claim does not match the packaged identity.');
 }

 const [artifactDigest,adapterDigest]=await Promise.all([artifact,adapterModule].map(path=>hashPackagedFile(path))).catch(()=>{throw new HarnessError('DRIVER_ARTIFACT_MISMATCH','The packaged control driver files are missing or unreadable.');});
 if(artifactDigest!==trust.artifactSha256||adapterDigest!==trust.adapterModuleSha256){
  throw new HarnessError('DRIVER_ARTIFACT_MISMATCH','The packaged control driver files do not match the build digests.');
 }
 return protocols.map(apiProtocol=>({driverId:`${driverId}:${apiProtocol}`,packageDigest:trust.artifactSha256,apiProtocol,backendProofRef,targetIdentityFormat,captureBounds,supportsInputCancellation:true,stopRoute}));
}

/** One owned host, reused by the CLI and the desktop's real-Node sidecar. */
export async function launchHost(options:HostOptions,overrides:Partial<HostFactories>={}):Promise<RunningHost> {
 const hostPort=port(options.port,'HARNESS_PORT'),widgetPort=port(options.widgetPort,'HARNESS_WIDGET_PORT');
 if(hostPort===widgetPort)throw new Error('The host and widget ports must be different.');
 if(!options.dataDir.trim())throw new Error('The harness data directory must be nonempty.');
 const make:HostFactories={acquireProfile:acquireProfileLease,createStore:dataDir=>new Store(dataDir),createRuntime,createService:createProtectedHermesService,buildServer,buildWidgetServer,loadPlugins:loadInstalledPlugins,createSkillCatalog:createPersonalSkillCatalog,...overrides};
 let plugins:PluginRegistry|undefined,pluginLoadFailed=false,remoteApp:Awaited<ReturnType<typeof buildRemoteReadSyncServer>>|undefined;
 let profile:ProfileLease|undefined,store:Store|undefined,runtime:ReturnType<typeof createRuntime>|undefined,service:Service|undefined,app:Awaited<ReturnType<typeof buildServer>>|undefined,widgets:Awaited<ReturnType<typeof buildWidgetServer>>|undefined,closing:Promise<void>|undefined,accepting=false;
 let releaseCapabilities:(()=>void)|undefined;
 const close=()=>closing??= (async()=>{
  accepting=false;
  // Begin revoking task authority immediately, independently of HTTP/SSE close.
  const results=await Promise.allSettled([
   Promise.resolve().then(()=>app?.close()),
   Promise.resolve().then(()=>widgets?.close()),
   Promise.resolve().then(()=>remoteApp?.close()),
   Promise.resolve().then(()=>service?service.dispose():runtime?.dispose()),
   Promise.resolve().then(()=>plugins?.close()),
  ]);
  const failures:unknown[]=results.filter((result):result is PromiseRejectedResult=>result.status==='rejected').map(result=>result.reason);
  try{store?.close();}catch(error){failures.push(error);}
  try{profile?.close();}catch(error){failures.push(error);}
  try{releaseCapabilities?.();}catch(error){failures.push(error);}
  if(failures.length)throw new AggregateError(failures,`Could not close the harness: ${failures[0] instanceof Error?failures[0].message:'resource cleanup failed'}`);
 })();
 try {
  profile=make.acquireProfile(resolve(options.dataDir));
  releaseCapabilities=configureHostCapabilityFlags(options.capabilityFlags);
  store=make.createStore(profile.dataDir);runtime=make.createRuntime({dataDir:store.dataDir,accounts:accountResolver(store),...(options.progressiveSchemaCandidate===true?{progressiveSchemaCandidate:true}:{})});
  service=await make.createService(store,runtime,{toolEffectFlags:options.toolEffectFlags,...(options.captureModelAttemptUsage===true?{captureModelAttemptUsage:true}:{}),approvedBackendId:options.approvedBackendId??null,backends:options.isolationBackends??[],...(options.verificationExecutor?{verificationExecutor:options.verificationExecutor}:{}),...(options.verificationQaRuntimeFactory?{verificationQaRuntimeFactory:options.verificationQaRuntimeFactory}:{}),...(options.promptModules===true?{promptModules:true}:{}),...(options.progressiveSchemaCandidate===true?{progressiveSchemaCandidate:true}:{}),...(options.retryDisabled===true?{retryDisabled:true}:{})});
  const pluginRoot=resolve(options.pluginDir??resolvePluginDir(process.env,homedir()));
  const version=await readPackageVersion();
  try{plugins=await make.loadPlugins(pluginRoot,version);}catch{pluginLoadFailed=true;}
  const pluginFailures=plugins?.failures?.()??[];if(pluginFailures.length)pluginLoadFailed=true;
  const mounts:MountRegistry=new Map();
  app=await make.buildServer(service,{port:hostPort,widgetPort,dev:options.dev,mounts,skillCatalog:make.createSkillCatalog(store,{pluginRoot}),launchToken:options.launchToken});
  widgets=await make.buildWidgetServer(service,mounts,widgetPort);
  // Own both ports before recovering durable runs. A collision must not alter
  // another live host's task authority, and early clients must wait for recovery.
  app.addHook('onRequest',async(_request,reply)=>{if(!accepting)return reply.code(503).send({error:'The local harness is starting. Try again shortly.'});});
  widgets.addHook('onRequest',async(_request,reply)=>{if(!accepting)return reply.code(503).send({error:'The local harness is starting. Try again shortly.'});});
  await app.listen({host:'127.0.0.1',port:hostPort});
  await widgets.listen({host:'127.0.0.1',port:widgetPort});
  if(options.remoteTransport!==undefined&&capabilityEnabled('remote.readSyncV1')){
   try {
    const remoteCommands={command:(command:import('../../packages/contracts/index.ts').HostCommand)=>service!.command(command),durableInputAvailable:()=>service!.remoteDurableInputAvailable(),exactOperationApprovalAvailable:()=>service!.remoteExactOperationApprovalAvailable()};
    const pairingHost=new DevicePairingHost(store!,{submitInputAvailable:()=>service!.remoteDurableInputAvailable()&&service!.remoteExactOperationApprovalAvailable()});
    const remote=await buildRemoteReadSyncServer(pairingHost,new ReadSyncHost(store!,{},remoteCommands),options.remoteTransport);
    remote.addHook('onRequest',async(_request,reply)=>{if(!accepting)return reply.code(503).send({error:'The remote harness is starting. Try again shortly.'});});
    const config=options.remoteTransport as {host:string;port:number};
    await remote.listen({host:config.host,port:config.port});
    remoteApp=remote;
   } catch(error) {
    // Remote access is an explicitly optional surface. A bad endpoint never
    // falls back to another listener and never prevents the loopback host.
    console.warn('Remote access disabled:',error instanceof HarnessError?error.code:error instanceof Error?error.message:String(error));
   }
  }
  const hostAddress=app.server.address(),widgetAddress=widgets.server.address();
  if(!hostAddress||typeof hostAddress==='string'||!widgetAddress||typeof widgetAddress==='string')throw new Error('The local harness did not establish its loopback listeners.');
  await service.recover();
  accepting=true;
  const workspace=()=>new WorkspaceRepository(store!),attention=new AttentionRepository(store!);
  return {origin:`http://127.0.0.1:${hostAddress.port}`,widgetOrigin:`http://localhost:${widgetAddress.port}`,pid:process.pid,close,
   get nativeLayout(){return store&&typeof store.get==='function'?workspace().read().state.nativeLayout:undefined;},
   async saveNativeLayout(layout){if(!accepting)throw Error('Host is not accepting layout saves.');workspace().command({id:randomUUID(),type:'workspace.native.update',payload:{layout:parseDesktopLayout(layout)}});},
   stopAll:()=>service!.stopAll(),
   async attentionRead(){if(!accepting)throw Error('The host is not accepting attention requests.');return attention.claimDelivery();},
   async attentionAction(type,eventId){if(!accepting)throw Error('The host is not accepting attention requests.');if(type==='open')return attention.markOpen(eventId);attention.command({id:randomUUID(),eventId,type:'dismiss-popup'});return{dismissed:true};},
   validatePluginSurface:async surface=>await plugins?.validateSurface(surface as Parameters<PluginRegistry['validateSurface']>[0])===true,
   async pluginCompatibility(version){
    // Reload the active inventory for this decision; a separately installed
    // plug-in may have changed since download or application startup.
    return {allowed:(await checkInstalledCompatibility(pluginRoot,version)).compatible};
   },
   async projectPath(request){if(!accepting)throw Error('The host is not accepting project path requests.');return workspaceHost(service!).projects.desktopPath(request.projectId,request.threadId,request.path);},
   async updateReadiness(){return {idle:accepting&&!pluginLoadFailed&&!await plugins?.isBusy()&&service!.isUpdateIdle()};},
   async prepareUpdateClose(){accepting=false;const idle=service!.freezeForUpdate();return {idle:idle&&!pluginLoadFailed&&!await plugins?.isBusy()};},
   async powerRead(){if(!accepting)throw Error('The host is not accepting power reads.');return service!.powerActivity();},
   // Resolve trust from this server's own installed location (D02).
   async controlAttach(manifest){
    if(!accepting)throw new HarnessError('DRIVER_UNAVAILABLE','The host is not accepting control attachments.');
    if(!options.controlChannel)throw new HarnessError('DRIVER_UNAVAILABLE','No control driver transport is available.');
    const registrations=await verifyPackagedControlDriver(fileURLToPath(new URL('../../',import.meta.url)),version,manifest);
    if(!accepting)throw new HarnessError('DRIVER_UNAVAILABLE','The host is not accepting control attachments.');
    service!.attachControlDriver(createSidecarControlDriver(options.controlChannel),registrations);
    return {registered:true};
   },
  };
 }catch(error){await close().catch(()=>{});throw error;}
}
