import {describe,it,expect,vi} from 'vitest';
import {NODE_ARCHIVE_EXTRACT_COMMAND,reserveDesktopStage,runtimeSourceAllowed,validateNodeArchive,desktopBuilderConfig,desktopBuildManifest,packageManagerInvocation,runtimeInstallArguments,stageRuntimeInstall,REQUIRED_RUNTIME_FILES,hashDesktopSupplyChainArtifact,assertPackagedNativeArtifacts,REQUIRED_NATIVE_SUPPLY_CHAIN_ARTIFACTS} from '../scripts/desktop-assets.ts';
import {spawnSync} from 'node:child_process';
import {execFileSync} from 'node:child_process';
import {chmodSync,copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
import {collectSupplyChainEvidence,serializeSupplyChainEvidence,type SupplyChainComponent,type SupplyChainFileDigest} from '../scripts/supply-chain-assets.ts';
import { sha256Hex } from '../packages/core/hash.ts';

describe('desktop distribution custody',()=>{
 it.each([false,true])('preflights invalid wheel input without changing the output root (occupied=%s)',async occupied=>{
  const root=await mkdtemp(join(tmpdir(),'gen-package-preflight-')),argv=process.argv;
  const platform=Object.getOwnPropertyDescriptor(process,'platform')!,arch=Object.getOwnPropertyDescriptor(process,'arch')!;
  vi.resetModules();
  vi.doMock('electron-builder',()=>({build:vi.fn()}));
  vi.doMock('../scripts/hermes-assets.ts',()=>({discoverHermesPython:async()=>({}),collectHermesPayload:async()=>({})}));
  try{
   Object.defineProperty(process,'platform',{...platform,value:'win32'});
   Object.defineProperty(process,'arch',{...arch,value:'x64'});
   process.argv=['node','package-desktop.ts','--output-root',root];
   vi.stubEnv('HARNESS_INTEGRATION_WHEELS','relative-input');
   const {version}=JSON.parse(await readFile('package.json','utf8'));
   const release='desktop-release-'+version,receipt=join(root,release,'receipt.txt');
   if(occupied){await mkdir(join(root,release));await writeFile(receipt,'preserve this release');}
   await expect(import('../scripts/package-desktop.ts')).rejects.toThrow(occupied
    ?'The desktop release destination already exists'
    :'HARNESS_INTEGRATION_WHEELS must name an explicit absolute archive directory');
   expect(await readdir(root)).toEqual(occupied?[release]:[]);
   if(occupied)expect(await readFile(receipt,'utf8')).toBe('preserve this release');
  }finally{
   process.argv=argv;Object.defineProperty(process,'platform',platform);Object.defineProperty(process,'arch',arch);
   vi.unstubAllEnvs();vi.doUnmock('electron-builder');vi.doUnmock('../scripts/hermes-assets.ts');
   await rm(root,{recursive:true,force:true,maxRetries:5});
  }
 });
 it('never adopts an earlier stage with the same timestamp',async()=>{
  const root=await mkdtemp(join(tmpdir(),'gen-stage-'));
  try{
   const timestamp=1700000000000,old=join(root,'desktop-stage-'+timestamp);
   await mkdir(old);await writeFile(join(old,'old-payload'),'stale');
   const [first,second]=await Promise.all([reserveDesktopStage(root,timestamp),reserveDesktopStage(root,timestamp)]);
   expect(new Set([old,first,second]).size).toBe(3);
   expect(await readdir(first)).toEqual([]);expect(await readdir(second)).toEqual([]);
   expect(await readFile(join(old,'old-payload'),'utf8')).toBe('stale');
  }finally{await rm(root,{recursive:true,force:true,maxRetries:5});}
 });
 it('requires every fixed provider entry and published distribution before accepting a package',()=>{
  expect(REQUIRED_RUNTIME_FILES).toEqual(expect.arrayContaining([
   'host/packages/runtime-login/index.ts','host/packages/runtime/index.ts','host/apps/server/main.ts',
   'host/third-party/t3code/LICENSE',
   'host/packages/runtime-official/index.ts','host/packages/runtime-pi/worker.ts',
   'host/packages/core/windows-credential-lease.node',
   'host/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs',
   'host/node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe',
   'host/node_modules/@google/gemini-cli/bundle/gemini.js',
   'host/packages/runtime-official/cursor.ts','host/packages/runtime-official/cursor-worker.ts',
   'host/packages/runtime-official/cursor-credentials.ts','host/packages/runtime-official/cursor-mcp.ts',
   'host/node_modules/@cursor/sdk/dist/cjs/index.js','host/node_modules/@cursor/sdk/dist/esm/index.js',
   'host/node_modules/@cursor/sdk/LICENSE.md','host/node_modules/@cursor/sdk-win32-x64/bin/rg.exe',
   'host/node_modules/@cursor/sdk-win32-x64/bin/cursorsandbox.exe',
   'host/node_modules/@cursor/sdk-win32-x64/vendor/tree-sitter/binding.node',
   'host/node_modules/@cursor/sdk-win32-x64/vendor/tree-sitter-bash/node-types.json',
   'host/node_modules/@modelcontextprotocol/sdk/package.json'
  ]));
 });
 it('isolates production installation from the parent development workspace',()=>{const args=runtimeInstallArguments('C:/build/host');expect(args).toContain('--ignore-workspace');expect(args.slice(args.indexOf('--dir'),args.indexOf('--dir')+2)).toEqual(['--dir','C:/build/host']);expect(args.slice(args.indexOf('--lockfile-dir'),args.indexOf('--lockfile-dir')+2)).toEqual(['--lockfile-dir','C:/build/host']);});
 it('stages the exact dependency patch and standalone configuration without project scripts',async()=>{
  const root=await mkdtemp(join(tmpdir(),'gen-runtime-install-')),host=join(root,'host'),patch='reviewed patch\n',lock='lockfileVersion: 9\n';
  try{
   await mkdir(join(root,'patches'));await writeFile(join(root,'patches/node-pty-1.1.0.patch'),patch);await writeFile(join(root,'patches/unreviewed.patch'),'private');
   await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',scripts:{install:'must not run'},dependencies:{'node-pty':'1.1.0'},pnpm:{overrides:{example:'1.0.0'}}}));await writeFile(join(root,'pnpm-lock.yaml'),lock);
   await stageRuntimeInstall(root,host);
   expect(JSON.parse(await readFile(join(host,'package.json'),'utf8'))).toEqual({name:'fixture',scripts:{},dependencies:{'node-pty':'1.1.0'},pnpm:{overrides:{example:'1.0.0'},patchedDependencies:{'node-pty@1.1.0':'patches/node-pty-1.1.0.patch'}}});
   expect(await readdir(join(host,'patches'))).toEqual(['node-pty-1.1.0.patch']);expect(await readFile(join(host,'patches/node-pty-1.1.0.patch'),'utf8')).toBe(patch);
   expect(await readFile(join(host,'pnpm-lock.yaml'),'utf8')).toBe(lock);expect(await readFile(join(host,'.npmrc'),'utf8')).toBe('node-linker=hoisted\npackage-import-method=copy\n');
  }finally{await rm(root,{recursive:true,force:true,maxRetries:5});}
 });
 it('rejects a dependency patch directory linked outside the source root',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'gen-runtime-patch-link-')),root=join(directory,'source'),outside=join(directory,'outside');
  try{
   await mkdir(root);await mkdir(outside);await writeFile(join(root,'package.json'),'{}');await symlink(outside,join(root,'patches'),'junction');
   await expect(stageRuntimeInstall(root,join(directory,'host'))).rejects.toThrow(/ordinary directory/);
  }finally{await rm(directory,{recursive:true,force:true,maxRetries:5});}
 });
 it('requires the generic plugin runtime and updater while excluding private implementation',()=>{
  expect(REQUIRED_RUNTIME_FILES).toEqual(expect.arrayContaining(['host/packages/plugins/host.ts','host/node_modules/electron-updater/out/main.js','host/dist/plugin-runtime/runtime.js']));
  expect(REQUIRED_RUNTIME_FILES.some(path=>path.includes('company'))).toBe(false);
 });
 it('executes a native Windows pnpm binary directly and JavaScript launchers through Node',()=>{expect(packageManagerInvocation('C:/tools/pnpm.exe','C:/node.exe',['install'])).toEqual({file:'C:/tools/pnpm.exe',args:['install']});expect(packageManagerInvocation('C:/tools/pnpm.cjs','C:/node.exe',['install'])).toEqual({file:'C:/node.exe',args:['C:/tools/pnpm.cjs','install']});});
 it('admits runtime source/helpers but excludes user data, tests and executable application content',()=>{
  for(const path of ['apps/server/main.ts','packages/core/windows-path-guard.ps1','packages/core/windows-path-guard.cs','packages/capabilities/sqlite-worker.mjs','packages/runtime-pi/worker.ts'])expect(runtimeSourceAllowed(path)).toBe(true);
  for(const path of ['.env','pi/auth.json','.t3/userdata/session.json','tests/fixture.ts','packages/runtime-pi/auth.json','packages/../pi/auth.ts','packages/core/source.exe','apps/web/src/App.tsx'])expect(runtimeSourceAllowed(path)).toBe(false);
 });
 it('excludes every private plugin contract and host entry from public runtime inputs',()=>{
  for(const path of ['apps/server/company-main.ts','packages/company-client/index.ts','packages/company-contracts/generated/work-plan.ts','packages/company-contracts/company-manager.v1.json'])expect(runtimeSourceAllowed(path)).toBe(false);
 });
 it('pins the updater and stable GitHub release feed without changing builder family',()=>{
  const pkg=JSON.parse(readFileSync('package.json','utf8'));expect(pkg.dependencies['electron-updater']).toBe('6.8.11');expect(pkg.devDependencies['electron-builder']).toBe('26.18.0');
  expect(desktopBuilderConfig('C:/build').publish).toEqual([{provider:'github',owner:'skytuhua-org',repo:'Gen-V1',releaseType:'release',channel:'latest'}]);
 });
 it.each([['stable','latest'],['prerelease','beta']])('selects the %s release feed and emits differential artifacts', (channel,feed)=>{
  const config=desktopBuilderConfig('C:/build',channel);
  expect(config.publish[0].channel).toBe(feed);
  expect(config.nsis.differentialPackage).toBe(true);
 });
 it.each(['','beta','latest','Stable'])('rejects invalid release channel %j',channel=>{
  expect(()=>desktopBuilderConfig('C:/build',channel)).toThrow('HARNESS_RELEASE_CHANNEL must be stable or prerelease.');
 });
 it('reads the release channel from the packaging environment',()=>{
  try{
   vi.stubEnv('HARNESS_RELEASE_CHANNEL','prerelease');
   expect(desktopBuilderConfig('C:/build').publish[0].channel).toBe('beta');
   vi.stubEnv('HARNESS_RELEASE_CHANNEL',undefined);
   expect(desktopBuilderConfig('C:/build').publish[0].channel).toBe('latest');
   expect(desktopBuilderConfig('C:/build').nsis.differentialPackage).toBe(false);
  }finally{vi.unstubAllEnvs();}
 });
 it('requires the pinned official Node archive hash before extraction',()=>{
  const bytes=Buffer.from('fixture archive'),hash=sha256Hex(bytes);
  expect(()=>validateNodeArchive(bytes,hash)).not.toThrow();
  expect(()=>validateNodeArchive(bytes,'0'.repeat(64))).toThrow(/checksum/i);
 });
 it('uses fail-fast framework ZIP extraction without resolving the ambient Archive module',()=>{
  expect(NODE_ARCHIVE_EXTRACT_COMMAND).toContain("$ErrorActionPreference = 'Stop'");
  expect(NODE_ARCHIVE_EXTRACT_COMMAND).not.toContain('Expand-Archive');
 });
 it.skipIf(process.platform!=='win32')('extracts a ZIP with literal paths and fails nonzero for an invalid archive',async()=>{
  const root=await mkdtemp(join(tmpdir(),'gen zip [literal]-'));
  try{
   const zip=join(root,'archive [test].zip'),out=join(root,'out [test]');
   const extract=()=>spawnSync('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
    ['-NoLogo','-NoProfile','-NonInteractive','-Command',NODE_ARCHIVE_EXTRACT_COMMAND],
    {encoding:'utf8',windowsHide:true,timeout:15000,env:{...process.env,HARNESS_NODE_ZIP:zip,HARNESS_NODE_EXTRACT:out}});
   await writeFile(zip,Buffer.from('UEsDBBQAAAAAAIxCcl2sLGB1CAAAAAgAAAAZAAAAbm9kZS10ZXN0LXdpbi14NjQvTElDRU5TRWZpeHR1cmUKUEsBAhQDFAAAAAAAjEJyXawsYHUIAAAACAAAABkAAAAAAAAAAAAAAIABAAAAAG5vZGUtdGVzdC13aW4teDY0L0xJQ0VOU0VQSwUGAAAAAAEAAQBHAAAAPwAAAAAA','base64'));
   const success=extract();
   expect(success.error).toBeUndefined();
   expect(success.status,success.stderr).toBe(0);
   expect(await readFile(join(out,'node-test-win-x64','LICENSE'),'utf8')).toBe('fixture\n');
   await writeFile(zip,'not a zip');
   const failure=extract();
   expect(failure.error).toBeUndefined();
   expect(failure.status).toBe(1);
   expect(failure.stderr).not.toBe('');
  }finally{await rm(root,{recursive:true,force:true,maxRetries:5});}
 },35000);
 it('packages runtime resources outside ASAR and does not include workspace or credentials',()=>{
  const config=desktopBuilderConfig('C:/build');
  expect(config.appId).toBe('local.generativeharness.desktop');expect(config.productName).toBe('Gen V1');expect(config.nsis.artifactName).toBe('Gen-V1-Setup-${version}-win-x64.exe');
  expect(config.asar).toBe(true);
  expect(config.compression).toBe('normal');
  expect(config.win.target).toEqual([{target:'nsis',arch:['x64']}]);
  expect(config.win.icon).toBe('C:/build/desktop-app/icon.ico');
  expect(config.files).toEqual(expect.arrayContaining(['icon.ico','icon.png']));
  expect(config.nsis).toMatchObject({perMachine:false,oneClick:true,allowElevation:false,useZip:false,differentialPackage:false,runAfterFinish:false,deleteAppDataOnUninstall:false,include:'C:/build/desktop-installer/explorer-integration.nsh'});
  expect(config.npmRebuild).toBe(false);expect(config.files).toContain('!node_modules/**/*');
  expect(config.extraResources.map(row=>row.to)).toEqual(['host','host/node_modules','host/.harness-hermes-python-deps','host/.harness-integrations-python-deps','host/.harness-tool-bundles','node']);
  expect(config.directories.app).toBe('C:/build/desktop-app');
  expect(JSON.stringify(config)).not.toMatch(/userdata|auth\.json|\.codex/);
 });
 it('stays unsigned unless Azure signing is selected while still embedding the Gen V1 Windows icon',()=>{
  const config=desktopBuilderConfig('C:/build');
  expect(config.forceCodeSigning).toBe(false);
  expect(config.win).toEqual({target:[{target:'nsis',arch:['x64']}],icon:'C:/build/desktop-app/icon.ico',signAndEditExecutable:true});
  expect(config.nsis).toMatchObject({installerIcon:'C:/build/desktop-app/icon.ico',uninstallerIcon:'C:/build/desktop-app/icon.ico',installerHeaderIcon:'C:/build/desktop-app/icon.ico'});
 });
 it.each(['signtool','','Azure'])('rejects signing mode %j',signing=>{
  expect(()=>desktopBuilderConfig('C:/build',undefined,signing)).toThrow('HARNESS_WINDOWS_SIGNING must be azure or unset.');
 });
 it('maps the Azure Artifact Signing environment into the builder config',()=>{
  try{
   vi.stubEnv('HARNESS_WINDOWS_SIGNING','azure');
   vi.stubEnv('HARNESS_WINDOWS_PUBLISHER_NAME','Example Org');
   vi.stubEnv('HARNESS_AZURE_SIGNING_ENDPOINT','https://eus.codesigning.azure.net/');
   vi.stubEnv('HARNESS_AZURE_SIGNING_ACCOUNT','gen-signing');
   vi.stubEnv('HARNESS_AZURE_SIGNING_PROFILE','gen-public-trust');
   const config=desktopBuilderConfig('C:/build');
   expect(config.forceCodeSigning).toBe(true);
   expect(config.win.signAndEditExecutable).toBe(true);
   expect(config.win.azureSignOptions).toEqual({publisherName:'Example Org',endpoint:'https://eus.codesigning.azure.net/',codeSigningAccountName:'gen-signing',certificateProfileName:'gen-public-trust'});
   expect(config.win).not.toHaveProperty('signtoolOptions');
   expect(config.win.target).toEqual([{target:'nsis',arch:['x64']}]);
  }finally{vi.unstubAllEnvs();}
 });
 it.each(['HARNESS_WINDOWS_PUBLISHER_NAME','HARNESS_AZURE_SIGNING_ENDPOINT','HARNESS_AZURE_SIGNING_ACCOUNT','HARNESS_AZURE_SIGNING_PROFILE'])('names missing Azure variable %s and never the other values',missing=>{
  const values={HARNESS_WINDOWS_PUBLISHER_NAME:'publisher-secret-value',HARNESS_AZURE_SIGNING_ENDPOINT:'https://eus.codesigning.azure.net/',HARNESS_AZURE_SIGNING_ACCOUNT:'account-secret-value',HARNESS_AZURE_SIGNING_PROFILE:'profile-secret-value'};
  try{
   vi.stubEnv('HARNESS_WINDOWS_SIGNING','azure');
   for(const [name,value] of Object.entries(values))vi.stubEnv(name,name===missing?undefined:value);
   let message='';
   try{desktopBuilderConfig('C:/build');}catch(error){message=(error as Error).message;}
   expect(message).toContain(missing);
   for(const [name,value] of Object.entries(values))if(name!==missing)expect(message).not.toContain(value);
  }finally{vi.unstubAllEnvs();}
 });
 it('wires the NSIS uninstall include that deletes the sign-in Run entry only outside updates',()=>{
  expect(desktopBuilderConfig('C:/build').nsis.include).toBe('C:/build/desktop-installer/explorer-integration.nsh');
  const source=readFileSync('scripts/installer/explorer-integration.nsh','utf8');
  expect(source).toContain('customUnInstall');
  expect(source).toContain('HKCU');
  expect(source).toContain('Software\\Microsoft\\Windows\\CurrentVersion\\Run');
  expect(source).toContain('Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run');
  const updateGuard=source.indexOf('${ifNot} ${isUpdated}');
  expect(updateGuard).toBeGreaterThan(-1);
  expect(source.indexOf('Software\\Microsoft\\Windows\\CurrentVersion\\Run')).toBeGreaterThan(updateGuard);
  expect(source.indexOf('Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run')).toBeGreaterThan(updateGuard);
 });
});

