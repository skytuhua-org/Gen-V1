import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, win32} from 'node:path';
import {describe,expect,it} from 'vitest';
import {FILE_READ_MASK,REGISTRY_READ_MASK,createWindowsApprovalLedger,createWindowsApprovalVerifierDeps,evaluateHostToken,evaluateTrustAnchorSnapshot,ledgerEntryProblem,parseCsvLine,readWindowsTrustAnchor,securedObjectProblem,type SecuredObject,type TrustAnchorSnapshot} from '../packages/core/windows-appcontainer-approval-host.ts';
import {unavailableApprovalVerifierDeps} from '../packages/core/windows-appcontainer-approval-verifier.ts';

// Synthetic ACL snapshots only; nothing here provisions or represents a real trust anchor.
const SY='S-1-5-18',BA='S-1-5-32-544',AU='S-1-5-11',USER='S-1-5-21-1-2-3-1001',OR='S-1-3-4',CO='S-1-3-0';
const ace=(sid:string,rights:number,o:{inheritOnly?:boolean;objectInherit?:boolean;allow?:boolean}={})=>({sid,rights,allow:o.allow??true,inheritOnly:o.inheritOnly??false,objectInherit:o.objectInherit??false});
const key=(path:string,extra:SecuredObject['entries']=[],owner=SY):SecuredObject=>({path,exists:true,ownerSid:owner,protected:false,reparsePoint:false,entries:[ace(SY,0xf003f),ace(BA,0xf003f),ace(AU,0x20019),ace(AU,-2147483648,{inheritOnly:true,objectInherit:true}),...extra]});
const PK='ab'.repeat(32),PK2='cd'.repeat(32);
function snapshot(over:Partial<TrustAnchorSnapshot>={}):TrustAnchorSnapshot{
  return{objects:['Policies','Gen','M03','Keys','Revocations','Keys/security-review-v1','Keys/operator-source-lock-v1'].map(p=>key(p)),
    keys:[{id:'security-review-v1',role:'securityReview',roleKind:'String',publicKey:PK,publicKeyKind:'String'},{id:'operator-source-lock-v1',role:'operatorSourceLock',roleKind:'String',publicKey:PK2,publicKeyKind:'String'}],
    revocations:{statementIds:[],statementIdsKind:'MultiString',keyIds:[],keyIdsKind:'MultiString'},...over};
}

describe('HKLM trust-anchor policy evaluation',()=>{
  it('accepts an administrator-owned anchor with read-only non-admin access',()=>{
    expect(evaluateTrustAnchorSnapshot(snapshot())).toMatchObject({status:'AVAILABLE',keys:[{keyId:'security-review-v1',role:'securityReview'},{keyId:'operator-source-lock-v1',role:'operatorSourceLock'}]});
  });
  it('rejects a user-owned key, a non-admin writer, a missing key and a reparse point',()=>{
    const bad=(o:SecuredObject)=>evaluateTrustAnchorSnapshot(snapshot({objects:[...snapshot().objects,o]})).status;
    expect(bad(key('x',[],USER))).toBe('UNAVAILABLE');
    expect(bad(key('x',[ace(USER,0x2)]))).toBe('UNAVAILABLE');
    expect(bad(key('x',[ace('S-1-5-32-545',0x4,{inheritOnly:true})]))).toBe('UNAVAILABLE');
    expect(bad(key('x',[ace(AU,0x40000)]))).toBe('UNAVAILABLE');
    expect(bad({path:'x',exists:false})).toBe('UNAVAILABLE');
    expect(bad({...key('x'),reparsePoint:true})).toBe('UNAVAILABLE');
    expect(bad(key('x',[ace(USER,0xf003f,{allow:false})]))).toBe('AVAILABLE');
    expect(bad(key('x',[ace(CO,0x10000000,{inheritOnly:true})]))).toBe('AVAILABLE');
  });
  it('requires exact value kinds, valid ids and keys, and an explicit revocation key',()=>{
    const k=snapshot().keys;
    expect(evaluateTrustAnchorSnapshot(snapshot({keys:[{...k[0]!,roleKind:'ExpandString'},k[1]!]})).status).toBe('UNAVAILABLE');
    expect(evaluateTrustAnchorSnapshot(snapshot({keys:[{...k[0]!,publicKey:PK.toUpperCase()},k[1]!]})).status).toBe('UNAVAILABLE');
    expect(evaluateTrustAnchorSnapshot(snapshot({keys:[{...k[0]!,role:'admin'},k[1]!]})).status).toBe('UNAVAILABLE');
    expect(evaluateTrustAnchorSnapshot(snapshot({keys:[{...k[0]!,id:'Security Review'},k[1]!]})).status).toBe('UNAVAILABLE');
    expect(evaluateTrustAnchorSnapshot(snapshot({keys:[]})).status).toBe('UNAVAILABLE');
    expect(evaluateTrustAnchorSnapshot(snapshot({revocations:null})).status).toBe('UNAVAILABLE');
    expect(evaluateTrustAnchorSnapshot(snapshot({revocations:{statementIds:['nope'],statementIdsKind:'MultiString',keyIds:[],keyIdsKind:'MultiString'}})).status).toBe('UNAVAILABLE');
    expect(evaluateTrustAnchorSnapshot(snapshot({revocations:{statementIds:[],statementIdsKind:'String',keyIds:[],keyIdsKind:'MultiString'}})).status).toBe('UNAVAILABLE');
    expect(evaluateTrustAnchorSnapshot(snapshot({revocations:{statementIds:['00000000-0000-4000-8000-000000000000'],statementIdsKind:'MultiString',keyIds:['security-review-v1','e'.repeat(64)],keyIdsKind:'MultiString'}}))).toMatchObject({status:'AVAILABLE',revokedKeyIds:['security-review-v1','e'.repeat(64)]});
  });
});

