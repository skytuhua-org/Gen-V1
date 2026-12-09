import {describe,it,expect} from 'vitest';
import {SecretReferenceLedger,buildChildEnvironment,createSecretRedactor} from '../packages/core/secret-references';
import {secretRefV1Schema,type SecretRefV1} from '../packages/contracts/execution-profile';
import {hostFlagEnabled,HOST_FLAG_REGISTRY,HOST_FLAG_NAMES,type RegisteredHostFlag} from '../packages/core/host-flags';
import {HarnessError} from '../packages/contracts/index.ts';
import {preferencesSchema} from '../packages/contracts/preferences';
import {EnvironmentSettings} from '../packages/core/environment-settings.ts';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const EXEC_SHA='a'.repeat(64);
const processRef=(over:Partial<SecretRefV1>={}):SecretRefV1=>secretRefV1Schema.parse({version:1,refId:'api-token',purpose:'call the example api',owner:'account-1',destination:{kind:'process-env',executableSha256:EXEC_SHA,envName:'API_TOKEN'},...over});
const httpRef=(over:Partial<SecretRefV1>={}):SecretRefV1=>secretRefV1Schema.parse({version:1,refId:'http-key',purpose:'authorize example origin',owner:'account-1',destination:{kind:'http-header',origin:'https://api.example.com',header:'Authorization'},...over});

describe('secret reference custody',()=>{
 it('exposes only opaque id, purpose, owner and permitted destination',()=>{
  const ledger=new SecretReferenceLedger();
  ledger.register(processRef(),()=>'SUPER_SECRET_VALUE_9f27');
  const listing=ledger.list();
  expect(listing).toHaveLength(1);
  expect(listing[0]).toMatchObject({refId:'api-token',purpose:'call the example api',owner:'account-1'});
  expect(JSON.stringify(listing)).not.toContain('SUPER_SECRET_VALUE_9f27');
  expect(JSON.stringify(listing)).not.toContain('resolver');
  expect(Object.keys(listing[0]!)).not.toContain('value');
 });

 it('resolves only inside the authorized executor after exact-destination approval',async()=>{
  const ledger=new SecretReferenceLedger();
  ledger.register(processRef(),async()=>'SUPER_SECRET_VALUE_9f27');
  const destination=processRef().destination;
  await expect(ledger.resolve('api-token',destination)).rejects.toThrow(/approval|denied/i);
  expect(()=>ledger.approve('api-token',{kind:'process-env',executableSha256:'f'.repeat(64),envName:'API_TOKEN'})).toThrow(/destination|denied/i);
  expect(()=>ledger.approve('api-token',{kind:'http-header',origin:'https://api.example.com',header:'Authorization'})).toThrow(/destination|denied/i);
  const approval=ledger.approve('api-token',destination,{actor:'operator'});
  const resolved=await ledger.resolve('api-token',destination,approval);
  expect(resolved.env).toEqual({API_TOKEN:'SUPER_SECRET_VALUE_9f27'});
  await expect(ledger.resolve('api-token',destination,approval)).rejects.toThrow(/approval|used|consumed/i);
 });

 it('http destination yields headers for the exact origin only',async()=>{
  const ledger=new SecretReferenceLedger();
  ledger.register(httpRef(),()=>'Bearer SECRETHTTP_77');
  const approval=ledger.approve('http-key',httpRef().destination);
  const resolved=await ledger.resolve('http-key',httpRef().destination,approval);
  expect(resolved.headers).toEqual({Authorization:'Bearer SECRETHTTP_77'});
  expect(resolved.env).toBeUndefined();
 });

 it('revocation blocks the correct reference without invalidating unrelated ones',async()=>{
  const ledger=new SecretReferenceLedger();
  ledger.register(processRef(),()=>'ONE_SECRET_111');
  ledger.register(processRef({refId:'other-token',destination:{kind:'process-env',executableSha256:'c'.repeat(64),envName:'OTHER_TOKEN'}}),()=>'TWO_SECRET_222');
  ledger.revoke('api-token');
  expect(()=>ledger.approve('api-token',processRef().destination)).toThrow(/revoked/i);
  const other=ledger.list().find(r=>r.refId==='other-token')!;
  expect(other.revoked).toBe(false);
  const approval=ledger.approve('other-token',other.destination);
  const resolved=await ledger.resolve('other-token',other.destination,approval);
  expect(resolved.env).toEqual({OTHER_TOKEN:'TWO_SECRET_222'});
 });

 it('expired approvals cannot resolve',async()=>{
  let time=1_000;
  const ledger=new SecretReferenceLedger(()=>time);
  ledger.register(processRef(),()=>'EXPIRED_SECRET_333');
  const approval=ledger.approve('api-token',processRef().destination,{ttlMs:50});
  time+=100;
  await expect(ledger.resolve('api-token',processRef().destination,approval)).rejects.toThrow(/expired|approval/i);
 });

 it('revocation while the resolver is pending prevents delivery',async()=>{
  let finish!:(value:string)=>void;
  const ledger=new SecretReferenceLedger();
  ledger.register(processRef(),()=>new Promise<string>(resolve=>{finish=resolve;}));
  const approval=ledger.approve('api-token',processRef().destination);
  const pending=ledger.resolve('api-token',processRef().destination,approval);
  ledger.revoke('api-token');
  finish('REVOKED_SECRET_333');
  await expect(pending).rejects.toThrow(/revoked/i);
  await expect(ledger.resolve('api-token',processRef().destination,approval)).rejects.toThrow(/revoked/i);
 });

 it('expiry while the resolver is pending prevents delivery and keeps approval consumed',async()=>{
  let time=1_000;
  let finish!:(value:string)=>void;
  const ledger=new SecretReferenceLedger(()=>time);
  ledger.register(processRef(),()=>new Promise<string>(resolve=>{finish=resolve;}));
  const approval=ledger.approve('api-token',processRef().destination,{ttlMs:50});
  const pending=ledger.resolve('api-token',processRef().destination,approval);
  time+=50;
  finish('EXPIRED_SECRET_444');
  await expect(pending).rejects.toThrow(/expired/i);
  await expect(ledger.resolve('api-token',processRef().destination,approval)).rejects.toThrow(/approval/i);
 });
});

 it('children start from an explicit environment allowlist, never a process.env copy',()=>{
  const base:Record<string,string|undefined>={PATH:'/usr/bin',HOME:'/home/u',AWS_SECRET_ACCESS_KEY:'host-wide',NPM_TOKEN:'host-wide-2',EMPTY:undefined};
  const env=buildChildEnvironment(base,['PATH','HOME'],[{name:'API_TOKEN',value:'INJECTED_1'}]);
  expect(env).toEqual({PATH:'/usr/bin',HOME:'/home/u',API_TOKEN:'INJECTED_1'});
  expect(env).not.toHaveProperty('AWS_SECRET_ACCESS_KEY');
  expect(env).not.toHaveProperty('NPM_TOKEN');
  expect(env).not.toHaveProperty('EMPTY');
  expect(Object.keys(env).sort()).toEqual(['API_TOKEN','HOME','PATH']);
 });

 it('keeps special environment names as data rather than object prototypes',()=>{
  const protoKey='__proto__';
  const base:Record<string,string|undefined>=Object.assign(Object.create(null),{[protoKey]:'base-proto'});
  const env=buildChildEnvironment(base,[protoKey],[{name:'constructor',value:'injected-constructor'}]);
  expect(Object.getPrototypeOf(env)).toBeNull();
  expect(Object.hasOwn(env,protoKey)).toBe(true);
  expect(env[protoKey]).toBe('base-proto');
  expect(env['constructor']).toBe('injected-constructor');
 });