it.skipIf(process.platform==='win32')('runs JavaScript build tasks with the same Node executable as the parent',()=>{
 const root=mkdtempSync(join(tmpdir(),'gen-build-node-'));
 try{
  mkdirSync(join(root,'scripts'));
  mkdirSync(join(root,'bin'));
  copyFileSync(new URL('../scripts/build.mjs',import.meta.url),join(root,'scripts','build.mjs'));
  for(const name of ['build-widgets','build-plugin-runtime','build-plugin-worker']){
   writeFileSync(join(root,'scripts',name+'.mjs'),`import {writeFileSync} from 'node:fs';writeFileSync('${name}.node-path',process.execPath);`);
  }
  mkdirSync(join(root,'node_modules/vite/bin'),{recursive:true});
  writeFileSync(join(root,'node_modules/vite/bin/vite.js'),`import {writeFileSync} from 'node:fs';writeFileSync('vite.node-path',process.execPath);`);
  for(const name of ['node','pnpm']){
   const file=join(root,'bin',name);
   writeFileSync(file,'#!/bin/sh\nexit 23\n');
   chmodSync(file,0o755);
  }
  expect(()=>execFileSync(process.execPath,['scripts/build.mjs'],{cwd:root,env:{...process.env,PATH:join(root,'bin')},stdio:'pipe'})).not.toThrow();
  for(const name of ['build-widgets','build-plugin-runtime','build-plugin-worker','vite']){
   expect(readFileSync(join(root,name+'.node-path'),'utf8')).toBe(process.execPath);
  }
 }finally{
  rmSync(root,{recursive:true,force:true});
 }
});

