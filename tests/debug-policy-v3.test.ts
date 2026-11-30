import {it,expect} from 'vitest';
import {DebugRegistry,debugOwnerKey,type DebugAdapter,type DebugRecipe} from '../packages/core/debug-session.ts';
import {debugSessionV1Schema} from '../packages/contracts/code-intelligence.ts';
import type {ExecutionBackend,PlatformProof} from '../packages/core/execution-policy.ts';
import {HarnessError} from '../packages/contracts/index.ts';

const signal=()=>new AbortController().signal;
const admit=()=>{};
const recipe:DebugRecipe={recipeId:'recipe-1',executableDigest:'a'.repeat(64),confinementProfile:'workspace-execute-no-network'};
const proof=(status:PlatformProof['status']):PlatformProof=>({platformProofRef:'proof-1',platform:process.platform,status,recordedAt:new Date().toISOString()});
const backend=(id:string,over:Partial<ExecutionBackend>={}):ExecutionBackend=>({backendId:id,platform:process.platform,installed:true,approved:true,proof:proof('PASS'),launch:async()=>({id:'h-1',terminate:async()=>{}}),...over});

class FakeDebug implements DebugAdapter{
 private st:'STARTING'|'PAUSED'|'RUNNING'|'STOPPED'|'UNKNOWN'='STARTING';
 launched=0;terminated=0;inspected:string[]=[];effects:string[]=[];
 frames=Array.from({length:150},(_,i)=>({id:i,name:`frame${i}`}));
 vars=Array.from({length:150},(_,i)=>({name:`v${i}`,value:`x`.repeat(10),variablesReference:0}));
 async launch(){this.launched++;this.st='PAUSED';return'pid-42';}
 async send(command:string){this.effects.push(command);this.st=command==='continue'?'RUNNING':'PAUSED';return{};}
 async inspect(command:string){this.inspected.push(command);
  if(command==='stackTrace')return{stackFrames:this.frames};
  if(command==='variables')return{variables:this.vars};
  return{};}
 state(){return this.st;}
 async terminate(){this.terminated++;this.st='STOPPED';}
}

it('owner keys are fenced by run generation',()=>{
 const base={projectId:'project-1',threadId:'thread-1',runId:'run-1',epoch:1};
 expect(debugOwnerKey(base)).toBe(debugOwnerKey(base));
 expect(debugOwnerKey(base)).not.toBe(debugOwnerKey({...base,epoch:2}));
 expect(debugOwnerKey(base)).not.toBe(debugOwnerKey({...base,runId:'run-2'}));
 expect(debugOwnerKey(base)).not.toBe(debugOwnerKey({projectId:'project-1'}));
});

it('launch requires the approved backend with a PASS platform proof',async()=>{
 const registry=new DebugRegistry([backend('ok')],'ok',()=>new FakeDebug());
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 expect(debugSessionV1Schema.parse(session)).toEqual(session);
 expect(session.state).toBe('PAUSED');
 expect(session.processIdentity).toBe('pid-42');
 // Untested proof: denied, not a best-effort shell.
 const untested=new DebugRegistry([backend('u',{proof:proof('UNTESTED')})],'u',()=>new FakeDebug());
 await expect(untested.launch({owner:'a',recipe,signal:signal()})).rejects.toThrowError(/proven execution backend/i);
 // Backend not approved/installed.
 const unapproved=new DebugRegistry([backend('x',{approved:false})],'x',()=>new FakeDebug());
 await expect(unapproved.launch({owner:'a',recipe,signal:signal()})).rejects.toThrowError(HarnessError);
});

it('inspect is a bounded read of a paused process; it does not authorize execution',async()=>{
 const adapter=new FakeDebug();
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 const trace=await registry.inspect(session.sessionId,'acct-1','stackTrace',{},signal()) as {stackFrames:unknown[]};
 expect(trace.stackFrames.length).toBeLessThanOrEqual(100);
 const vars=await registry.inspect(session.sessionId,'acct-1','variables',{},signal()) as {variables:unknown[]};
 expect(vars.variables.length).toBeLessThanOrEqual(100);
 // A running process cannot be inspected.
 adapter.state=()=>'RUNNING';
 await expect(registry.inspect(session.sessionId,'acct-1','stackTrace',{},signal())).rejects.toThrowError(/paused/i);
});

it('launch controls and evaluate are effectful commands, separated from inspect',async()=>{
 const adapter=new FakeDebug();
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 let admissions=0;
 const counted=()=>{admissions++;};
 await registry.effect(session.sessionId,'acct-1','continue',{},signal(),counted);
 expect(adapter.effects).toContain('continue');
 await registry.effect(session.sessionId,'acct-1','next',{},signal(),counted);
 await registry.effect(session.sessionId,'acct-1','evaluate',{expression:'1+1'},signal(),counted);
 expect(adapter.effects).toContain('evaluate');
 expect(admissions).toBe(3);
 // Oversized expressions are rejected rather than passed through.
 await expect(registry.effect(session.sessionId,'acct-1','evaluate',{expression:'x'.repeat(5000)},signal())).rejects.toThrowError(/bound/i);
});

it('a denied current admission causes zero adapter effects',async()=>{
 const adapter=new FakeDebug();
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 const denied=()=>{throw new HarnessError('APPROVAL_REQUIRED','The current effect admission was denied.');};
 await expect(registry.effect(session.sessionId,'acct-1','continue',{},signal(),denied)).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 expect(adapter.effects).toEqual([]);
});

