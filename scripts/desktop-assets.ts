import {publicRuntimeSourceAllowed} from './public-source.ts';
import {sha256Hex} from './hashing.ts';
import {assertPackagedElectronPin} from './electron-release-identity.ts';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,lstat,readFile,writeFile,copyFile,readdir,rename,rm} from 'node:fs/promises';
import {resolve,dirname,join} from 'node:path';
import {hashSupplyChainFile,repositoryRelativePath,validateSupplyChainEvidence,serializeSupplyChainEvidence,type SupplyChainEvidence,type SupplyChainFileDigest} from './supply-chain-assets.ts';

const DESKTOP_PACKAGE_USAGE='Usage: desktop:package [--output-root <directory>] [--keep-stage]';

export interface DesktopPackageOptions {
 outputRoot: string;
 keepStage: boolean;
}

export function parseDesktopPackageOptions(args:string[]):DesktopPackageOptions{
 let outputRoot:string|undefined;
 let keepStage=false;
 for(let index=0;index<args.length;index+=1){
  const arg=args[index];
  if(arg==='--keep-stage'){
   if(keepStage)throw Error(DESKTOP_PACKAGE_USAGE);
   keepStage=true;
   continue;
  }
  if(arg==='--output-root'){
   const value=args[index+1];
   if(outputRoot!==undefined||value===undefined||!value.trim()||value.startsWith('--'))throw Error(DESKTOP_PACKAGE_USAGE);
   outputRoot=resolve(value);
   index+=1;
   continue;
  }
  throw Error(DESKTOP_PACKAGE_USAGE);
 }
 return {outputRoot:outputRoot??resolve('dist'),keepStage};
}

