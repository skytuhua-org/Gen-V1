import {spawn,type ChildProcess} from 'node:child_process';
import { networkProxySettingsFor } from '../../packages/core/network-proxy-settings.ts';
import { networkProxyChildEnvFor } from '../../packages/core/network-proxy-env.ts';
import { windowsSystemTool } from '../../packages/capabilities/windows-system-tools.ts';
import {isAbsolute,basename,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isConnectionProviderId,type ConnectionProviderId} from '../../packages/contracts/connections.ts';
import {isAccountId} from '../../packages/contracts/accounts.ts';

export interface DesktopSignInOptions {nodePath:string;hostRoot:string;dataDir:string;provider?:ConnectionProviderId;accountId?:string;signal?:AbortSignal}
export interface DesktopSignInHandle {completion:Promise<void>;cancel():Promise<void>}

export function quoteWindowsArgument(value:string):string {
 if(/[\u0000-\u001f]/.test(value))throw Error('Invalid sign-in argument');
 return '"'+value.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';
}
export function parseDesktopSignInTarget(value:unknown):{provider:ConnectionProviderId;accountId?:string}{
 if(value===undefined)return {provider:'openai'};
 if(isConnectionProviderId(value))return {provider:value};
 if(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===2&&['provider','accountId'].every(key=>Object.hasOwn(value,key))){const input=value as Record<string,unknown>;if(isConnectionProviderId(input.provider)&&isAccountId(input.accountId))return {provider:input.provider,accountId:input.accountId};}
 throw Error('Choose an available provider and saved account. Sign-in accepts no executable arguments.');
}
export function desktopSignInArguments(hostRoot:string,dataDir:string,provider:ConnectionProviderId='openai',accountId?:string):string[] {
 if(!isConnectionProviderId(provider))throw Error('Unsupported subscription provider');
 if(accountId!==undefined&&!isAccountId(accountId))throw Error('Choose a saved subscription account.');
 return ['--import',pathToFileURL(join(hostRoot,'node_modules/tsx/dist/loader.mjs')).href,'--import',pathToFileURL(join(hostRoot,'packages/core/trusted-module-resolution-preload.ts')).href,join(hostRoot,'packages/runtime-login/index.ts'),'--data-dir',dataDir,'--provider',provider,...(accountId?['--account-id',accountId]:[])];
}

