import {describe,it,expect,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {launchDesktopSignIn,desktopSignInArguments,parseDesktopSignInTarget,quoteWindowsArgument} from '../apps/desktop/auth-launcher.ts';
import {execFileSync,spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

vi.mock('node:child_process',async importOriginal=>{
 const original=await importOriginal<typeof import('node:child_process')>();
 return {...original,spawn:vi.fn(original.spawn)};
});

describe('packaged subscription sign-in',()=>{
 it('validates both IPC account fields and preserves legacy provider calls',()=>{
  const accountId='8933cc31-976d-4f76-a183-035c4b3263e8';
  expect(parseDesktopSignInTarget({provider:'openai',accountId})).toEqual({provider:'openai',accountId});
  expect(parseDesktopSignInTarget('claude-code')).toEqual({provider:'claude-code'});
  expect(parseDesktopSignInTarget(undefined)).toEqual({provider:'openai'});
  for(const value of [{provider:'openai',accountId,exec:'cmd'}, {provider:'openai',accountId:'../other'}, Object.assign(Object.create({provider:'openai'}),{accountId,exec:'cmd'}), ['openai',accountId]])expect(()=>parseDesktopSignInTarget(value)).toThrow();
 });
 it('targets an explicit opaque account without accepting a renderer profile path',()=>{
  const root=resolve('host'),data=resolve('data'),id='8933cc31-976d-4f76-a183-035c4b3263e8';
  expect(desktopSignInArguments(root,data,'claude-code',id).slice(-4)).toEqual(['--provider','claude-code','--account-id',id]);
  expect(()=>desktopSignInArguments(root,data,'openai','../other')).toThrow();
 });
 it('uses only the fixed bundled login entry and a file URL loader',()=>{
  const root=resolve('a folder with spaces');
  const args=desktopSignInArguments(root,resolve('data folder'));
  expect(args).toEqual(['--import',pathToFileURL(join(root,'node_modules/tsx/dist/loader.mjs')).href,'--import',pathToFileURL(join(root,'packages/core/trusted-module-resolution-preload.ts')).href,join(root,'packages/runtime-login/index.ts'),'--data-dir',resolve('data folder'),'--provider','openai']);
  expect(args.join(' ')).not.toContain('pnpm');
 });
 it('quotes Windows argument data without turning it into script text',()=>{
  expect(quoteWindowsArgument('C:\\folder with spaces\\')).toBe('"C:\\folder with spaces\\\\"');
  expect(quoteWindowsArgument('a"b')).toBe('"a\\"b"');
 });
 it('waits for a successful native sign-in receipt buffered after process exit',async()=>{
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()});
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
  const platform=Object.getOwnPropertyDescriptor(process,'platform')!;
  let starting:ReturnType<typeof launchDesktopSignIn>;
  try{
   Object.defineProperty(process,'platform',{...platform,value:'win32'});
   starting=launchDesktopSignIn({nodePath:resolve('node.exe'),hostRoot:resolve('.'),dataDir:resolve('data')});
  }finally{Object.defineProperty(process,'platform',platform);}
  child.stdout.write('{"type":"started","pid":123}\n');
  const handle=await starting;
  child.emit('exit',0,null);
  child.stdout.end('{"type":"complete","exitCode":0}\n');
  child.emit('close',0,null);
  await expect(handle.completion).resolves.toBeUndefined();
 });
 it.runIf(process.platform==='win32')('rejects arbitrary executables before opening a console',async()=>{
  await expect(launchDesktopSignIn({nodePath:resolve('cmd.exe'),hostRoot:resolve('.'),dataDir:resolve('data')})).rejects.toThrow(/bundled Node/);
  await expect(launchDesktopSignIn({nodePath:process.execPath,hostRoot:'relative',dataDir:resolve('data')})).rejects.toThrow(/paths/);
 });
 it('rejects an already revoked startup before process creation',async()=>{
  const control=new AbortController();control.abort();await expect(launchDesktopSignIn({nodePath:process.execPath,hostRoot:resolve('.'),dataDir:resolve('data'),signal:control.signal})).rejects.toThrow('cancelled');
 });
 it.runIf(process.platform==='win32')('opens a real interactive console with the bundled-style Node path',async()=>{
  const root=await mkdtemp(join(tmpdir(),'harness desktop auth '));
  await mkdir(join(root,'packages/runtime-login'),{recursive:true});await mkdir(join(root,'node_modules/tsx/dist'),{recursive:true});
  await writeFile(join(root,'node_modules/tsx/dist/loader.mjs'),'export {};');await mkdir(join(root,'packages/core'),{recursive:true});await writeFile(join(root,'packages/core/trusted-module-resolution-preload.ts'),'export {};');
  await writeFile(join(root,'packages/runtime-login/index.ts'),`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(join(root,'tty.json'))},JSON.stringify({stdin:process.stdin.isTTY,stdout:process.stdout.isTTY,args:process.argv.slice(2)}));console.log('CONSOLE_ONLY_SENTINEL');setTimeout(()=>{},100);`);
  const handle=await launchDesktopSignIn({nodePath:process.execPath,hostRoot:root,dataDir:join(root,'data')});
  await handle.completion;
  const tty=JSON.parse(await readFile(join(root,'tty.json'),'utf8'));
  expect(tty.stdin).toBe(true);expect(tty.stdout).toBe(true);expect(tty.args).toEqual(['--data-dir',join(root,'data'),'--provider','openai']);
 },20000);
 it.runIf(process.platform==='win32')('cancels its owned interactive process and reports cancellation without forwarding console output',async()=>{
  const root=await mkdtemp(join(tmpdir(),'harness desktop auth cancel '));await mkdir(join(root,'packages/runtime-login'),{recursive:true});await mkdir(join(root,'node_modules/tsx/dist'),{recursive:true});await writeFile(join(root,'node_modules/tsx/dist/loader.mjs'),'export {};');await mkdir(join(root,'packages/core'),{recursive:true});await writeFile(join(root,'packages/core/trusted-module-resolution-preload.ts'),'export {};');
  await writeFile(join(root,'packages/runtime-login/index.ts'),`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(join(root,'pid.json'))},JSON.stringify({pid:process.pid}));console.log('CONSOLE_ONLY_SENTINEL');setInterval(()=>{},1000);`);
  const handle=await launchDesktopSignIn({nodePath:process.execPath,hostRoot:root,dataDir:join(root,'data')});
  let pid=0;try{for(let attempt=0;attempt<50;attempt++){try{pid=JSON.parse(await readFile(join(root,'pid.json'),'utf8')).pid;break;}catch{await new Promise(accept=>setTimeout(accept,20));}}expect(pid).toBeGreaterThan(0);await handle.cancel();await expect(handle.completion).rejects.toThrow('cancelled');expect(()=>process.kill(pid,0)).toThrow();}finally{await handle.cancel();}
 },20000);
 it.runIf(process.platform==='win32')('cancels a native sign-in descendant as well as its console helper',async()=>{
  const root=await mkdtemp(join(tmpdir(),'harness auth descendants '));await mkdir(join(root,'packages/runtime-login'),{recursive:true});await mkdir(join(root,'node_modules/tsx/dist'),{recursive:true});await writeFile(join(root,'node_modules/tsx/dist/loader.mjs'),'export {};');await mkdir(join(root,'packages/core'),{recursive:true});await writeFile(join(root,'packages/core/trusted-module-resolution-preload.ts'),'export {};');
  await writeFile(join(root,'packages/runtime-login/index.ts'),`import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs';const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});writeFileSync('pid.json',JSON.stringify({pid:child.pid}));setInterval(()=>{},1000);`);
  const handle=await launchDesktopSignIn({nodePath:process.execPath,hostRoot:root,dataDir:join(root,'data')});let pid=0;
  try{for(let attempt=0;attempt<100;attempt++){try{pid=JSON.parse(await readFile(join(root,'pid.json'),'utf8')).pid;break;}catch{await new Promise(done=>setTimeout(done,20));}}expect(pid).toBeGreaterThan(0);await handle.cancel();await expect(handle.completion).rejects.toThrow('cancelled');expect(()=>process.kill(pid,0)).toThrow();}
  finally{await handle.cancel();if(pid){try{process.kill(pid,0);execFileSync('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});}catch{}}}
 },20000);
 it.runIf(process.platform==='win32')('cancels startup before metadata without leaving a late interactive process',async()=>{
  const root=await mkdtemp(join(tmpdir(),'harness desktop auth early '));await mkdir(join(root,'packages/runtime-login'),{recursive:true});await mkdir(join(root,'node_modules/tsx/dist'),{recursive:true});await writeFile(join(root,'node_modules/tsx/dist/loader.mjs'),'export {};');await mkdir(join(root,'packages/core'),{recursive:true});await writeFile(join(root,'packages/core/trusted-module-resolution-preload.ts'),'export {};');
  await writeFile(join(root,'packages/runtime-login/index.ts'),`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(join(root,'pid.json'))},JSON.stringify({pid:process.pid}));setInterval(()=>{},1000);`);
  const control=new AbortController(),starting=launchDesktopSignIn({nodePath:process.execPath,hostRoot:root,dataDir:join(root,'data'),signal:control.signal});control.abort();await expect(starting).rejects.toThrow('cancelled');
  let pid=0;try{pid=JSON.parse(await readFile(join(root,'pid.json'),'utf8')).pid;}catch{}if(pid)expect(()=>process.kill(pid,0)).toThrow();
 },20000);
 it.runIf(process.platform==='win32')('preserves Unicode, spaces and literal shell characters in host and data paths',async()=>{
  const root=await mkdtemp(join(tmpdir(),'harness 中文 $() '));await mkdir(join(root,'packages/runtime-login'),{recursive:true});await mkdir(join(root,'node_modules/tsx/dist'),{recursive:true});await writeFile(join(root,'node_modules/tsx/dist/loader.mjs'),'export {};');await mkdir(join(root,'packages/core'),{recursive:true});await writeFile(join(root,'packages/core/trusted-module-resolution-preload.ts'),'export {};');
  await writeFile(join(root,'packages/runtime-login/index.ts'),`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(join(root,'args.json'))},JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),tty:process.stdin.isTTY}));`);
  const dataDir=join(root,'资料 with spaces $()'),handle=await launchDesktopSignIn({nodePath:process.execPath,hostRoot:root,dataDir});try{await handle.completion;const value=JSON.parse(await readFile(join(root,'args.json'),'utf8'));expect(value.args).toEqual(['--data-dir',dataDir,'--provider','openai']);expect(value.cwd).toBe(root);expect(value.tty).toBe(true);}finally{await handle.cancel();}
 },20000);
});

it('matches only the exact orphaned sign-in console command line', async () => {
  const { matchesSignInConsoleCommandLine } = await import('../apps/desktop/auth-launcher.ts');
  const target = { dataDir: 'C:\\Users\\test\\GenerativeHarness', provider: 'openai' as const, accountId: 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb' };
  const exact = '"C:\\host\\node.exe" --import "file:///C:/host/node_modules/tsx/dist/loader.mjs" "C:\\host\\packages\\runtime-login\\index.ts" --data-dir "C:\\Users\\test\\GenerativeHarness" --provider "openai" --account-id "aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb"';
  expect(matchesSignInConsoleCommandLine(exact, target)).toBe(true);
  // A legacy-target teardown must never match an account-scoped console: the
  // legacy console launches without --account-id, so the line is evidence of
  // a different sign-in entirely.
  expect(matchesSignInConsoleCommandLine(exact, { ...target, accountId: null })).toBe(false);
  const legacyLine = exact.replace(' --account-id "aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb"', '');
  expect(matchesSignInConsoleCommandLine(legacyLine, { ...target, accountId: null })).toBe(true);
  expect(matchesSignInConsoleCommandLine(legacyLine, target)).toBe(false);
  // A different account id must not match the account-scoped target.
  expect(matchesSignInConsoleCommandLine(exact, { ...target, accountId: 'cccccccc-1111-2222-3333-bbbbbbbbbbbb' })).toBe(false);
  // Another installation's data directory must never match.
  expect(matchesSignInConsoleCommandLine(exact.replace('GenerativeHarness', 'OtherHarness'), target)).toBe(false);
  // An unrelated node process must never match.
  expect(matchesSignInConsoleCommandLine(exact.replace('runtime-login', 'server'), target)).toBe(false);
  // A different provider must not match.
  expect(matchesSignInConsoleCommandLine(exact.replace('"openai"', '"claude-code"'), target)).toBe(false);
  // Provider ids share prefixes ('openai' inside 'openai-codex'); token-exact
  // matching must never let one provider's teardown target the other.
  const codexLine = exact.replace('"openai"', '"openai-codex"');
  expect(matchesSignInConsoleCommandLine(codexLine, target)).toBe(false);
  expect(matchesSignInConsoleCommandLine(codexLine, { ...target, provider: 'openai-codex' })).toBe(true);
  expect(matchesSignInConsoleCommandLine(exact, { ...target, provider: 'openai-codex' })).toBe(false);
  // Data directories that share a string prefix belong to different installations.
  expect(matchesSignInConsoleCommandLine(exact.replace('GenerativeHarness', 'GenerativeHarnessBackup'), target)).toBe(false);
  // Quoted data directories containing spaces must still match exactly.
  const spacedTarget = { ...target, dataDir: 'C:\\Users\\test user\\Generative Harness' };
  const spacedLine = exact.replace('C:\\Users\\test\\GenerativeHarness', 'C:\\Users\\test user\\Generative Harness');
  expect(matchesSignInConsoleCommandLine(spacedLine, spacedTarget)).toBe(true);
  expect(matchesSignInConsoleCommandLine(spacedLine, { ...spacedTarget, dataDir: 'C:\\Users\\test user\\Generative' })).toBe(false);
  // A data directory containing the text of a later flag must never shadow
  // the real flag: extraction chains positionally past the quoted value.
  const shadowTarget = { ...target, dataDir: 'C:\\Users\\test\\x--provider backup' };
  const shadowLine = exact.replace('C:\\Users\\test\\GenerativeHarness', 'C:\\Users\\test\\x--provider backup');
  expect(matchesSignInConsoleCommandLine(shadowLine, shadowTarget)).toBe(true);
  expect(matchesSignInConsoleCommandLine(shadowLine, { ...shadowTarget, provider: 'openai-codex' })).toBe(false);
});