describe('structured secret redaction',()=>{
 const TOKEN='sk-live-9f27ab31cd';
 it('redacts known token fields before logs or model output',()=>{
  const redactor=createSecretRedactor([TOKEN]);
  const {text,redactions}=redactor.redact(`{"api_key":"${TOKEN}","note":"ok"}`);
  expect(text).not.toContain(TOKEN);expect(text).toContain('[REDACTED]');expect(redactions).toBe(1);
 });
 it('matches across ANSI escape splits and multiline values',()=>{
  const ansi=createSecretRedactor([TOKEN]);
  const split=`prefix sk-\u001b[31mlive\u001b[0m-9f27ab31cd suffix`;
  expect(ansi.redact(split).text).not.toContain('9f27ab31cd');
  const multi=createSecretRedactor(['first-line\nsecond-line-secret']);
  const out=multi.redact('before first-line\nsecond-line-secret after');
  expect(out.text).not.toContain('second-line-secret');
 });
 it('covers JSON-escaped, percent-encoded and base64-encoded forms of known values',()=>{
  const tricky='token"with\\slash';
  const redactor=createSecretRedactor([tricky]);
  expect(redactor.redact(`value=${JSON.stringify(tricky).slice(1,-1)}`).text).not.toContain('with');
  const encoded=createSecretRedactor([TOKEN]);
  expect(encoded.redact(`data=${encodeURIComponent(TOKEN)}`).text).not.toContain(encodeURIComponent(TOKEN));
  expect(encoded.redact(`data=${Buffer.from(TOKEN,'utf8').toString('base64')}`).text).not.toContain(Buffer.from(TOKEN,'utf8').toString('base64'));
 });
 it('covers unicode-escaped JSON and unpadded base64 forms of known values',()=>{
  const secret='unicode-é😀\n-secret';
  const redactor=createSecretRedactor([secret]);
  const escaped='unicode-\\u00E9\\uD83D\\uDE00\\u000A-secret';
  expect(redactor.redact(`prefix "${escaped}" suffix`).text).toBe('prefix "[REDACTED]" suffix');
  const mixed='unicode-\\u00e9😀\\u000a-secret';
  expect(redactor.redact(`prefix "${mixed}" suffix`).text).toBe('prefix "[REDACTED]" suffix');
  const padded=Buffer.from('padding-secret','utf8').toString('base64');
  expect(padded.endsWith('=')).toBe(true);
  expect(createSecretRedactor(['padding-secret']).redact(`data=${padded.replace(/=+$/,'')}`).text).toBe('data=[REDACTED]');
 });

 it('matches arbitrary mixtures of literal and unicode-escaped ASCII characters',()=>{
  const secret='ascii-secret-value',redactor=createSecretRedactor([secret]);
  for(const encoded of ['\\u0061scii-secret-value','\\u0061\\u0073\\u0063ii-secret-value','ascii-s\\u0065cret-valu\\u0065']){
   expect(redactor.redact(`prefix ${encoded} suffix`).text).toBe('prefix [REDACTED] suffix');
   expect(redactor.redact(`{"token":"${encoded}"}`).text).toBe('{"token":"[REDACTED]"}');
  }
  expect(redactor.redact('prefix \\U0061scii-secret-value suffix').redactions).toBe(0);
  expect(redactor.redact('prefix \\\\u0061scii-secret-value suffix').redactions).toBe(0);
 });

 it('matches valid simple JSON escapes for special characters in known values',()=>{
  const secret='complex'+'"'+'\\'+'/'+'\n'+'-secret';
  const encoded='complex'+'\\u0022'+'\\u005c'+'\\/'+'\\n'+'-secret';
  expect(createSecretRedactor([secret]).redact(`prefix "${encoded}" suffix`).text).toBe('prefix "[REDACTED]" suffix');
 });
 it('matches wrapped base64 with LF or CRLF lines and no required trailing newline',()=>{
  const secret='wrap-secret-'.repeat(8),base64=Buffer.from(secret,'utf8').toString('base64');
  expect(base64).toHaveLength(128);
  const redactor=createSecretRedactor([secret]);
  for(const width of [64,76]){
   const lines=[base64.slice(0,width),base64.slice(width)];
   for(const lineBreak of ['\n','\r\n'])for(const trailing of ['',lineBreak]){
    const input=`prefix ${lines.join(lineBreak)}${trailing} suffix`;
    expect(redactor.redact(input).text).toBe('prefix [REDACTED] suffix');
   }
  }
 });
 it('does not treat a separator newline after unwrapped short base64 as part of the secret',()=>{
  const secret='ghp_fixture/only+synthetic=20261117',base64=Buffer.from(secret,'utf8').toString('base64');
  expect(base64.length).toBeLessThan(64);
  expect(createSecretRedactor([secret]).redact(`Public prefix\n${base64}\nPublic suffix`).text).toBe('Public prefix\n[REDACTED]\nPublic suffix');
 });
 it('declared secret field names redact structured values even when the value is unknown',()=>{
  const redactor=createSecretRedactor([], {fields:['api_key','access_token']});
  const {text}=redactor.redact('{"api_key":"unknown-but-sensitive","other":"visible"}');
  expect(text).not.toContain('unknown-but-sensitive');expect(text).toContain('visible');
 });
 it('does not claim universal redaction and ignores low-entropy inputs',()=>{
  const redactor=createSecretRedactor(['abc']); // below minimum tracked length
  const {text,redactions}=redactor.redact('abc appears but is not a tracked secret');
  expect(redactions).toBe(0);expect(text).toContain('abc');
  const scoped=createSecretRedactor([TOKEN]);
  expect(scoped.redact('a different unknown secret VALUE-999 passes through').text).toContain('VALUE-999');
 });
});