export function readDesktopOutputRoot(args:string[]):string{
 return parseDesktopPackageOptions(args).outputRoot;
}
export async function checkDesktopReleaseAvailable(outputRoot:string,version:string):Promise<string>{
 if(!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version))throw Error('Invalid desktop release version.');
 const release=resolve(outputRoot,'desktop-release-'+version);
 try{await lstat(release);throw Error('The desktop release destination already exists. Choose another --output-root; existing releases are never overwritten.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 return release;
}
export async function reserveDesktopRelease(outputRoot:string,version:string):Promise<string>{
 const release=await checkDesktopReleaseAvailable(outputRoot,version);
 await mkdir(resolve(outputRoot),{recursive:true});
 try{await mkdir(release);}catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')throw Error('The desktop release destination already exists. Choose another --output-root; existing releases are never overwritten.');throw error;}
 return release;
}

export async function reserveDesktopStage(outputRoot:string,timestamp=Date.now()):Promise<string>{
 return mkdtemp(resolve(outputRoot,'desktop-stage-'+timestamp+'-'));
}

export const NODE_ARCHIVE_EXTRACT_COMMAND=[
 "$ErrorActionPreference = 'Stop'",
 'Add-Type -AssemblyName System.IO.Compression.FileSystem',
 '[System.IO.Compression.ZipFile]::ExtractToDirectory($env:HARNESS_NODE_ZIP, $env:HARNESS_NODE_EXTRACT)'
].join('; ');
export const NODE_VERSION='24.22.2';
export const NODE_ARCHIVE_SHA256='ca1bff5d8ead13c9f2ea404a176db46bd430704d5b5113734049fa365e7799e2';
const CONTROL_ADDON_RESOURCE='host/packages/core/windows-control-bridge.node';
const CONTROL_TRUST_RESOURCE='host/control-driver-trust.json';
export const REQUIRED_RUNTIME_FILES=[
 'app.asar',CONTROL_TRUST_RESOURCE,'node/node.exe','host/apps/server/main.ts','host/node_modules/tsx/dist/loader.mjs','host/packages/core/trusted-module-resolution-preload.ts','host/packages/core/trusted-module-resolution.ts',
 'host/packages/plugins/host.ts','host/packages/plugins/installation.ts','host/packages/plugins/contracts.ts',
 'host/packages/core/gen-appcontainer-launcher.exe','host/packages/core/windows-appcontainer-launcher.cs','host/scripts/prove-windows-appcontainer-backend.ts','host/docs/implementation/v3/m03-windows-appcontainer-packaged-inputs.json',
 'host/node_modules/electron-updater/out/main.js','host/node_modules/semver/index.js',
 'host/dist/plugin-runtime/runtime.js','host/dist/plugin-runtime/runtime.css',
 'host/third-party/t3code/LICENSE',
 'host/third-party/hermes-agent/LICENSE',
 'host/LICENSE','host/THIRD_PARTY_NOTICES.md','host/third-party/vespin/LICENSE','host/third-party/vespin/NOTICE','host/.harness-tool-bundles/git/LICENSE.txt','host/.harness-tool-bundles/gh/LICENSE','node/LICENSE',
 'host/packages/runtime-hermes/worker.py','host/packages/runtime-hermes/memory_checkpoint.py','host/packages/runtime-hermes/acp-server.ts',
 'host/packages/runtime-hermes/context_capture.py','host/packages/runtime-hermes/context.ts',
 'host/packages/runtime-hermes/context-budget.ts',
 'host/packages/runtime-hermes/compaction_protection.py',
 'host/hermes-python/python.exe','host/hermes-python/python314.dll','host/hermes-python/python314._pth','host/hermes-python/LICENSE.txt',
 'host/hermes-python/Lib/encodings/__init__.py','host/hermes-python/DLLs/_ssl.pyd',
 'host/.harness-hermes-python-deps/openai/__init__.py','host/.harness-hermes-python-deps/pydantic_core/__init__.py',
 'host/third-party/hermes-agent/upstream/run_agent.py','host/third-party/hermes-agent/UPSTREAM_MANIFEST.json','host/third-party/hermes-agent/RUNTIME_DEPENDENCIES.json',
 'host/node_modules/fastify/package.json','host/node_modules/@earendil-works/pi-coding-agent/package.json',
 'host/packages/runtime/index.ts','host/packages/runtime-login/index.ts','host/packages/runtime-pi/worker.ts',
 'host/packages/runtime-official/index.ts','host/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs',
 'host/node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe',
 'host/packages/runtime-official/cursor.ts','host/packages/runtime-official/cursor-worker.ts',
 'host/packages/runtime-official/cursor-credentials.ts','host/packages/runtime-official/cursor-mcp.ts',
 'host/node_modules/@cursor/sdk/package.json','host/node_modules/@cursor/sdk/LICENSE.md',
 'host/node_modules/@cursor/sdk/dist/cjs/index.js','host/node_modules/@cursor/sdk/dist/esm/index.js','host/node_modules/@cursor/sdk/dist/bundled/index.js',
 'host/node_modules/@cursor/sdk-win32-x64/package.json','host/node_modules/@cursor/sdk-win32-x64/bin/rg.exe','host/node_modules/@cursor/sdk-win32-x64/bin/cursorsandbox.exe',
 ...['tree-sitter/binding.node','tree-sitter/index.js','tree-sitter/package.json','tree-sitter-bash/binding.node','tree-sitter-bash/index.js','tree-sitter-bash/node-types.json','tree-sitter-bash/package.json'].map(path=>'host/node_modules/@cursor/sdk-win32-x64/vendor/'+path),
 'host/node_modules/@google/gemini-cli/bundle/gemini.js','host/node_modules/@modelcontextprotocol/sdk/package.json',
 'host/node_modules/typescript/lib/typescript.js','host/node_modules/typescript/package.json',
 'host/node_modules/typescript/LICENSE.txt','host/node_modules/typescript/ThirdPartyNoticeText.txt',
'host/packages/core/windows-path-guard.ps1','host/packages/core/windows-path-guard.cs','host/packages/core/windows-service-worker.mjs','host/packages/core/windows-credential-lease.node',CONTROL_ADDON_RESOURCE,'host/packages/capabilities/sqlite-worker.mjs','host/dist/web/index.html'
] as const;

export async function assertRequiredRuntimeFiles(resources:string):Promise<void>{
 for(const file of REQUIRED_RUNTIME_FILES){const stat=await lstat(resolve(resources,file)).catch(()=>null);if(!stat?.isFile())throw Error('Packaged runtime is incomplete: '+file);}
}

async function copyLegalTree(source:string,target:string):Promise<void>{
 await mkdir(target,{recursive:true});
 for(const entry of await readdir(source,{withFileTypes:true})){
  if(entry.isSymbolicLink())throw Error('Asset links are unsupported');
  const input=resolve(source,entry.name),output=resolve(target,entry.name);
  if(entry.isDirectory())await copyLegalTree(input,output);else await copyFile(input,output);
 }
}

/** Stages the legal release identity payloads (root license, third-party notices, vendored Vespin license files) into the packaged host. */
export async function stageLegalFiles(root:string,host:string):Promise<void>{
 await copyLegalTree(resolve(root,'third-party/vespin'),resolve(host,'third-party/vespin'));
 await copyFile(resolve(root,'LICENSE'),resolve(host,'LICENSE'));
 await copyFile(resolve(root,'THIRD_PARTY_NOTICES.md'),resolve(host,'THIRD_PARTY_NOTICES.md'));
}

/** Called after Electron Builder has copied the native addon and assembled the app archive. */
export async function writeControlDriverPackageTrust(resources:string,builtArtifactSha256:string){
 const artifact=resolve(resources,CONTROL_ADDON_RESOURCE),adapter=resolve(resources,'app.asar');
 for(const path of [artifact,adapter]){
  if(!(await lstat(path)).isFile())throw Error('Packaged control driver source is not a regular file.');
 }
 const artifactSha256=sha256Hex(await readFile(artifact));
 if(artifactSha256!==builtArtifactSha256)throw Error('Packaged control addon differs from the native build output.');
 const adapterModuleSha256=sha256Hex(await readFile(adapter));
 await writeFile(resolve(resources,CONTROL_TRUST_RESOURCE),JSON.stringify({version:1,artifactSha256,adapterModuleSha256}),{flag:'wx'});
}
export function packageManagerInvocation(manager:string,node:string,args:string[]){return /\.exe$/i.test(manager)?{file:manager,args}:{file:node,args:[manager,...args]};}
export function runtimeInstallArguments(host:string){return ['install','--ignore-workspace','--dir',host,'--lockfile-dir',host,'--prod','--frozen-lockfile','--offline','--ignore-scripts'];}
export async function stageRuntimeInstall(root:string,host:string){
 const pkg=JSON.parse(await readFile(resolve(root,'package.json'),'utf8'));
 const patches={'node-pty@1.1.0':'patches/node-pty-1.1.0.patch'};
 const directory=await lstat(resolve(root,'patches'));
 if(!directory.isDirectory()||directory.isSymbolicLink())throw Error('Dependency patch directory must be an ordinary directory.');
 for(const path of Object.values(patches)){
  const input=resolve(root,path),info=await lstat(input);
  if(!info.isFile()||info.isSymbolicLink()||info.size>2*1024*1024)throw Error('Invalid dependency patch: '+path);
  const output=resolve(host,path);await mkdir(dirname(output),{recursive:true});await copyFile(input,output);
 }
 // --ignore-workspace keeps installation isolated and also ignores workspace patch settings.
 await writeFile(resolve(host,'package.json'),JSON.stringify({...pkg,scripts:{},pnpm:{...pkg.pnpm,patchedDependencies:patches}},null,2));
 await copyFile(resolve(root,'pnpm-lock.yaml'),resolve(host,'pnpm-lock.yaml'));
 await writeFile(resolve(host,'.npmrc'),'node-linker=hoisted\npackage-import-method=copy\n');
}
// Parser-only closure from the existing, unchanged TypeScript 5.9.3 development pin.
// Stage after the frozen production install; do not reclassify dependencies or install more packages.
const REPOSITORY_MAP_PARSER_FILES=[
 {path:'package.json',bytes:3620,sha256:'822ef7ca6452205657b6288b066481ecf508bfbf43455d715cf7d3ec457561e6'},
 {path:'lib/typescript.js',bytes:9112572,sha256:'3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675'},
 {path:'LICENSE.txt',bytes:9197,sha256:'a7d00bfd54525bc694b6e32f64c7ebcf5e6b7ae3657be5cc12767bce74654a47'},
 {path:'ThirdPartyNoticeText.txt',bytes:37824,sha256:'1af3c68039c57e539422da82a4faada506ce6d0ea6f90e0b699d02dbcdb7a90c'},
] as const;
export async function stageRepositoryMapParser(root:string,host:string){
 const pkg=JSON.parse(await readFile(resolve(root,'package.json'),'utf8'));
 if(pkg.devDependencies?.typescript!=='5.9.3'||pkg.dependencies?.typescript!==undefined)throw Error('Repository-map parser requires the unchanged TypeScript 5.9.3 development pin.');
 const source=resolve(root,'node_modules/typescript'),target=resolve(host,'node_modules/typescript');
 const files:{path:string;bytes:Buffer;sha256:string}[]=[];
 for(const expected of REPOSITORY_MAP_PARSER_FILES){
  const input=resolve(source,expected.path),info=await lstat(input);
  if(!info.isFile()||info.isSymbolicLink()||info.size!==expected.bytes)throw Error('Invalid pinned repository-map parser file: '+expected.path);
  const bytes=await readFile(input);
  if(bytes.length!==expected.bytes||sha256Hex(bytes)!==expected.sha256)throw Error('Pinned repository-map parser bytes changed: '+expected.path);
  files.push({path:expected.path,bytes,sha256:expected.sha256});
 }
 // Validate the complete source closure before creating output. A failed stage is never packaged.
 for(const directory of [resolve(host,'node_modules'),target,resolve(target,'lib')]){
  try{const info=await lstat(directory);if(!info.isDirectory()||info.isSymbolicLink())throw Error('Parser output must be an ordinary directory.');}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;await mkdir(directory);}
 }
 for(const file of files){
  const output=resolve(target,file.path);
  try{await writeFile(output,file.bytes,{flag:'wx'});}
  catch(error){
   if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
   const info=await lstat(output);
   if(!info.isFile()||info.isSymbolicLink()||info.size!==file.bytes.length||sha256Hex(await readFile(output))!==file.sha256)throw Error('Existing parser output does not match the pinned file: '+file.path);
  }
 }
}
export function runtimeSourceAllowed(path:string){return publicRuntimeSourceAllowed(path);}
// Build-time NSIS include for the Explorer verbs; staged next to desktop-app by
// package-desktop.ts and referenced as an absolute path so resolution never
// depends on the staged projectDir layout.
export const EXPLORER_INTEGRATION_NSH='explorer-integration.nsh';

