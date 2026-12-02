import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile,realpath,stat} from 'node:fs/promises';
import {isAbsolute,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {m16BuildManifestIdentity,m16BuildReference} from './m16-installed-identity.ts';
import {runInstalledBrowserControlScenario} from './m16-installed-control-scenario.ts';
import {packageContentManifest,verifyInstalledDesktop,type InstalledVerifierBuildBinding} from './verify-installed-desktop.ts';

async function hashFile(path:string){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}
function sha256Text(value:string){return createHash('sha256').update(value).digest('hex');}
function isSourceSha(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{40}$/.test(value);}

export function m16BrowserControlSourceSha(cwd=process.cwd()){
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim();
 if(!isSourceSha(head))throw Error('The checked-out source identity is malformed.');
 const dirty=execFileSync('git',['status','--porcelain'],{cwd,encoding:'utf8'}).trim();
 if(dirty)throw Error('The checked-out source has uncommitted or untracked state; provenance is refused.');
 return head;
}

/** Builds the local verifier-only provenance binding. The reference identifies
 * the owned local build and its checked build manifest; the installed verifier
 * still re-proves installer and payload digests before invoking the scenario. */
export async function localM16BrowserControlBinding(input:{setup:string;unpacked:string;buildManifest:string;reference?:string}):Promise<InstalledVerifierBuildBinding>{
 const [setup,unpacked,manifestPath]=await Promise.all([realpath(input.setup),realpath(input.unpacked),realpath(input.buildManifest)]);
 const [setupSha256,setupStat,manifestBytes,expected]=await Promise.all([hashFile(setup),stat(setup),readFile(manifestPath),packageContentManifest(unpacked)]);
 const manifest=m16BuildManifestIdentity(manifestBytes,{name:setup.split(/[\\/]/).at(-1)!,bytes:setupStat.size,sha256:setupSha256});
 const sourceSha=m16BrowserControlSourceSha();
 const localReference=input.reference??'urn:sha256:'+sha256Text(JSON.stringify({sourceSha,installerSha256:setupSha256,payloadSha256:expected.sha256,buildManifestSha256:manifest.sha256}));
 return {reference:m16BuildReference(localReference,manifest.sha256),sourceSha,installerSha256:setupSha256,payloadSha256:expected.sha256};
}

export async function runM16InstalledBrowserControlVerification(input:{setup:string;unpacked:string;buildManifest:string;reference?:string}){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('M16 installed browser-control verification requires Windows x64.');
 if(!isAbsolute(input.setup)||!isAbsolute(input.unpacked)||!isAbsolute(input.buildManifest))throw Error('Pass absolute installer, unpacked-directory and build-manifest paths.');
 const installedBuildBinding=await localM16BrowserControlBinding(input);
 return verifyInstalledDesktop(input.setup,input.unpacked,{
  controlBrowserEnabled:true,
  installedBuildBinding,
  onVerifiedInstalledPage:async context=>({
   ...(await runInstalledBrowserControlScenario({page:context.page,directory:context.directory,origin:context.origin,provenance:context.provenance})),
   verifier:{iteration:context.iteration,buildReference:context.buildReference,controlAddon:context.controlAddon},
  }),
 });
}

function readArgs(args:string[]){
 const [setup,unpacked,buildManifest,...rest]=args;
 if(!setup||!unpacked||!buildManifest||rest.length)throw Error('Usage: m16-installed-browser-control <absolute Setup.exe> <absolute win-unpacked> <absolute build-manifest.json>');
 return {setup,unpacked,buildManifest};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const result=await runM16InstalledBrowserControlVerification(readArgs(process.argv.slice(2)));
 console.log(JSON.stringify({directory:result.directory,passed:result.receipt.passed,integrations:Array.isArray(result.receipt.integrations)?result.receipt.integrations.length:0}));
}