it('sessions are owner-scoped and revoke terminates owned resources',async()=>{
 const adapter=new FakeDebug();
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 expect(registry.get(session.sessionId,'acct-2')).toBeNull();
 await expect(registry.inspect(session.sessionId,'acct-2','stackTrace',{},signal())).rejects.toThrowError(HarnessError);
 const revoked=await registry.revoke('acct-1',signal());
 expect(revoked.terminated).toBe(1);
 expect(adapter.terminated).toBe(1);
 expect(registry.get(session.sessionId,'acct-1')).toBeNull();
});

it('a failed launch terminates its adapter and leaves no unreachable session',async()=>{
 const adapter=new FakeDebug();
 adapter.launch=async()=>{adapter.launched++;throw new Error('The backend refused to start the debuggee');};
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 await expect(registry.launch({owner:'acct-1',recipe,signal:signal()})).rejects.toThrowError(/refused to start/i);
 // The caller never learns the session id, so the launcher must release the
 // partially started adapter itself instead of leaving an orphan behind.
 expect(adapter.terminated).toBe(1);
 expect(await registry.revoke('acct-1',signal())).toEqual({terminated:0,failed:0});
});

it('keeps a launch whose cleanup failed reachable for revocation',async()=>{
 const adapter=new FakeDebug();
 adapter.launch=async()=>{throw new Error('The backend refused to start the debuggee');};
 const confirmed=adapter.terminate.bind(adapter);let attempts=0;
 adapter.terminate=async()=>{if(++attempts===1)throw new Error('Termination was not confirmed');return confirmed();};
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 await expect(registry.launch({owner:'acct-1',recipe,signal:signal()})).rejects.toThrowError(/refused to start/i);
 // The launch error still surfaces, but an unconfirmed cleanup must stay
 // addressable so revocation can retry it.
 expect(attempts).toBe(1);
 expect(await registry.revoke('acct-1',signal())).toEqual({terminated:1,failed:0});
 expect(adapter.terminated).toBe(1);
});

it('re-validates the backend platform proof on every effectful command',async()=>{
 const adapter=new FakeDebug();
 const approved=backend('ok');
 const registry=new DebugRegistry([approved],'ok',()=>adapter);
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 await registry.effect(session.sessionId,'acct-1','next',{},signal(),admit);
 expect(adapter.effects).toContain('next');
 // The backend's proof is revoked mid-session: further effects are denied,
 // they do not ride the stale launch admission.
 approved.proof={...approved.proof!,status:'FAIL'};
 await expect(registry.effect(session.sessionId,'acct-1','continue',{},signal())).rejects.toThrowError(/proven platform admission|CAPABILITY/i);
 expect(adapter.effects).not.toContain('continue');
});

it('inspect requires a paused process, not a stopped one',async()=>{
 const adapter=new FakeDebug();
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 adapter.state=()=>'STOPPED';
 await expect(registry.inspect(session.sessionId,'acct-1','stackTrace',{},signal())).rejects.toThrowError(/paused/i);
});

it('bounds threads and scopes like frames and variables',async()=>{
 const adapter=new FakeDebug();
 adapter.inspect=(async(command:string)=>{
  if(command==='threads')return{threads:Array.from({length:150},(_,i)=>({id:i}))};
  if(command==='scopes')return{scopes:Array.from({length:150},(_,i)=>({name:`s${i}`}))};
  return{};}) as typeof adapter.inspect;
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 const threads=await registry.inspect(session.sessionId,'acct-1','threads',{},signal()) as {threads:unknown[]};
 expect(threads.threads.length).toBe(100);
 const scopes=await registry.inspect(session.sessionId,'acct-1','scopes',{},signal()) as {scopes:unknown[]};
 expect(scopes.scopes.length).toBe(100);
});

it('dispose retains a session whose teardown was not confirmed',async()=>{
 const adapter=new FakeDebug();
 adapter.terminate=async()=>{throw new Error('Termination was not confirmed');};
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 await registry.dispose(signal());
 // The possibly-still-running process stays addressable and truthful.
 expect(registry.get(session.sessionId,'acct-1')?.state).toBe('UNKNOWN');
 expect(await registry.revoke('acct-1',signal())).toEqual({terminated:0,failed:1});
 expect(registry.get(session.sessionId,'acct-1')?.state).toBe('UNKNOWN');
});

// Issue #2023 T02 boundary freeze: active desired-contract regressions for
// the T03 core contract repair.
it('effectful commands after launch require a fresh effect admission, not only launch ownership',async()=>{
 const adapter=new FakeDebug();
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 // No per-effect approval/admission is supplied: the boundary requires an
 // explicit APPROVAL_REQUIRED denial and zero adapter effects.
 await expect(registry.effect(session.sessionId,'acct-1','continue',{},signal())).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});
 expect(adapter.effects).toEqual([]);
});

it('bounded Unicode variable values never expose a split surrogate pair',async()=>{
 const adapter=new FakeDebug();
 adapter.vars=[{name:'unicode-\u{1f600}',value:'a'.repeat(4095)+'\u{1f600}',variablesReference:0}];
 const registry=new DebugRegistry([backend('ok')],'ok',()=>adapter);
 const session=await registry.launch({owner:'acct-1',recipe,signal:signal()});
 const result=await registry.inspect(session.sessionId,'acct-1','variables',{},signal()) as {variables:{value:string}[]};
 expect(result.variables[0]!.value.length).toBeLessThanOrEqual(4096);
 // A bounded string must remain valid Unicode scalar text. Truncating between
 // UTF-16 surrogates would silently corrupt the value instead of bounding it.
 expect(result.variables[0]!.value).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
});
