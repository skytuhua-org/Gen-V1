import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {PlatformProof} from './execution-policy.ts';
import {fileSha256,stableJson} from './security.ts';
import {MAX_COMMAND_BYTES,backendError,runBackendCommand,text,type BackendCommandRunner} from './windows-container-command.ts';

export interface WindowsContainerApprovedBackendConfiguration{
  backendId:'windows-docker-container-v1';
  dockerPath:string;
  dockerHost:string;
  dockerCliSha256:string;
  serverVersion:string;
  daemonId:string;
  imageReference:string;
  imageId:string;
  isolation:'process'|'hyperv';
  backendSourceBlobSha:string;
  proofScriptBlobSha:string;
  platformProofRef:string;
}

export interface WindowsContainerBackendOptions{
  backendId:string;
  dockerPath:string;
  dockerHost:string;
  imageReference:string;
  isolation:'process'|'hyperv';
  stagingRoot:string;
  installed:boolean;
  approved:boolean;
  proof:PlatformProof|null;
  approvedConfiguration:WindowsContainerApprovedBackendConfiguration;
  runner?:BackendCommandRunner;
}

function digestBytes(bytes:Buffer):string{return createHash('sha256').update(bytes).digest('hex');}
export function dockerPipeHost(host:string):string{
  if(!host.startsWith('npipe:////./pipe/')||host.length>200||!/^[a-zA-Z0-9_.-]+$/.test(host.slice('npipe:////./pipe/'.length)))
    backendError('INVALID_INPUT','The Windows Docker host must be an explicit bounded named pipe.');
  return host;
}
export function assertImageReference(reference:string):void{
  if(!/^[a-z0-9]+(?:[.-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+@sha256:[a-f0-9]{64}$/i.test(reference))
    backendError('INVALID_INPUT','The Windows container image must be pinned by digest.');
}
const SHA256=/^[a-f0-9]{64}$/i;
export function windowsContainerConfigurationSha256(configuration:WindowsContainerApprovedBackendConfiguration):string{
  return digestBytes(Buffer.from(stableJson(configuration),'utf8'));
}
export function assertApprovedConfiguration(options:WindowsContainerBackendOptions):WindowsContainerApprovedBackendConfiguration{
  const configuration=options.approvedConfiguration;
  if(!configuration)backendError('INVALID_INPUT','Exact operator-approved backend configuration is required.');
  if(typeof configuration.dockerCliSha256!=='string'||!SHA256.test(configuration.dockerCliSha256))backendError('INVALID_INPUT','Approved backend configuration dockerCliSha256 must be a SHA-256 digest.');
  for(const [field,value] of Object.entries({backendSourceBlobSha:configuration.backendSourceBlobSha,proofScriptBlobSha:configuration.proofScriptBlobSha}))
    if(typeof value!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value))backendError('INVALID_INPUT',`Approved backend configuration ${field} must be a Git object hash.`);
  if(typeof configuration.imageId!=='string'||!/^(?:sha256:)?[a-f0-9]{64}$/i.test(configuration.imageId))backendError('INVALID_INPUT','Approved backend configuration imageId must be a Docker image digest identity.');
  const mismatches=[
    ['backendId',configuration.backendId,options.backendId],
    ['dockerPath',configuration.dockerPath,options.dockerPath],
    ['dockerHost',configuration.dockerHost,options.dockerHost],
    ['imageReference',configuration.imageReference,options.imageReference],
    ['isolation',configuration.isolation,options.isolation],
  ].filter(([,approved,actual])=>approved!==actual).map(([field])=>field);
  if(!configuration.serverVersion||!configuration.daemonId||!configuration.platformProofRef)mismatches.push('serverVersion/daemonId/platformProofRef');
  if(mismatches.length)backendError('INVALID_INPUT','Approved backend configuration does not match the selected backend: '+mismatches.join(','));
  return Object.freeze({...configuration});
}
export function assertProofCustody(proof:PlatformProof,configuration:WindowsContainerApprovedBackendConfiguration,configurationSha256:string):void{
  if(proof.backendId!==configuration.backendId||proof.backendConfigurationSha256!==configurationSha256||proof.backendSourceBlobSha!==configuration.backendSourceBlobSha||proof.proofScriptBlobSha!==configuration.proofScriptBlobSha||proof.platformProofRef!==configuration.platformProofRef)
    backendError('PLATFORM_PROOF_REQUIRED','The supplied platform proof is not bound to the exact approved backend configuration, source, and proof script.');
}

const dockerServerEvidenceSchema=z.looseObject({Version:z.string().min(1).max(200).optional(),Os:z.string().min(1).max(64).optional()});
/** Validate the two Docker server evidence fields consumed by backend admission. */
export function parseDockerServerEvidence(value:unknown):{serverVersion:string|null;osType:string|null}{
 const parsed=dockerServerEvidenceSchema.safeParse(value);
 if(!parsed.success)return{serverVersion:null,osType:null};
 return{serverVersion:parsed.data.Version??null,osType:parsed.data.Os??null};
}

export async function probeWindowsDockerBackend(options:Pick<WindowsContainerBackendOptions,'dockerPath'|'dockerHost'|'imageReference'|'runner'>):Promise<{installed:boolean;serverVersion:string|null;osType:string|null;imageId:string|null;daemonId:string|null;dockerCliSha256:string}>{
  const runner=options.runner??runBackendCommand;
  const dockerHost=dockerPipeHost(options.dockerHost);assertImageReference(options.imageReference);
  const dockerCliSha256=await fileSha256(options.dockerPath);
  const version=await runner(options.dockerPath,['-H',dockerHost,'version','--format','{{json .Server}}'],{limitBytes:MAX_COMMAND_BYTES});
  if(version.exitCode!==0||version.truncated||version.terminationConfirmed!==true)return{installed:false,serverVersion:null,osType:null,imageId:null,daemonId:null,dockerCliSha256};
  let serverVersion:string|null=null,osType:string|null=null;
  try{({serverVersion,osType}=parseDockerServerEvidence(JSON.parse(text(version.stdout))));}catch{/* unavailable */}
  const image=await runner(options.dockerPath,['-H',dockerHost,'image','inspect',options.imageReference,'--format','{{.Id}}'],{limitBytes:MAX_COMMAND_BYTES});
  const info=await runner(options.dockerPath,['-H',dockerHost,'info','--format','{{.ID}}'],{limitBytes:MAX_COMMAND_BYTES});
  const complete=!image.truncated&&!info.truncated&&image.terminationConfirmed===true&&info.terminationConfirmed===true;
  return{installed:complete&&image.exitCode===0&&info.exitCode===0&&osType==='windows',serverVersion,osType,imageId:image.exitCode===0?text(image.stdout):null,daemonId:info.exitCode===0?text(info.stdout):null,dockerCliSha256};
}