export function validateNodeArchive(bytes:Uint8Array,expected=NODE_ARCHIVE_SHA256){if(sha256Hex(bytes)!==expected)throw Error('Bundled Node archive checksum mismatch');}

export const NODE_ARCHIVE_DOWNLOAD_TIMEOUT_MS=120_000;

/** Resolve Windows PowerShell beneath SystemRoot and fail closed if missing. */
export function resolveWindowsPowerShell(
 env:Record<string,string|undefined>=process.env,
 exists:(path:string)=>boolean=existsSync,
):string{
 const systemRoot=(env.SystemRoot??env.SYSTEMROOT)?.trim();
 if(!systemRoot)throw Error('SystemRoot is required to locate Windows PowerShell.');
 const candidate=join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 if(!exists(candidate))throw Error('Windows PowerShell executable not found: '+candidate);
 return candidate;
}

/**
 * Load a verified Node archive from cache, or download it with a bounded
 * timeout to a unique temporary path, validate its SHA-256, and rename it
 * atomically into place.
 */
export async function downloadVerifiedNodeArchive(
 archivePath:string,
 options:{
  fetchImpl?:typeof fetch;
  expectedSha256?:string;
  timeoutMs?:number;
  url?:string;
 }={},
):Promise<Buffer>{
 const expectedSha256=options.expectedSha256??NODE_ARCHIVE_SHA256;
 try{
  const cached=await readFile(archivePath);
  validateNodeArchive(cached,expectedSha256);
  return cached;
 }catch{
  // Cache miss or corrupt cached archive: fetch fresh verified bytes below.
 }
 const fetchImpl=options.fetchImpl??fetch;
 const timeoutMs=options.timeoutMs??NODE_ARCHIVE_DOWNLOAD_TIMEOUT_MS;
 const url=options.url??`https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-win-x64.zip`;
 const response=await fetchImpl(url,{signal:AbortSignal.timeout(timeoutMs)});
 if(!response.ok)throw Error('Node distribution unavailable');
 const bytes=Buffer.from(await response.arrayBuffer());
 validateNodeArchive(bytes,expectedSha256);
 await mkdir(dirname(archivePath),{recursive:true});
 const tempPath=`${archivePath}.${process.pid}.${randomUUID()}.tmp`;
 try{
  await writeFile(tempPath,bytes,{flag:'wx'});
  await rename(tempPath,archivePath);
 }catch(error){
  await rm(tempPath,{force:true}).catch(()=>{});
  throw error;
 }
 return bytes;
}