describe('privileged host-token refusal',()=>{
  const g=(sid:string,attributes='Mandatory group, Enabled by default, Enabled group')=>({sid,attributes});
  const medium=[g('S-1-1-0'),g('S-1-5-32-545'),g('S-1-16-8192','')];
  it('passes only a Medium token with no administrator group',()=>{
    expect(evaluateHostToken(USER,medium)).toEqual({status:'UNPRIVILEGED'});
  });
  it('refuses deny-only Administrators, admin-account, domain-admin, SYSTEM and High/System integrity',()=>{
    expect(evaluateHostToken(USER,[...medium,g(BA,'Group used for deny only')]).status).toBe('PRIVILEGED');
    expect(evaluateHostToken(USER,[...medium,g('S-1-5-114','Group used for deny only')]).status).toBe('PRIVILEGED');
    expect(evaluateHostToken(USER,[...medium,g('S-1-5-21-1-2-3-512','Group used for deny only')]).status).toBe('PRIVILEGED');
    expect(evaluateHostToken(SY,medium).status).toBe('PRIVILEGED');
    expect(evaluateHostToken(USER,[g('S-1-5-32-545'),g('S-1-16-12288','')]).status).toBe('PRIVILEGED');
    expect(evaluateHostToken(USER,[g('S-1-5-32-545'),g('S-1-16-16384','')]).status).toBe('PRIVILEGED');
  });
  it('holds UNKNOWN when integrity or user is unreadable or not Medium',()=>{
    expect(evaluateHostToken(USER,[g('S-1-5-32-545')]).status).toBe('UNKNOWN');
    expect(evaluateHostToken(USER,[g('S-1-16-4096','')]).status).toBe('UNKNOWN');
    expect(evaluateHostToken('',medium).status).toBe('UNKNOWN');
  });
  it('parses whoami CSV fields',()=>{
    expect(parseCsvLine(String.raw`"A ""quoted"" name","Alias","S-1-5-32-545","Mandatory group, Enabled group"`)).toEqual(['A "quoted" name',"Alias","S-1-5-32-545","Mandatory group, Enabled group"]);
  });
});