describe('packaged legal files and electron identity (issue #3787 T04/T06)',()=>{
 it('stages and verifies required legal entries fail-closed (T04 negative custody)',async()=>{
  const {assertRequiredRuntimeFiles}=await import('../scripts/desktop-assets.ts');
  const dir=mkdtempSync(join(tmpdir(),'legal-stage-'));
  try{
   for(const file of REQUIRED_RUNTIME_FILES){
    const target=join(dir,file);
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,'staged');
   }
   await expect(assertRequiredRuntimeFiles(dir)).resolves.toBeUndefined();
   rmSync(join(dir,'host/LICENSE'));
   await expect(assertRequiredRuntimeFiles(dir)).rejects.toThrow();
   writeFileSync(join(dir,'host/LICENSE'),'staged');
   rmSync(join(dir,'host/third-party/vespin/LICENSE'));
   await expect(assertRequiredRuntimeFiles(dir)).rejects.toThrow();
   rmSync(join(dir,'node/LICENSE'));
   await expect(assertRequiredRuntimeFiles(dir)).rejects.toThrow();
  }finally{
   rmSync(dir,{recursive:true,force:true});
  }
 });
 it('stages the real legal payloads through stageLegalFiles and the verifier guards them (T04 seam)',async()=>{
  const {stageLegalFiles,assertRequiredRuntimeFiles}=await import('../scripts/desktop-assets.ts');
  const dir=mkdtempSync(join(tmpdir(),'legal-seam-')),source=join(dir,'source'),resources=join(dir,'resources'),host=join(resources,'host');
  try{
   mkdirSync(join(source,'third-party/vespin'),{recursive:true});
   writeFileSync(join(source,'LICENSE'),'root-license-body');
   writeFileSync(join(source,'THIRD_PARTY_NOTICES.md'),'notices-body');
   writeFileSync(join(source,'third-party/vespin/LICENSE'),'vespin-license-body');
   writeFileSync(join(source,'third-party/vespin/NOTICE'),'vespin-notice-body');
   mkdirSync(host,{recursive:true});
   // Synthesize only the non-legal required entries; the four legal payloads must arrive through the real copy seam.
   const legal=new Set(['host/LICENSE','host/THIRD_PARTY_NOTICES.md','host/third-party/vespin/LICENSE','host/third-party/vespin/NOTICE']);
   for(const file of REQUIRED_RUNTIME_FILES){
    if(legal.has(file))continue;
    const target=join(resources,file);
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,'staged');
   }
   await stageLegalFiles(source,host);
   // Positive: the real copy seam lands exact payload bytes in the host layout.
   expect(readFileSync(join(host,'LICENSE'),'utf8')).toBe('root-license-body');
   expect(readFileSync(join(host,'THIRD_PARTY_NOTICES.md'),'utf8')).toBe('notices-body');
   expect(readFileSync(join(host,'third-party/vespin/LICENSE'),'utf8')).toBe('vespin-license-body');
   expect(readFileSync(join(host,'third-party/vespin/NOTICE'),'utf8')).toBe('vespin-notice-body');
   // Positive: with the seam staged, the afterPack verifier accepts the resources layout.
   await expect(assertRequiredRuntimeFiles(resources)).resolves.toBeUndefined();
   // Negative: deleting any seam-staged legal payload trips the same verifier.
   for(const file of ['LICENSE','THIRD_PARTY_NOTICES.md','third-party/vespin/LICENSE','third-party/vespin/NOTICE']){
    const target=join(host,file),body=readFileSync(target,'utf8');
    rmSync(target);
    await expect(assertRequiredRuntimeFiles(resources),file).rejects.toThrow('Packaged runtime is incomplete');
    writeFileSync(target,body);
   }
   // Negative: a missing source payload fails staging instead of silently skipping it.
   rmSync(join(source,'THIRD_PARTY_NOTICES.md'));
   const second=join(dir,'host2');mkdirSync(second,{recursive:true});
   await expect(stageLegalFiles(source,second)).rejects.toThrow();
  }finally{
   rmSync(dir,{recursive:true,force:true});
  }
 });
 it('requires the seven legal/runtime entries',()=>{
  expect(REQUIRED_RUNTIME_FILES).toEqual(expect.arrayContaining([
   'host/LICENSE','host/THIRD_PARTY_NOTICES.md','host/third-party/vespin/LICENSE','host/third-party/vespin/NOTICE',
   'host/.harness-tool-bundles/git/LICENSE.txt','host/.harness-tool-bundles/gh/LICENSE','node/LICENSE'
  ]));
 });
 it('keeps the builder, factored manifest, and package resolver pin in agreement',async()=>{
  const {PACKAGED_ELECTRON_VERSION,assertPackagedElectronPin,ELECTRON_HEADERS_INPUT,ELECTRON_NODE_LIB_INPUT}=await import('../scripts/electron-release-identity.ts');
  const packageJsonPath=fileURLToPath(new URL('../package.json',import.meta.url));
  const pkg=JSON.parse(readFileSync(packageJsonPath,'utf8')) as {devDependencies:{electron:string}};
  const input=assertPackagedElectronPin(packageJsonPath);
  expect(input.version).toBe(pkg.devDependencies.electron);
  expect(PACKAGED_ELECTRON_VERSION).toBe(pkg.devDependencies.electron);
  expect(desktopBuilderConfig('C:/build').electronVersion).toBe(pkg.devDependencies.electron);
  const manifest=desktopBuildManifest({nodeVersion:'node-test',nodeArchiveSha256:'node-sha',electronVersion:input.version,integrationPython:{mode:'test'},hermes:{pythonVersion:'python-test',files:0,bytes:0,sourceCommit:'source-test'},files:[]});
  expect(manifest.electronVersion).toBe(pkg.devDependencies.electron);
  expect(ELECTRON_HEADERS_INPUT).toMatchObject({name:`node-v${pkg.devDependencies.electron}-headers.tar.gz`,sha256:input.headers.sha256,url:input.headers.url});
  expect(ELECTRON_NODE_LIB_INPUT).toMatchObject({name:'win-x64/node.lib',sha256:input.nodeLib.sha256,url:input.nodeLib.url});
 });
 it('rejects a changed Electron version without a keyed pin before network access',async()=>{
  const {assertPackagedElectronPin}=await import('../scripts/electron-release-identity.ts');
  const dir=mkdtempSync(join(tmpdir(),'electron-pin-'));
  const target=join(dir,'package.json');
  writeFileSync(target,JSON.stringify({devDependencies:{electron:'45.2.0'}}));
  const fetchSpy=vi.spyOn(globalThis,'fetch').mockImplementation(()=>{throw new Error('unexpected network access');});
  try{
   expect(()=>assertPackagedElectronPin(target)).toThrow('No reviewed Electron build-input pin exists for 45.2.0.');
   expect(fetchSpy).not.toHaveBeenCalled();
  }finally{
   fetchSpy.mockRestore();
   rmSync(dir,{recursive:true,force:true});
  }
 });
});