/** Remove temporary extraction and staging directories unless --keep-stage was requested. */
export async function cleanupDesktopPackagingDirs(
 paths:{stage?:string;extractionRoot?:string},
 options:{keepStage?:boolean}={},
):Promise<void>{
 const targets:string[]=[];
 if(paths.extractionRoot)targets.push(paths.extractionRoot);
 if(paths.stage&&!options.keepStage)targets.push(paths.stage);
 for(const target of targets){
  await rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:100}).catch(()=>{});
 }
}
const DESKTOP_SUPPLY_CHAIN_ARTIFACT_MAX_BYTES=256*1024*1024;
export const REQUIRED_NATIVE_SUPPLY_CHAIN_ARTIFACTS=[
 'host/packages/core/windows-credential-lease.node',
 'host/packages/core/windows-control-bridge.node',
 'host/packages/core/gen-appcontainer-launcher.exe',
] as const;

/** Hash one staged input while recording the logical packaged resource path in evidence. */
export async function hashDesktopSupplyChainArtifact(root:string,relativePath:string,logicalPath=relativePath,maxBytes=DESKTOP_SUPPLY_CHAIN_ARTIFACT_MAX_BYTES):Promise<SupplyChainFileDigest>{
 if(!repositoryRelativePath(logicalPath))throw Error('Supply-chain artifact logical path is invalid: '+logicalPath);
 const digest=await hashSupplyChainFile(root,relativePath,maxBytes);
 return {...digest,path:logicalPath};
}