describe('ledger entry policy evaluation',()=>{
  const dir=(extra:SecuredObject['entries']=[]):SecuredObject=>({path:'ledger',exists:true,ownerSid:BA,protected:true,reparsePoint:false,entries:[ace(SY,0x1f01ff,{objectInherit:true}),ace(BA,0x1f01ff,{objectInherit:true}),ace(AU,0x1200a9|0x2),ace(AU,0x120089,{inheritOnly:true,objectInherit:true}),...extra]});
  it('allows add-file only on the ledger directory itself',()=>{
    expect(securedObjectProblem(dir(),FILE_READ_MASK,0x2,false)).toBeNull();
    expect(securedObjectProblem(dir([ace(AU,0x40)]),FILE_READ_MASK,0x2,false)).toMatch(/beyond read/);
    expect(securedObjectProblem(dir([ace(AU,0x2,{inheritOnly:true,objectInherit:true})]),FILE_READ_MASK,0x2,false)).toMatch(/beyond read/);
    expect(securedObjectProblem(dir([ace(CO,0x10000000,{inheritOnly:true,objectInherit:true})]),FILE_READ_MASK,0x2,false)).toMatch(/CREATOR OWNER/);
    expect(securedObjectProblem(dir(),REGISTRY_READ_MASK)).toMatch(/beyond read/);
  });
  it('accepts only a locked entry',()=>{
    const locked:SecuredObject={path:'e',exists:true,ownerSid:USER,protected:true,reparsePoint:false,entries:[ace(SY,0x1f01ff),ace(BA,0x1f01ff),ace(AU,0x120089),ace(OR,0x120089)]};
    expect(ledgerEntryProblem(locked)).toBeNull();
    expect(ledgerEntryProblem({...locked,protected:false})).toMatch(/protected/);
    expect(ledgerEntryProblem({...locked,entries:locked.entries!.filter(e=>e.sid!==OR)})).toMatch(/OWNER RIGHTS/);
    expect(ledgerEntryProblem({...locked,entries:[...locked.entries!,ace(USER,0x1f01ff)]})).toMatch(/beyond read/);
  });
  it('refuses everything off Windows',()=>{
    expect(createWindowsApprovalVerifierDeps({platform:'linux'})).toBe(unavailableApprovalVerifierDeps);
  });
});

describe.runIf(process.platform==='win32')('native Windows ledger and anchor (synthetic directory, no real policy)',()=>{
  const icacls=(...args:string[])=>{const r=spawnSync('icacls.exe',args,{encoding:'utf8'});if(r.status!==0)throw new Error(r.stdout+r.stderr);};
  function provision(ledgerExtra:string[]=[]){
    const root=mkdtempSync(join(tmpdir(),'gen-ledger-')),gen=join(root,'Gen'),m03=join(gen,'M03'),ledger=join(m03,'approval-ledger');
    spawnSync('cmd.exe',['/d','/c','mkdir',ledger]);
    for(const d of [gen,m03,ledger]){icacls(d,'/setowner','*S-1-5-32-544');icacls(d,'/inheritance:r','/grant:r','*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F','*S-1-5-11:(RX)');}
    icacls(ledger,'/grant','*S-1-5-11:(RX,WD)','*S-1-5-11:(OI)(IO)(R)',...ledgerExtra);
    return {root,ledger};
  }
  const ID='00000000-0000-4000-8000-000000000001',ID2='00000000-0000-4000-8000-000000000002',B='1'.repeat(64),C='2'.repeat(64);
  it('records once, is idempotent for the same binding and reports replay for a different one',()=>{
    const {root,ledger}=provision();
    try{
      const record=createWindowsApprovalLedger(ledger);
      expect(record(ID,B,C)).toEqual({status:'ACCEPTED'});
      expect(record(ID,B,C)).toEqual({status:'ACCEPTED'});
      expect(record(ID,B,'3'.repeat(64))).toEqual({status:'REPLAY'});
      expect(record(ID,'4'.repeat(64),C)).toEqual({status:'REPLAY'});
    }finally{rmSync(root,{recursive:true,force:true});}
  },60_000);
  it('fails closed on an unlocked planted entry, a hard link and a user-writable directory',()=>{
    const {root,ledger}=provision();
    try{
      writeFileSync(win32.join(ledger,`${ID}.json`),'{}');
      expect(createWindowsApprovalLedger(ledger)(ID,B,C).status).toBe('UNAVAILABLE');
      const outside=join(root,'outside.json');writeFileSync(outside,'{}');
      spawnSync('cmd.exe',['/d','/c','mklink','/h',win32.join(ledger,`${ID2}.json`),outside]);
      expect(createWindowsApprovalLedger(ledger)(ID2,B,C).status).toBe('UNAVAILABLE');
    }finally{rmSync(root,{recursive:true,force:true});}
    const open=provision(['*S-1-5-11:(OI)(CI)M']);
    try{expect(createWindowsApprovalLedger(open.ledger)(ID,B,C)).toMatchObject({status:'UNAVAILABLE',reason:expect.stringMatching(/directory policy/)});}
    finally{rmSync(open.root,{recursive:true,force:true});}
  },60_000);
  it('reports the absent HKLM trust anchor as unavailable',()=>{
    expect(readWindowsTrustAnchor().status).toBe('UNAVAILABLE');
  },60_000);
});