describe('desktop supply-chain provenance manifest',()=>{
 const digest=(letter:string)=>letter.repeat(64);
 const digestFile=(path:string,letter='a',bytes=1):SupplyChainFileDigest=>({path,bytes,sha256:digest(letter)});
 const component=(id:string,kind:SupplyChainComponent['kind'],overrides:Partial<SupplyChainComponent>={}):SupplyChainComponent=>({id,kind,version:id+'-1',required:true,lockfiles:[digestFile('locks/'+id+'.json')],artifacts:[],fileCount:1,byteCount:1,...overrides});
 const fixture=(nativeArtifacts=REQUIRED_NATIVE_SUPPLY_CHAIN_ARTIFACTS.map((path,index)=>digestFile(path,String(index+1),index+2)))=>collectSupplyChainEvidence([
  component('node','runtime'),component('electron','runtime'),component('git','toolchain',{fileCount:11,byteCount:22}),
  component('hermes','payload'),component('integrations','payload'),component('native','native',{artifacts:nativeArtifacts,fileCount:nativeArtifacts.length,byteCount:nativeArtifacts.reduce((total,file)=>total+file.bytes,0)}),
 ]);
 it('embeds schema-valid evidence exactly once with collector counts and hashes',()=>{
  const evidence=fixture(),manifest=desktopBuildManifest({nodeVersion:'node-test',nodeArchiveSha256:'node-sha',electronVersion:'electron-test',integrationPython:{mode:'test'},hermes:{pythonVersion:'python-test',files:0,bytes:0,sourceCommit:'source-test'},supplyChain:evidence,files:[]});
  expect(manifest.supplyChain).toEqual(evidence);
  expect(JSON.stringify(manifest).match(/"supplyChain"/g)).toHaveLength(1);
  expect(serializeSupplyChainEvidence(manifest.supplyChain!)).toBe(serializeSupplyChainEvidence(evidence));
  expect(manifest.supplyChain?.components.find(item=>item.id==='git')).toMatchObject({fileCount:11,byteCount:22});
  expect(manifest.supplyChain?.components.find(item=>item.id==='native')?.artifacts[0]).toEqual(evidence.components.find(item=>item.id==='native')?.artifacts[0]);
 });
 it('rejects evidence with a missing required component before manifest completion',()=>{
  const incomplete=structuredClone(fixture());incomplete.components=incomplete.components.filter(item=>item.id!=='hermes');
  expect(()=>desktopBuildManifest({nodeVersion:'node-test',nodeArchiveSha256:'node-sha',electronVersion:'electron-test',integrationPython:{mode:'test'},hermes:{},supplyChain:incomplete,files:[]})).toThrow(/component hermes is absent/);
 });
 it('validates required native artifact digests against packaged files and rejects drift',async()=>{
  const root=await mkdtemp(join(tmpdir(),'desktop-native-evidence-'));
  try{
   const artifacts:SupplyChainFileDigest[]=[];
   for(const [index,path] of REQUIRED_NATIVE_SUPPLY_CHAIN_ARTIFACTS.entries()){
    const target=join(root,...path.split('/'));await mkdir(dirname(target),{recursive:true});await writeFile(target,'native-'+index);
    artifacts.push(await hashDesktopSupplyChainArtifact(root,path,path));
   }
   const evidence=fixture(artifacts);
   await expect(assertPackagedNativeArtifacts(root,evidence)).resolves.toBeUndefined();
   await writeFile(join(root,...REQUIRED_NATIVE_SUPPLY_CHAIN_ARTIFACTS[1].split('/')),'changed');
   await expect(assertPackagedNativeArtifacts(root,evidence)).rejects.toThrow(/differs from supply-chain evidence/);
   const missing=fixture(artifacts.slice(0,2));
   await expect(assertPackagedNativeArtifacts(root,missing)).rejects.toThrow(/missing native artifact/);
  }finally{await rm(root,{recursive:true,force:true,maxRetries:5});}
 });
});