/** Rehash every required native artifact after electron-builder copying, before a manifest can be completed. */
export async function assertPackagedNativeArtifacts(resources:string,evidence:SupplyChainEvidence):Promise<void>{
 const checked=validateSupplyChainEvidence(evidence),native=checked.components.find(component=>component.id==='native');
 if(!native)throw Error('Supply-chain evidence is missing the native component.');
 for(const required of REQUIRED_NATIVE_SUPPLY_CHAIN_ARTIFACTS)if(!native.artifacts.some(file=>file.path===required))throw Error('Supply-chain evidence is missing native artifact '+required+'.');
 for(const artifact of native.artifacts){
  const actual=await hashSupplyChainFile(resources,artifact.path,DESKTOP_SUPPLY_CHAIN_ARTIFACT_MAX_BYTES);
  if(actual.bytes!==artifact.bytes||actual.sha256!==artifact.sha256)throw Error('Packaged native artifact differs from supply-chain evidence: '+artifact.path);
 }
}

export function desktopBuildManifest<IntegrationPython,Hermes,FileEntry>(input:{nodeVersion:string;nodeArchiveSha256:string;electronVersion:string;integrationPython:IntegrationPython;hermes:Hermes;files:FileEntry[];supplyChain?:SupplyChainEvidence}){
 const supplyChain=input.supplyChain===undefined?undefined:JSON.parse(serializeSupplyChainEvidence(input.supplyChain)) as SupplyChainEvidence;
 return {createdAt:new Date().toISOString(),nodeVersion:input.nodeVersion,nodeArchiveSha256:input.nodeArchiveSha256,electronVersion:input.electronVersion,integrationPython:input.integrationPython,hermes:input.hermes,files:input.files,...(supplyChain===undefined?{}:{supplyChain})};
}

