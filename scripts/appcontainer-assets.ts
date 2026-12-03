import {createHash} from 'node:crypto';
import {copyFile,lstat,mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {WINDOWS_APPCONTAINER_BACKEND_ID} from '../packages/core/windows-appcontainer-backend.ts';
import {gitBlobSha} from '../packages/core/windows-appcontainer-host-config.ts';
import {APP_CONTAINER_LAUNCHER_NAME,buildWindowsAppContainerLauncher} from './build-windows-appcontainer-launcher.ts';

const sha256=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');

/** Host-relative layout of the packaged windows-appcontainer-v1 inputs. It
 * mirrors the repository, so the host's source-blob check finds the same files. */
export const APPCONTAINER_PACKAGED_FILES={
  launcher:'packages/core/'+APP_CONTAINER_LAUNCHER_NAME,
  launcherSource:'packages/core/windows-appcontainer-launcher.cs',
  backendSource:'packages/core/windows-appcontainer-backend.ts',
  hostConfigSource:'packages/core/windows-appcontainer-host-config.ts',
  proofScript:'scripts/prove-windows-appcontainer-backend.ts',
  workerEntry:'dist/plugin-worker/worker-entry.mjs',
} as const;
export const APPCONTAINER_PACKAGED_MANIFEST='docs/implementation/v3/m03-windows-appcontainer-packaged-inputs.json';

/** What the package contains, for an operator to compare. It authorizes nothing:
 * composition still needs operator config, a native proof and a verified approval record. */
export interface AppContainerPackagedInputs{
  schemaVersion:1;kind:'WINDOWS_APPCONTAINER_PACKAGED_INPUTS';backendId:typeof WINDOWS_APPCONTAINER_BACKEND_ID;
  authorizes:false;candidateOnly:true;reviewerApproval:false;
  launcher:{path:string;sha256:string;compilerSha256:string;sourceSha256:string};
  sourceBlobs:{launcherSourceBlobSha:string;backendSourceBlobSha:string;proofScriptBlobSha:string};
  files:{path:string;sha256:string}[];
}
export type AppContainerLauncherBuild=(output:string)=>Promise<{artifact:string;sha256:string;compilerSha256:string;sourceSha256:string}>;

/** Runs after runtime sources and dist/plugin-worker are staged into host. */
export async function stageWindowsAppContainerPayload(root:string,host:string,build:AppContainerLauncherBuild=buildWindowsAppContainerLauncher):Promise<AppContainerPackagedInputs>{
  const F=APPCONTAINER_PACKAGED_FILES,read=(part:string)=>readFile(join(host,part));
  await mkdir(dirname(join(host,F.proofScript)),{recursive:true});
  await copyFile(join(root,F.proofScript),join(host,F.proofScript));
  for(const part of [F.launcherSource,F.backendSource,F.hostConfigSource,F.proofScript,F.workerEntry]){
    const [source,staged]=await Promise.all([readFile(join(root,part)),read(part)]);
    if(!source.equals(staged))throw Error('Staged AppContainer input differs from its source: '+part);
  }
  const built=await build(join(host,F.launcher)),launcherBytes=await read(F.launcher);
  if(sha256(launcherBytes)!==built.sha256)throw Error('Staged AppContainer launcher does not match its build digest.');
  if(built.sourceSha256!==sha256(await read(F.launcherSource)))throw Error('AppContainer launcher was built from a different source than the staged one.');
  const manifest:AppContainerPackagedInputs={
    schemaVersion:1,kind:'WINDOWS_APPCONTAINER_PACKAGED_INPUTS',backendId:WINDOWS_APPCONTAINER_BACKEND_ID,
    authorizes:false,candidateOnly:true,reviewerApproval:false,
    launcher:{path:F.launcher,sha256:built.sha256,compilerSha256:built.compilerSha256,sourceSha256:built.sourceSha256},
    sourceBlobs:{launcherSourceBlobSha:gitBlobSha(await read(F.launcherSource)),backendSourceBlobSha:gitBlobSha(await read(F.backendSource)),proofScriptBlobSha:gitBlobSha(await read(F.proofScript))},
    files:await Promise.all(Object.values(F).map(async path=>({path,sha256:sha256(await read(path))}))),
  };
  await mkdir(dirname(join(host,APPCONTAINER_PACKAGED_MANIFEST)),{recursive:true});
  await writeFile(join(host,APPCONTAINER_PACKAGED_MANIFEST),JSON.stringify(manifest,null,2)+'\n');
  return manifest;
}

/** Runs on the packaged host after electron-builder copied it. */
export async function verifyWindowsAppContainerPayload(host:string,expected:AppContainerPackagedInputs):Promise<void>{
  const recorded=await readFile(join(host,APPCONTAINER_PACKAGED_MANIFEST),'utf8');
  if(recorded!==JSON.stringify(expected,null,2)+'\n')throw Error('Packaged AppContainer manifest changed.');
  for(const file of expected.files){
    const path=join(host,file.path),info=await lstat(path);
    if(!info.isFile()||sha256(await readFile(path))!==file.sha256)throw Error('Packaged AppContainer input changed: '+file.path);
  }
}