describe('host-owned security flags',()=>{
 it('registers exactly the seven finite keys, all default false',()=>{
  expect(HOST_FLAG_NAMES.sort()).toEqual(['coding.debuggerV1','coding.intelligenceV1','coding.renameV1','security.executionProfilesV1','security.projectTrustV1','security.secretRefsV1','verification.workflowV1']);
  for(const name of HOST_FLAG_NAMES){expect(HOST_FLAG_REGISTRY[name].default).toBe(false);expect(hostFlagEnabled(name,{})).toBe(false);}
  expect(hostFlagEnabled('security.projectTrustV1',{HARNESS_FLAG_SECURITY_PROJECT_TRUST_V1:'1'})).toBe(true);
  expect(hostFlagEnabled('security.projectTrustV1',{HARNESS_FLAG_SECURITY_PROJECT_TRUST_V1:'true'})).toBe(true);
  expect(hostFlagEnabled('security.projectTrustV1',{HARNESS_FLAG_SECURITY_PROJECT_TRUST_V1:'yes'})).toBe(false);
 });
 it('rejects unknown, inherited and malformed runtime keys before any environment access',()=>{
  const invalid:unknown[]=['security.unregisteredV1','toString','constructor','__proto__','','Security.projectTrustV1',' security.projectTrustV1 ',null,undefined,123,true,[],{},'private-marker-fixture'];
  for(const name of invalid){
   for(const values of [{},{HARNESS_FLAG_SECURITY_UNREGISTERED_V1:'true',HARNESS_FLAG_SECURITY_PROJECT_TRUST_V1:'true'}]){
    let reads=0;
    const env=new Proxy<Record<string,string|undefined>>(values,{get(target,key){reads++;return Reflect.get(target,key);}});
    let error:unknown;
    try{hostFlagEnabled(name as RegisteredHostFlag,env);}catch(caught){error=caught;}
    expect(error).toBeInstanceOf(HarnessError);
    expect(error).toMatchObject({code:'UNKNOWN_CAPABILITY_FLAG',message:'Unknown host capability flag.'});
    expect(reads).toBe(0);
   }
  }
 });
 it('preserves exact enablement values for every registered key',()=>{
  const envNames:Record<RegisteredHostFlag,string>={
   'security.projectTrustV1':'HARNESS_FLAG_SECURITY_PROJECT_TRUST_V1',
   'security.secretRefsV1':'HARNESS_FLAG_SECURITY_SECRET_REFS_V1',
   'security.executionProfilesV1':'HARNESS_FLAG_SECURITY_EXECUTION_PROFILES_V1',
   'verification.workflowV1':'HARNESS_FLAG_VERIFICATION_WORKFLOW_V1',
   'coding.intelligenceV1':'HARNESS_FLAG_CODING_INTELLIGENCE_V1',
   'coding.renameV1':'HARNESS_FLAG_CODING_RENAME_V1',
   'coding.debuggerV1':'HARNESS_FLAG_CODING_DEBUGGER_V1',
  };
  for(const name of HOST_FLAG_NAMES){
   for(const value of [undefined,'1','true','0','false','yes','TRUE',' true ']){
    expect(hostFlagEnabled(name,{[envNames[name]]:value})).toBe(value==='1'||value==='true');
   }
  }
 });
 it('is not reachable through strict UI preferences or agent/plugin writable settings',()=>{
  for(const name of HOST_FLAG_NAMES){
   expect(preferencesSchema.safeParse({[name]:true}).success).toBe(false);
  }
 });
});