export function desktopBuilderConfig(dist:string,channel=process.env.HARNESS_RELEASE_CHANNEL,signing=process.env.HARNESS_WINDOWS_SIGNING,prevalidatedElectronVersion=assertPackagedElectronPin().version){
 if(channel!==undefined&&channel!=='stable'&&channel!=='prerelease')throw Error('HARNESS_RELEASE_CHANNEL must be stable or prerelease.');
 if(signing!==undefined&&signing!=='azure')throw Error('HARNESS_WINDOWS_SIGNING must be azure or unset.');
 const root=dist.replaceAll('\\','/').replace(/\/$/,'');
 const icon=root+'/desktop-app/icon.ico';
 const win:{target:{target:string;arch:string[]}[];icon:string;signAndEditExecutable:boolean;azureSignOptions?:{publisherName:string;endpoint:string;codeSigningAccountName:string;certificateProfileName:string}}={target:[{target:'nsis',arch:['x64']}],icon,signAndEditExecutable:true};
 if(signing==='azure'){
  const azure={publisherName:['HARNESS_WINDOWS_PUBLISHER_NAME',process.env.HARNESS_WINDOWS_PUBLISHER_NAME],endpoint:['HARNESS_AZURE_SIGNING_ENDPOINT',process.env.HARNESS_AZURE_SIGNING_ENDPOINT],codeSigningAccountName:['HARNESS_AZURE_SIGNING_ACCOUNT',process.env.HARNESS_AZURE_SIGNING_ACCOUNT],certificateProfileName:['HARNESS_AZURE_SIGNING_PROFILE',process.env.HARNESS_AZURE_SIGNING_PROFILE]} as const;
  const missing=Object.values(azure).filter(([,value])=>!value).map(([name])=>name);
  if(missing.length)throw Error('Azure Artifact Signing requires '+missing.join(', ')+' to be set.');
  // The TrustedSigning PowerShell module reads the AZURE_* credentials from the environment; repository code never sees them.
  win.azureSignOptions={publisherName:azure.publisherName[1]!,endpoint:azure.endpoint[1]!,codeSigningAccountName:azure.codeSigningAccountName[1]!,certificateProfileName:azure.certificateProfileName[1]!};
 }
 return {appId:'local.generativeharness.desktop',productName:'Gen V1',electronVersion:prevalidatedElectronVersion,asar:true,npmRebuild:false,forceCodeSigning:signing==='azure',
  publish:[{provider:'github' as const,owner:'skytuhua-org',repo:'Gen-V1',releaseType:'release' as const,channel:channel==='prerelease'?'beta':'latest'}],
  directories:{app:root+'/desktop-app',output:root+'/desktop-release'},files:['main.mjs','preload.cjs','startup.html','icon.ico','icon.png','package.json','!node_modules/**/*'],
  extraResources:[{from:root+'/desktop-host',to:'host'},{from:root+'/desktop-host/node_modules',to:'host/node_modules',filter:['**/*']},{from:root+'/desktop-host/.harness-hermes-python-deps',to:'host/.harness-hermes-python-deps',filter:['**/*']},{from:root+'/desktop-host/.harness-integrations-python-deps',to:'host/.harness-integrations-python-deps',filter:['**/*']},{from:root+'/desktop-host/.harness-tool-bundles',to:'host/.harness-tool-bundles',filter:['**/*']},{from:root+'/desktop-node',to:'node'}],
  // Use the supported 7z payload for large file counts. Its temporary-tree copy
  // occurs during installation; the installed application launches directly.
  win,
  nsis:{artifactName:'Gen-V1-Setup-${version}-win-x64.exe',installerIcon:icon,uninstallerIcon:icon,installerHeaderIcon:icon,oneClick:true,perMachine:false,allowElevation:false,packElevateHelper:false,useZip:false,differentialPackage:channel!==undefined,runAfterFinish:false,deleteAppDataOnUninstall:false,createDesktopShortcut:false,createStartMenuShortcut:true,include:root+'/desktop-installer/'+EXPLORER_INTEGRATION_NSH},compression:'normal' as const};
}
