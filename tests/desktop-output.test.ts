import {afterEach,expect,it} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {
 cleanupDesktopPackagingDirs,
 downloadVerifiedNodeArchive,
 parseDesktopPackageOptions,
 readDesktopOutputRoot,
 reserveDesktopRelease,
 resolveWindowsPowerShell,
} from '../scripts/desktop-assets.ts';
import {sha256Hex} from '../packages/core/hash.ts';
const directories:string[]=[];
afterEach(async()=>{for(const directory of directories.splice(0))await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
async function directory(){const value=await mkdtemp(join(tmpdir(),'harness-desktop-output-'));directories.push(value);return value;}

it('accepts one explicit output root and rejects malformed packaging arguments',()=>{
 expect(readDesktopOutputRoot([])).toBe(resolve('dist'));expect(readDesktopOutputRoot(['--output-root','chosen release'])).toBe(resolve('chosen release'));
 for(const args of [['--output-root'],['--output-root',''],['--unknown','folder'],['--output-root','folder','extra']])expect(()=>readDesktopOutputRoot(args)).toThrow(/output-root|usage/i);
});
it('reserves each release once and preserves an existing release and receipt',async()=>{
 const root=await directory(),release=await reserveDesktopRelease(join(root,'releases'),'0.5.2');await writeFile(join(release,'build-manifest.json'),'original receipt',{flag:'wx'});
 await expect(reserveDesktopRelease(join(root,'releases'),'0.5.2')).rejects.toThrow(/already exists|overwrite/i);expect(await readFile(join(release,'build-manifest.json'),'utf8')).toBe('original receipt');
 const next=await reserveDesktopRelease(join(root,'other-releases'),'0.5.2');expect(next).not.toBe(release);
});
it.skipIf(process.platform!=='win32'||process.arch!=='x64')('rejects an occupied explicit release before creating staging files or invoking package installation',async()=>{
 const root=await directory(),output=join(root,'chosen-output'),release=join(output,'desktop-release-1.2.3');await mkdir(release,{recursive:true});await writeFile(join(root,'package.json'),JSON.stringify({version:'1.2.3',devDependencies:{electron:'45.5.0'}}));await writeFile(join(release,'receipt.txt'),'preserve this release');
 const env={...process.env};delete env.npm_execpath;
 const result=await promisify(execFile)(process.execPath,['--import',pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href,resolve('scripts/package-desktop.ts'),'--output-root',output],{cwd:root,env,windowsHide:true,maxBuffer:65536}).then(value=>({code:0,...value}),error=>({code:error.code as number,stdout:String(error.stdout),stderr:String(error.stderr)}));
 expect(result.code).not.toBe(0);expect(result.stderr).toMatch(/already exists|overwrite/i);expect(await readdir(root)).toEqual(['chosen-output','package.json']);expect(await readdir(output)).toEqual(['desktop-release-1.2.3']);expect(await readFile(join(release,'receipt.txt'),'utf8')).toBe('preserve this release');
});

it('parses --output-root and --keep-stage options in either order and rejects duplicates',()=>{
 expect(parseDesktopPackageOptions([])).toEqual({outputRoot:resolve('dist'),keepStage:false});
 expect(parseDesktopPackageOptions(['--keep-stage'])).toEqual({outputRoot:resolve('dist'),keepStage:true});
 expect(parseDesktopPackageOptions(['--output-root','out','--keep-stage'])).toEqual({outputRoot:resolve('out'),keepStage:true});
 expect(parseDesktopPackageOptions(['--keep-stage','--output-root','out'])).toEqual({outputRoot:resolve('out'),keepStage:true});
 for(const args of [['--keep-stage','--keep-stage'],['--output-root','a','--output-root','b'],['--output-root','--keep-stage']]){
  expect(()=>parseDesktopPackageOptions(args)).toThrow(/usage/i);
 }
});

it('resolves Windows PowerShell beneath SystemRoot and fails closed when missing',()=>{
 const resolved=resolveWindowsPowerShell({SystemRoot:'D:\\WinRoot'},p=>p===join('D:\\WinRoot','System32','WindowsPowerShell','v1.0','powershell.exe'));
 expect(resolved).toBe(join('D:\\WinRoot','System32','WindowsPowerShell','v1.0','powershell.exe'));
 expect(()=>resolveWindowsPowerShell({},()=>true)).toThrow(/SystemRoot/i);
 expect(()=>resolveWindowsPowerShell({SystemRoot:'D:\\WinRoot'},()=>false)).toThrow(/not found/i);
});

it('downloads verified Node archives atomically with a timeout signal and cleans up on failure',async()=>{
 const root=await directory(),archive=join(root,'node-archive.zip');
 const payload=Buffer.from('verified-node-zip-bytes');
 const expected=sha256Hex(payload);
 let calls=0;
 let sawSignal=false;
 const okFetch=(async(_input:string|URL|Request,init?:RequestInit)=>{
  calls+=1;
  sawSignal=Boolean(init?.signal);
  return new Response(payload,{status:200});
 }) as unknown as typeof fetch;

 const downloaded=await downloadVerifiedNodeArchive(archive,{fetchImpl:okFetch,expectedSha256:expected,timeoutMs:5000,url:'https://example.invalid/node.zip'});
 expect(downloaded.equals(payload)).toBe(true);
 expect(sawSignal).toBe(true);
 expect(calls).toBe(1);
 expect(await readdir(root)).toEqual(['node-archive.zip']);

 // Subsequent call hits the verified cache without fetching again.
 const cached=await downloadVerifiedNodeArchive(archive,{fetchImpl:okFetch,expectedSha256:expected,timeoutMs:5000,url:'https://example.invalid/node.zip'});
 expect(cached.equals(payload)).toBe(true);
 expect(calls).toBe(1);

 // Failed HTTP status or digest mismatch must fail closed and leave no temp/corrupt archive.
 const badArchive=join(root,'bad-archive.zip');
 const failFetch=(async()=>new Response('oops',{status:503})) as unknown as typeof fetch;
 await expect(downloadVerifiedNodeArchive(badArchive,{fetchImpl:failFetch,expectedSha256:expected,timeoutMs:5000,url:'https://example.invalid/bad.zip'})).rejects.toThrow(/unavailable/i);
 const corruptFetch=(async()=>new Response(Buffer.from('wrong-bytes'),{status:200})) as unknown as typeof fetch;
 await expect(downloadVerifiedNodeArchive(badArchive,{fetchImpl:corruptFetch,expectedSha256:expected,timeoutMs:5000,url:'https://example.invalid/corrupt.zip'})).rejects.toThrow(/checksum mismatch/i);
 expect(await readdir(root)).toEqual(['node-archive.zip']);
});

it('cleans up stage and extraction directories unless --keep-stage is requested',async()=>{
 const root=await directory();
 const stage1=join(root,'stage-1'),extract1=join(root,'extract-1');
 await mkdir(stage1);await writeFile(join(stage1,'temp.txt'),'a');
 await mkdir(extract1);await writeFile(join(extract1,'node.exe'),'b');
 await cleanupDesktopPackagingDirs({stage:stage1,extractionRoot:extract1},{keepStage:false});
 expect(await readdir(root)).toEqual([]);

 const stage2=join(root,'stage-2'),extract2=join(root,'extract-2');
 await mkdir(stage2);await writeFile(join(stage2,'kept.txt'),'a');
 await mkdir(extract2);await writeFile(join(extract2,'node.exe'),'b');
 await cleanupDesktopPackagingDirs({stage:stage2,extractionRoot:extract2},{keepStage:true});
 expect(await readdir(root)).toEqual(['stage-2']);

 // Ensure package-desktop.ts wraps staging in try/finally and uses SystemRoot PowerShell resolution.
 const source=await readFile(resolve('scripts/package-desktop.ts'),'utf8');
 expect(source).toContain('cleanupDesktopPackagingDirs({stage,extractionRoot},{keepStage})');
 expect(source).toContain('resolveWindowsPowerShell()');
 expect(source).not.toContain('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe');
});