// Only this fixed helper is executed. Paths/arguments arrive as JSON data on
// stdin, never as interpolated PowerShell code. The actual login console owns
// its input/output; authorization codes cannot enter the desktop logs or IPC.
const helper=String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
  $config = [Console]::In.ReadLine() | ConvertFrom-Json
  Add-Type -TypeDefinition 'using System; using System.Threading.Tasks; public static class HarnessDesktopLogin { public static Task<string> ReadCancellation() { return Task.Run(() => Console.In.ReadLine()); } }'
  $process = Start-Process -FilePath $config.nodePath -ArgumentList $config.arguments -WorkingDirectory $config.hostRoot -WindowStyle Normal -PassThru
  $handle = $process.Handle
  [Console]::Out.WriteLine((@{type='started';pid=$process.Id} | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  $cancellation = [HarnessDesktopLogin]::ReadCancellation()
  while (-not $process.WaitForExit(100)) {
    if ($cancellation.IsCompleted) {
      & "$env:SystemRoot\System32\taskkill.exe" /PID $process.Id /T /F 1>$null 2>$null
      if ($LASTEXITCODE -ne 0 -and -not $process.HasExited) { throw 'Native shutdown could not be confirmed.' }
      $process.WaitForExit()
      [Console]::Out.WriteLine('{"type":"cancelled"}')
      exit 0
    }
  }
  [Console]::Out.WriteLine((@{type='complete';exitCode=$process.ExitCode} | ConvertTo-Json -Compress))
  exit 0
} catch {
  [Console]::Out.WriteLine('{"type":"error"}')
  exit 1
} finally {
  if ($process -and -not $process.HasExited) { try { & "$env:SystemRoot\System32\taskkill.exe" /PID $process.Id /T /F 1>$null 2>$null } catch { <# Best effort; the child may already be gone. #> } }
}
`;

function paths(options:DesktopSignInOptions){
 if(process.platform!=='win32')throw Error('Desktop subscription sign-in requires Windows');
 for(const path of [options.nodePath,options.hostRoot,options.dataDir])if(!isAbsolute(path)||/[\u0000-\u001f"]/.test(path))throw Error('Desktop sign-in paths are invalid');
 if(basename(options.nodePath).toLowerCase()!=='node.exe')throw Error('The bundled Node executable is required for sign-in');
 return {executable:windowsSystemTool('WindowsPowerShell','v1.0','powershell.exe'),taskkill:windowsSystemTool('taskkill.exe'),arguments:desktopSignInArguments(resolve(options.hostRoot),resolve(options.dataDir),options.provider,options.accountId).map(quoteWindowsArgument).join(' ')};
}

export async function launchDesktopSignIn(options:DesktopSignInOptions):Promise<DesktopSignInHandle>{
 if(options.signal?.aborted)throw Error('Subscription sign-in cancelled.');
 const launch=paths(options),env:NodeJS.ProcessEnv={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;
 // #1531 T03: the desktop process reads the profile policy itself (the backend transport snapshot lives in the sidecar); env only, argv untouched.
 const proxyPolicy=await networkProxySettingsFor(options.dataDir).policy().catch(()=>null);
 Object.assign(env,networkProxyChildEnvFor(proxyPolicy));
 const child:ChildProcess=spawn(launch.executable,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',helper],{env,windowsHide:true,stdio:['pipe','pipe','ignore']});
 let started=false,startSettled=false,finished=false,cancelled=false,exitCode:number|undefined,buffer='',startTimer:ReturnType<typeof setTimeout>|undefined,stopping:Promise<void>|undefined,failure:string|undefined;
 let acceptStart!:(handle:DesktopSignInHandle)=>void,rejectStart!:(error:Error)=>void,acceptCompletion!:()=>void,rejectCompletion!:(error:Error)=>void;
 const start=new Promise<DesktopSignInHandle>((accept,reject)=>{acceptStart=accept;rejectStart=reject;});
 const completion=new Promise<void>((accept,reject)=>{acceptCompletion=accept;rejectCompletion=reject;});void completion.catch(()=>{});
 const unconfirmed=()=>Object.assign(Error('Native shutdown could not be confirmed.'),{code:'RUNTIME_TEARDOWN_FAILED'});
 const retainFailure=()=>{const error=unconfirmed();failure=error.message;if(!startSettled){startSettled=true;rejectStart(error);}rejectCompletion(error);};
 const settle=(code:number|null)=>{if(finished)return;finished=true;clearTimeout(startTimer);options.signal?.removeEventListener('abort',abort);const message=cancelled?'Subscription sign-in cancelled.':failure??(!started?'The subscription sign-in console could not open.':'Subscription sign-in did not finish. Try again.');const error=cancelled&&failure?unconfirmed():Error(message);if(!startSettled){startSettled=true;rejectStart(error);}if(!cancelled&&!failure&&started&&code===0&&exitCode===0)acceptCompletion();else rejectCompletion(error);};
 // Force termination targets only the helper process tree owned above.
 const terminateTree=()=>new Promise<void>((accept,reject)=>{if(!child.pid||child.exitCode!==null||child.signalCode){accept();return;}const kill=spawn(launch.taskkill,['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});kill.once('error',()=>reject(unconfirmed()));kill.once('exit',code=>code===0||child.exitCode!==null||child.signalCode?accept():reject(unconfirmed()));});
 const cancel=()=>stopping??=(async()=>{
  if(finished)return;cancelled=true;child.stdin?.write('cancel\n');let timer:ReturnType<typeof setTimeout>|undefined;
  const stopped=completion.catch(error=>{if(error?.code==='RUNTIME_TEARDOWN_FAILED')throw error;});
  try{
   await Promise.race([stopped,new Promise<void>((accept,reject)=>{timer=setTimeout(()=>{void terminateTree().then(accept,reject);},5000);})]);clearTimeout(timer);
   if(!finished)await Promise.race([stopped,new Promise<never>((_accept,reject)=>{timer=setTimeout(()=>reject(unconfirmed()),5000);})]);
  }catch(error){retainFailure();throw error;}finally{clearTimeout(timer);}
 })();
 const abort=()=>{void cancel().catch(()=>{});};
 const handle:DesktopSignInHandle={completion,cancel};
 const invalid=()=>{failure='The subscription sign-in console returned an invalid response.';void terminateTree().catch(retainFailure);};
 child.once('error',()=>{failure='The subscription sign-in console could not open.';settle(null);});
 child.stdout?.on('data',chunk=>{
  buffer+=String(chunk);if(buffer.length>4096){invalid();return;}
  let newline:number;while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline).trim();buffer=buffer.slice(newline+1);if(!line)continue;let parsed:unknown;try{parsed=JSON.parse(line);}catch{invalid();return;}
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||Object.getPrototypeOf(parsed)!==Object.prototype){invalid();return;}const value=parsed as Record<string,unknown>,keys=Object.keys(value);
   if(value.type==='started'&&!started&&keys.length===2&&Number.isSafeInteger(value.pid)&&Number(value.pid)>0){started=true;clearTimeout(startTimer);if(!cancelled){startSettled=true;acceptStart(handle);}}
   else if(value.type==='complete'&&keys.length===2&&Number.isInteger(value.exitCode))exitCode=Number(value.exitCode);
   else if(value.type==='cancelled'&&keys.length===1)cancelled=true;
   else if(value.type==='error'&&keys.length===1)failure='The subscription sign-in console could not complete. Try again.';
   else {invalid();return;}
  }
 });
 // The helper's final receipt can still be buffered when the process exits.
 child.once('close',settle);
 startTimer=setTimeout(()=>{failure='The subscription sign-in console did not become ready.';void terminateTree().catch(retainFailure);},15000);
 child.stdin?.on('error',()=>{});child.stdin?.write(JSON.stringify({nodePath:options.nodePath,hostRoot:options.hostRoot,arguments:launch.arguments})+'\n');
 options.signal?.addEventListener('abort',abort,{once:true});if(options.signal?.aborted)abort();
 return start;
}

/** Exact command-line match for a sign-in console owned by this installation:
 * the fixed runtime entry, the resolved data directory, the provider, and —
 * for account-scoped sign-in — the account id. Exported for focused tests. */
function signInArgumentValue(line: string, flag: string, fromIndex = 0): { value: string; end: number } | null {
  // The helper joins quote-wrapped arguments, so each flag value is a single
  // whitespace/quote-delimited token. Extract the exact token rather than a
  // substring: substring matching conflates provider ids that share a prefix
  // ('openai' inside 'openai-codex') and paths/accounts that share prefixes.
  // Quote-aware capture: data directories can contain spaces, so a quoted
  // value runs to its closing quote rather than the next whitespace.
  const match = new RegExp(`${flag}["']?\\s+(?:"([^"]*)"|'([^']*)'|([^\\s"']+))`, 'i').exec(line.slice(fromIndex));
  if (!match) return null;
  return { value: match[1] ?? match[2] ?? match[3], end: fromIndex + match.index + match[0].length };
}

function normalizeConsolePath(value: string): string {
  return value.toLowerCase().replace(/[\\/]+$/, '');
}

export function matchesSignInConsoleCommandLine(commandLine: string, target: { dataDir: string; provider: ConnectionProviderId; accountId?: string | null }): boolean {
  const line = commandLine.toLowerCase();
  if (!line.includes('runtime-login')) return false;
  const dataDir = signInArgumentValue(line, '--data-dir');
  // Fail closed when the targeting flags cannot be read exactly: a line that
  // cannot be parsed is not evidence of the target console.
  if (dataDir === null || normalizeConsolePath(dataDir.value) !== normalizeConsolePath(target.dataDir.toLowerCase())) return false;
  // Positional chaining: the launched argument order is data-dir, provider,
  // account-id, and each search starts after the previous value. A path that
  // merely contains the text of a later flag can never shadow the real one
  // into a mismatch that fakes proof of absence.
  const provider = signInArgumentValue(line, '--provider', dataDir.end);
  if (provider === null || provider.value !== target.provider.toLowerCase()) return false;
  const accountId = signInArgumentValue(line, '--account-id', provider.end);
  const accountValue = accountId?.value ?? null;
  if (target.accountId) {
    if (accountValue === null || accountValue !== target.accountId.toLowerCase()) return false;
  } else if (accountValue !== null) {
    // A legacy-target console is launched without an account id. Matching an
    // account-scoped line here would kill an unrelated account's sign-in.
    return false;
  }
  return true;
}

type ProcessEntry = { pid: number; commandLine: string };

async function enumerateNodeProcesses(executable: string): Promise<ProcessEntry[]> {
  // UTF8 output is required: the legacy console codepage can corrupt Unicode
  // command lines, which would hide matching consoles and fake proof of absence.
  const script = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
  const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  const done = new Promise<number | null>((accept) => { child.stdout?.on('data', (chunk) => { out += String(chunk); if (out.length > 1024 * 1024) child.kill(); }); child.once('close', accept); child.once('error', () => accept(null)); });
  const code = await done;
  if (code !== 0) throw Error('process enumeration failed');
  const trimmed = out.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { throw Error('process enumeration returned invalid data'); }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const entries: ProcessEntry[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const value = row as Record<string, unknown>;
    if (Number.isSafeInteger(value.ProcessId) && typeof value.CommandLine === 'string') entries.push({ pid: value.ProcessId as number, commandLine: value.CommandLine });
  }
  return entries;
}

const wait = (ms: number) => new Promise<void>((accept) => setTimeout(accept, ms));

/** Recovery teardown for a re-published sign-in hold (#3702): the owning
 * process is gone, so custody may retire only after every orphaned console
 * exactly matching this installation's sign-in target is terminated and
 * confirmed absent. Finding no survivor is itself confirmed teardown. Any
 * enumeration, termination, or confirmation failure throws so the caller
 * keeps the durable hold instead of clearing custody early. */
export async function teardownOrphanedSignIn(options: { dataDir: string; provider: ConnectionProviderId; accountId?: string | null }): Promise<void> {
  if (process.platform !== 'win32') throw Error('Desktop subscription sign-in requires Windows');
  const executable = windowsSystemTool('WindowsPowerShell', 'v1.0', 'powershell.exe');
  const taskkill = windowsSystemTool('taskkill.exe');
  const target = { dataDir: resolve(options.dataDir), provider: options.provider, accountId: options.accountId };
  const unconfirmed = () => Object.assign(Error('Native shutdown could not be confirmed.'), { code: 'RUNTIME_TEARDOWN_FAILED' });
  let survivors: ProcessEntry[];
  try {
    survivors = (await enumerateNodeProcesses(executable)).filter((entry) => matchesSignInConsoleCommandLine(entry.commandLine, target));
  } catch { throw unconfirmed(); }
  if (survivors.length === 0) return;
  await Promise.all(survivors.map((entry) => new Promise<void>((accept) => {
    const kill = spawn(taskkill, ['/PID', String(entry.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    kill.once('exit', () => accept()); kill.once('error', () => accept());
  })));
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await wait(500);
    let remaining: ProcessEntry[];
    try {
      remaining = (await enumerateNodeProcesses(executable)).filter((entry) => matchesSignInConsoleCommandLine(entry.commandLine, target));
    } catch { throw unconfirmed(); }
    if (remaining.length === 0) return;
  }
  throw unconfirmed();
}
