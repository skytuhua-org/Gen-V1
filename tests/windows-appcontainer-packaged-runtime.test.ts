import {afterEach,describe,expect,it} from 'vitest';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,relative,resolve} from 'node:path';
import {APPCONTAINER_PACKAGED_FILES as F,APPCONTAINER_PACKAGED_MANIFEST,stageWindowsAppContainerPayload,verifyWindowsAppContainerPayload,type AppContainerLauncherBuild} from '../scripts/appcontainer-assets.ts';
import {REQUIRED_RUNTIME_FILES,runtimeSourceAllowed} from '../scripts/desktop-assets.ts';
import {gitBlobSha,WINDOWS_APPCONTAINER_SOURCE_FILES} from '../packages/core/windows-appcontainer-host-config.ts';

const repo=resolve(import.meta.dirname,'..'),sha256=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const temps:string[]=[];
afterEach(async()=>{for(const path of temps.splice(0))await rm(path,{recursive:true,force:true,maxRetries:5});});
async function fixture(){
  const base=await mkdtemp(join(tmpdir(),'appc-package-'));temps.push(base);
  const root=join(base,'root'),host=join(base,'host');
  for(const part of [F.launcherSource,F.backendSource,F.hostConfigSource,F.proofScript]){await mkdir(dirname(join(root,part)),{recursive:true});await copyFile(join(repo,part),join(root,part));}
  await mkdir(dirname(join(root,F.workerEntry)),{recursive:true});await writeFile(join(root,F.workerEntry),'export {};\n');
  for(const part of [F.launcherSource,F.backendSource,F.hostConfigSource,F.workerEntry]){await mkdir(dirname(join(host,part)),{recursive:true});await copyFile(join(root,part),join(host,part));}
  const exe=Buffer.from('MZ synthetic launcher');
  const build:AppContainerLauncherBuild=async output=>{await mkdir(dirname(output),{recursive:true});await writeFile(output,exe);return{artifact:output,sha256:sha256(exe),compilerSha256:'c'.repeat(64),sourceSha256:sha256(await readFile(join(host,F.launcherSource)))};};
  return{root,host,build};
}

describe('packaged windows-appcontainer-v1 inputs',()=>{
  it('stages the launcher binary, its source, the backend, host config and proof script where the host blob check looks',()=>{
    for(const [field,path] of Object.entries(WINDOWS_APPCONTAINER_SOURCE_FILES))
      expect(relative(repo,path).replaceAll('\\','/'),field).toBe({launcherSourceBlobSha:F.launcherSource,backendSourceBlobSha:F.backendSource,proofScriptBlobSha:F.proofScript}[field]);
    for(const part of [F.launcherSource,F.backendSource,F.hostConfigSource])expect(runtimeSourceAllowed(part),part).toBe(true);
    for(const part of [F.launcher,F.launcherSource,F.proofScript,APPCONTAINER_PACKAGED_MANIFEST])expect(REQUIRED_RUNTIME_FILES).toContain('host/'+part);
  });
  it('records a non-authorizing manifest bound to the staged bytes',async()=>{
    const {root,host,build}=await fixture();
    const manifest=await stageWindowsAppContainerPayload(root,host,build);
    expect(manifest).toMatchObject({backendId:'windows-appcontainer-v1',authorizes:false,candidateOnly:true,reviewerApproval:false});
    expect(manifest.sourceBlobs).toEqual({launcherSourceBlobSha:gitBlobSha(await readFile(join(repo,F.launcherSource))),backendSourceBlobSha:gitBlobSha(await readFile(join(repo,F.backendSource))),proofScriptBlobSha:gitBlobSha(await readFile(join(repo,F.proofScript)))});
    expect(manifest.files.map(file=>file.path).sort()).toEqual(Object.values(F).sort());
    expect(await readFile(join(host,F.proofScript))).toEqual(await readFile(join(repo,F.proofScript)));
    expect(JSON.parse(await readFile(join(host,APPCONTAINER_PACKAGED_MANIFEST),'utf8'))).toEqual(manifest);
    await expect(verifyWindowsAppContainerPayload(host,manifest)).resolves.toBeUndefined();
    await writeFile(join(host,F.launcher),'MZ swapped');
    await expect(verifyWindowsAppContainerPayload(host,manifest)).rejects.toThrow(/input changed: packages\/core\/gen-appcontainer-launcher\.exe/);
    await expect(verifyWindowsAppContainerPayload(host,{...manifest,authorizes:true as false})).rejects.toThrow(/manifest changed/);
  });
  it('refuses staged sources that differ from the repository and a launcher built from other source',async()=>{
    const first=await fixture();
    await writeFile(join(first.host,F.backendSource),'// edited after staging\n');
    await expect(stageWindowsAppContainerPayload(first.root,first.host,first.build)).rejects.toThrow(/differs from its source: packages\/core\/windows-appcontainer-backend\.ts/);
    const second=await fixture();
    await expect(stageWindowsAppContainerPayload(second.root,second.host,async output=>({...await second.build(output),sourceSha256:'0'.repeat(64)}))).rejects.toThrow(/different source/);
    const third=await fixture();
    await expect(stageWindowsAppContainerPayload(third.root,third.host,async output=>({...await third.build(output),sha256:'0'.repeat(64)}))).rejects.toThrow(/build digest/);
    await expect(readFile(join(third.host,APPCONTAINER_PACKAGED_MANIFEST))).rejects.toThrow();
  });
});

const csc=process.env.SystemRoot?join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'):'';
describe.skipIf(!(process.platform==='win32'&&process.arch==='x64'&&existsSync(csc)))('packaged launcher build',()=>{
  it('builds the same launcher digest into the packaged host as a separate reproducible build',async()=>{
    const {root,host}=await fixture();
    const {buildWindowsAppContainerLauncher}=await import('../scripts/build-windows-appcontainer-launcher.ts');
    const manifest=await stageWindowsAppContainerPayload(root,host);
    const again=await buildWindowsAppContainerLauncher(join(dirname(host),'again',F.launcher));
    expect(manifest.launcher.sha256).toBe(again.sha256);
    expect(sha256(await readFile(join(host,F.launcher)))).toBe(again.sha256);
  },180_000);
});
