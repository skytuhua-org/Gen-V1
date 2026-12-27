import {createHash} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import type {PlatformProof} from '../core/execution-policy.ts';
import {probeWindowsDockerBackend,createWindowsContainerBackend,windowsContainerConfigurationSha256,type WindowsContainerApprovedBackendConfiguration} from '../core/windows-container-backend.ts';
import {readBoundFile} from '../core/file-access.ts';
function gitBlobSha(bytes:Buffer):string{
 return createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`),bytes])).digest('hex');
}
const SHA256=/^[a-f0-9]{64}$/i;
const GIT_OBJECT_SHA=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const asRecord=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
function proofBackendConfiguration(backend:unknown):WindowsContainerApprovedBackendConfiguration|null{
 const value=asRecord(backend);
 if(!value||value.backendId!=='windows-docker-container-v1')return null;
 for(const field of ['dockerPath','dockerHost','serverVersion','daemonId','imageReference','platformProofRef'] as const)if(typeof value[field]!=='string'||value[field]==='')return null;
 if(typeof value.dockerCliSha256!=='string'||!SHA256.test(value.dockerCliSha256))return null;
 if(typeof value.imageId!=='string'||!/^(?:sha256:)?[a-f0-9]{64}$/i.test(value.imageId))return null;
 if(value.isolation!=='process'&&value.isolation!=='hyperv')return null;
 if(typeof value.backendSourceBlobSha!=='string'||!GIT_OBJECT_SHA.test(value.backendSourceBlobSha))return null;
 if(typeof value.proofScriptBlobSha!=='string'||!GIT_OBJECT_SHA.test(value.proofScriptBlobSha))return null;
 return {
  backendId:'windows-docker-container-v1',dockerPath:value.dockerPath as string,dockerHost:value.dockerHost as string,dockerCliSha256:value.dockerCliSha256,serverVersion:value.serverVersion as string,daemonId:value.daemonId as string,imageReference:value.imageReference as string,imageId:value.imageId,isolation:value.isolation,backendSourceBlobSha:value.backendSourceBlobSha,proofScriptBlobSha:value.proofScriptBlobSha,platformProofRef:value.platformProofRef as string,
 };
}
interface ProofArtifact{
 overall:string;proofKind:string;endedAt:string;
 source:{proofScriptBlobSha:string;backendBlobSha:string;worktreeCleanBeforeProof:boolean};
 backend:Record<string,unknown>&{configurationSha256:string;backendId:string;platformProofRef:string;backendSourceBlobSha:string;proofScriptBlobSha:string};
}
function validProofArtifact(value:unknown):value is ProofArtifact{
 const artifact=asRecord(value),source=asRecord(artifact?.source),backend=asRecord(artifact?.backend);
 return Boolean(artifact&&source&&backend&&artifact.overall==='PASS'&&artifact.proofKind==='WINDOWS_CONTAINER_PROCESS_NO_NETWORK'&&typeof artifact.endedAt==='string'&&artifact.endedAt.length>0&&source.worktreeCleanBeforeProof===true&&typeof source.backendBlobSha==='string'&&GIT_OBJECT_SHA.test(source.backendBlobSha)&&typeof source.proofScriptBlobSha==='string'&&GIT_OBJECT_SHA.test(source.proofScriptBlobSha)&&typeof backend.configurationSha256==='string'&&SHA256.test(backend.configurationSha256));
}
const PROOF_ARTIFACT_MAX_BYTES=256*1024;
const PROOF_SOURCE_MAX_BYTES=1024*1024;
async function readBoundedRegularFile(path:string,maxBytes:number):Promise<Buffer|null>{
 try{
  const info=await lstat(path);
  if(info.isSymbolicLink()||!info.isFile()||info.size>maxBytes)return null;
  return await readBoundFile(path,maxBytes);
 }catch{return null;}
}
async function readProofArtifact(path:string):Promise<ProofArtifact|null>{
 const bytes=await readBoundedRegularFile(path,PROOF_ARTIFACT_MAX_BYTES);
 if(!bytes)return null;
 try{
  const value:unknown=JSON.parse(bytes.toString('utf8'));
  return validProofArtifact(value)?value:null;
 }catch{return null;}
}
interface ProofEvidence{artifact:ProofArtifact;configuration:WindowsContainerApprovedBackendConfiguration;configurationSha256:string}
async function loadProofEvidence(proofPath:string,backendSourcePath:string,proofScriptPath:string):Promise<ProofEvidence|null>{
 const artifact=await readProofArtifact(proofPath);
 if(!artifact)return null;
 const [backendSource,proofScript]=await Promise.all([readBoundedRegularFile(backendSourcePath,PROOF_SOURCE_MAX_BYTES),readBoundedRegularFile(proofScriptPath,PROOF_SOURCE_MAX_BYTES)]);
 if(!backendSource||!proofScript||gitBlobSha(backendSource)!==artifact.source.backendBlobSha||gitBlobSha(proofScript)!==artifact.source.proofScriptBlobSha)return null;
 const configuration=proofBackendConfiguration(artifact.backend);
 if(!configuration||configuration.backendSourceBlobSha!==artifact.source.backendBlobSha||configuration.proofScriptBlobSha!==artifact.source.proofScriptBlobSha||windowsContainerConfigurationSha256(configuration)!==artifact.backend.configurationSha256)return null;
 return{artifact,configuration,configurationSha256:artifact.backend.configurationSha256};
}
export interface ProvenWindowsContainerBackendOptions{
 proofPath?:string;
 backendSourcePath?:string;
 proofScriptPath?:string;
 stagingRoot?:string;
}
/** Load the exact source/proof-bound Windows container backend when the
 * committed PASS artifact, current source blobs and live Docker custody all
 * match. Returns null for absent, stale, ambiguous or unproven configuration;
 * callers must fail closed rather than falling back. */
export async function loadProvenWindowsContainerBackend(options:ProvenWindowsContainerBackendOptions){
 if(process.platform!=='win32')return null;
 const proofPath=options.proofPath??fileURLToPath(new URL('../../docs/implementation/v3/m03-windows-container-proof.json',import.meta.url));
 const backendSourcePath=options.backendSourcePath??fileURLToPath(new URL('../core/windows-container-backend.ts',import.meta.url));
 const proofScriptPath=options.proofScriptPath??fileURLToPath(new URL('../../scripts/prove-windows-container-backend.ts',import.meta.url));
 const evidence=await loadProofEvidence(proofPath,backendSourcePath,proofScriptPath);
 if(!evidence)return null;
 const {artifact,configuration}=evidence;
 try{
  const observed=await probeWindowsDockerBackend({dockerPath:configuration.dockerPath,dockerHost:configuration.dockerHost,imageReference:configuration.imageReference});
  if(!observed.installed||observed.dockerCliSha256!==configuration.dockerCliSha256||observed.serverVersion!==configuration.serverVersion||observed.daemonId!==configuration.daemonId||observed.imageId!==configuration.imageId)return null;
  const proof:PlatformProof={platformProofRef:configuration.platformProofRef,platform:'win32',status:'PASS',recordedAt:artifact.endedAt,evidenceRef:proofPath,backendId:configuration.backendId,backendConfigurationSha256:artifact.backend.configurationSha256,backendSourceBlobSha:configuration.backendSourceBlobSha,proofScriptBlobSha:configuration.proofScriptBlobSha};
  const backend=createWindowsContainerBackend({backendId:configuration.backendId,dockerPath:configuration.dockerPath,dockerHost:configuration.dockerHost,imageReference:configuration.imageReference,isolation:configuration.isolation,stagingRoot:options.stagingRoot??join(tmpdir(),'gen-m03-managed-child'),installed:true,approved:true,proof,approvedConfiguration:configuration});
  return{backend,configuration,backendProofRef:configuration.platformProofRef,proofPath,backendConfigurationSha256:artifact.backend.configurationSha256};
 }catch{return null;}
}