describe('environment secret storage migration',()=>{
 const codec={
  protect:async(value:string)=>Buffer.from('encrypted:'+value).toString('base64'),
  unprotect:async(value:string)=>{
   const decoded=Buffer.from(value,'base64').toString();
   if(!decoded.startsWith('encrypted:'))throw new HarnessError('SECRET_STORAGE_UNAVAILABLE','Protected secret storage is unavailable.');
   return decoded.slice('encrypted:'.length);
  },
 };
 const writeEntries=async(root:string,stored:string)=>{
  await mkdir(join(root,'environment'),{recursive:true});
  await writeFile(join(root,'environment','values.json'),JSON.stringify({version:1,revision:0,entries:[{scope:'device',name:'EXAMPLE_API_KEY',secret:true,stored,updatedAt:'2026-01-01T00:00:00.000Z'}]}),'utf8');
 };
 it('re-protects a legacy plaintext entry before resolving it',async()=>{
  const root=await mkdtemp(join(tmpdir(),'gen-secret-migration-'));
  try{
   await writeEntries(root,'legacy-plaintext-secret');
   const settings=new EnvironmentSettings(root,codec);
   await expect(settings.resolve('project-a')).resolves.toEqual({EXAMPLE_API_KEY:'legacy-plaintext-secret'});
   const stored=await readFile(join(root,'environment','values.json'),'utf8');
   expect(stored).not.toContain('legacy-plaintext-secret');
   expect(stored).toContain('protected:v1:');
  }finally{await rm(root,{recursive:true,force:true});}
 });
 it('corrupted protected blobs fail closed and are never treated as plaintext',async()=>{
  const root=await mkdtemp(join(tmpdir(),'gen-secret-migration-'));
  try{
   const corrupted='A'.repeat(88);
   await writeEntries(root,corrupted);
   const settings=new EnvironmentSettings(root,codec);
   await expect(settings.resolve('project-a')).rejects.toMatchObject({code:'SECRET_STORAGE_UNAVAILABLE'});
   const stored=await readFile(join(root,'environment','values.json'),'utf8');
   expect(stored).toContain(corrupted);
   expect(stored).not.toContain('protected:v1:');
  }finally{await rm(root,{recursive:true,force:true});}
 });
});
