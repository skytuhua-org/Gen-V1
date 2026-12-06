import {generateKeyPairSync,sign,randomUUID,type KeyObject} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {DEFAULT_APPROVAL_ROLE_KEY_IDS,checkApprovalCurrentness,watchApprovalCurrentness,approvalConfigurationSha256,approvalKeyId,approvalSignedBytes,canonicalJson,hostBindingSha256,parseCanonicalJson,unavailableApprovalVerifierDeps,verifyWindowsAppContainerApproval,type ApprovalAnchorKey,type ApprovalRole,type ApprovalVerifierDeps,type ApprovalVerifierInput} from '../packages/core/windows-appcontainer-approval-verifier.ts';

// SYNTHETIC keys generated per test run. Nothing here is an organisational
// approval, a real trust anchor or a real signer.
function synthKey(role:ApprovalRole,keyId:string=DEFAULT_APPROVAL_ROLE_KEY_IDS[role]){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const publicKeyHex=Buffer.from(publicKey.export({format:'jwk'}).x!,'base64url').toString('hex');
  return{privateKey,anchor:{keyId,role,publicKeyHex} satisfies ApprovalAnchorKey};
}
const h=(c:string)=>c.repeat(64);
const BINDING=hostBindingSha256('S-1-5-21-1-2-3','S-1-5-21-1-2-3-1001');
const EXPECTED:ApprovalVerifierInput={evidenceSha256:h('1'),launcherSha256:h('2'),launcherSourceBlobSha:'3'.repeat(40),backendSourceBlobSha:'4'.repeat(40),proofScriptBlobSha:'5'.repeat(40),osRelease:'10.0.20348',workerEntrySha256:h('6'),nodeSha256:h('7'),configurationSha256:approvalConfigurationSha256({version:1,approved:true,approvalRecord:{ignored:true}})};
const NOW=new Date('2026-12-02T12:00:00Z');
function statement(over:Record<string,unknown>={}){
  return{schemaVersion:1,supersessionEpoch:1,statementKind:'M03_APPCONTAINER_APPROVAL',backendId:'windows-appcontainer-v1',...EXPECTED,hostBinding:BINDING,securityReviewRef:'synthetic-review',operatorSourceLockRef:'synthetic-lock',notBefore:'2026-12-01T00:00:00Z',notAfter:'2026-12-15T00:00:00Z',statementId:randomUUID(),...over};
}
function fixture(){
  const review=synthKey('securityReview'),lock=synthKey('operatorSourceLock');
  const ledger=new Map<string,string>();
  const deps:ApprovalVerifierDeps={
    readTrustAnchor:()=>({status:'AVAILABLE',keys:[review.anchor,lock.anchor],revokedStatementIds:[],revokedKeyIds:[],minimumEpoch:1}),
    inspectHostToken:()=>({status:'UNPRIVILEGED'}),hostBinding:()=>BINDING,now:()=>NOW,
    recordStatement:(id,binding,config)=>{const key=`${binding}|${config}`,prior=ledger.get(id);if(prior!==undefined&&prior!==key)return{status:'REPLAY'};ledger.set(id,key);return{status:'ACCEPTED'};},
  };
  const signWith=(role:ApprovalRole,text:string,key:KeyObject)=>sign(null,approvalSignedBytes(role,text),key).toString('base64');
  const record=(body:unknown=statement(),keys:{securityReview?:ReturnType<typeof synthKey>;operatorSourceLock?:ReturnType<typeof synthKey>}={},text=canonicalJson(body))=>{
    const r=keys.securityReview??review,o=keys.operatorSourceLock??lock;
    return{statement:text,signatures:{securityReview:{keyId:r.anchor.keyId,signature:signWith('securityReview',text,r.privateKey)},operatorSourceLock:{keyId:o.anchor.keyId,signature:signWith('operatorSourceLock',text,o.privateKey)}}};
  };
  return{review,lock,deps,record,signWith};
}
const failure=(result:ReturnType<typeof verifyWindowsAppContainerApproval>)=>result.ok?'OK':result.failure;

describe('RFC 8785 canonical JSON',()=>{
  it('sorts keys by UTF-16 code units and emits no whitespace',()=>{
    expect(canonicalJson({b:1,a:[true,null,'x'],'\u20ac':0,'\ud83d\ude00':1,A:{z:'',y:-5}})).toBe('{"A":{"y":-5,"z":""},"a":[true,null,"x"],"b":1,"\u20ac":0,"\ud83d\ude00":1}');
    expect(canonicalJson(String.fromCharCode(1))).toBe('"'+String.fromCharCode(92)+'u0001"');
    expect(canonicalJson(String.fromCharCode(0x2028))).toBe(`"${String.fromCharCode(0x2028)}"`);
    expect(canonicalJson('a"b\\c')).toBe('"a\\"b\\\\c"');
  });
  it('rejects floats, unsafe integers and non-plain values',()=>{
    for(const bad of [1.5,2**53,Number.NaN,Infinity,new Date(0),undefined,()=>0])expect(()=>canonicalJson(bad)).toThrow();
  });
  it('rejects isolated UTF-16 surrogates in values and member names, including escaped input',()=>{
    for(const unit of [0xd800,0xdbff,0xdc00,0xdfff]){
      const bad=String.fromCharCode(unit);
      for(const value of [bad,{[bad]:1},{nested:[bad]}])expect(()=>canonicalJson(value)).toThrow();
      for(const value of [{a:bad},{[bad]:1}])expect(parseCanonicalJson(Buffer.from(JSON.stringify(value))).ok).toBe(false);
    }
    const paired=String.fromCodePoint(0x1f600);
    expect(parseCanonicalJson(Buffer.from(canonicalJson({[paired]:paired})))).toEqual({ok:true,value:{[paired]:paired}});
  });
  it('accepts only byte-identical canonical input',()=>{
    expect(parseCanonicalJson(Buffer.from('{"a":1,"b":[2]}'))).toEqual({ok:true,value:{a:1,b:[2]}});
    for(const text of ['{"b":1,"a":2}','{"a": 1}','{"a":1,"a":1}','{"a":1e0}','{"a":"'+String.fromCharCode(92)+'u0061"}','\ufeff{"a":1}','{"a":1}\n'])expect(parseCanonicalJson(Buffer.from(text)).ok).toBe(false);
    expect(parseCanonicalJson(Buffer.from([0x7b,0x22,0xff,0x22,0x3a,0x31,0x7d])).ok).toBe(false);
  });
});

describe('windows-appcontainer-v1 approval verifier (synthetic keys only)',()=>{
  it('never succeeds with the default dependencies: no HKLM anchor, token check, host binding or ledger exists',()=>{
    const f=fixture();
    expect(failure(verifyWindowsAppContainerApproval(f.record(),EXPECTED))).toBe('HOST_TOKEN_UNKNOWN');
    expect(failure(verifyWindowsAppContainerApproval(f.record(),EXPECTED,{...unavailableApprovalVerifierDeps,inspectHostToken:()=>({status:'UNPRIVILEGED'})}))).toBe('HOST_BINDING_UNAVAILABLE');
    expect(failure(verifyWindowsAppContainerApproval(f.record(),EXPECTED,{...unavailableApprovalVerifierDeps,inspectHostToken:()=>({status:'UNPRIVILEGED'}),hostBinding:()=>BINDING}))).toBe('TRUST_ANCHOR_UNAVAILABLE');
    expect(verifyWindowsAppContainerApproval(f.record(),EXPECTED,{...f.deps,recordStatement:unavailableApprovalVerifierDeps.recordStatement})).toMatchObject({ok:true,audit:'UNRECORDED'});
    expect(verifyWindowsAppContainerApproval(f.record(),EXPECTED,{...f.deps,recordStatement:undefined})).toMatchObject({ok:true,audit:'UNRECORDED'});
  });
  it('verifies two distinct role signatures over one canonical statement bound to recomputed values',()=>{
    const f=fixture();
    expect(verifyWindowsAppContainerApproval(f.record(),EXPECTED,f.deps)).toMatchObject({ok:true});
  });
  it('refuses a privileged host token before reading anything else',()=>{
    const f=fixture();
    let anchorRead=false;
    const deps={...f.deps,inspectHostToken:()=>({status:'PRIVILEGED' as const,reason:'elevated'}),readTrustAnchor:()=>{anchorRead=true;return f.deps.readTrustAnchor();}};
    expect(failure(verifyWindowsAppContainerApproval(f.record(),EXPECTED,deps))).toBe('HOST_TOKEN_PRIVILEGED');
    expect(anchorRead).toBe(false);
  });
  it('rejects every mutated bound field, including hostBinding',()=>{
    const f=fixture();
    for(const field of Object.keys(EXPECTED) as (keyof ApprovalVerifierInput)[]){
      const value=EXPECTED[field],mutated=field==='osRelease'?'10.0.22631':field==='workerEntrySha256'||field==='nodeSha256'?null:typeof value==='string'?value.replace(/./,c=>c==='0'?'1':'0'):value;
      expect(failure(verifyWindowsAppContainerApproval(f.record(statement({[field]:mutated})),EXPECTED,f.deps)),field).toBe('BINDING_MISMATCH');
      expect(failure(verifyWindowsAppContainerApproval(f.record(),{...EXPECTED,[field]:mutated},f.deps)),field).toBe('BINDING_MISMATCH');
    }
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement({hostBinding:hostBindingSha256('S-1-5-21-9','S-1-5-21-9-1001')})),EXPECTED,f.deps))).toBe('BINDING_MISMATCH');
  });
  it('enforces the validity window and its 30-day maximum',()=>{
    const f=fixture();
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement({notBefore:'2026-12-03T00:00:00Z',notAfter:'2026-12-10T00:00:00Z'})),EXPECTED,f.deps))).toBe('NOT_YET_VALID');
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement({notBefore:'2026-11-20T00:00:00Z',notAfter:'2026-12-01T00:00:00Z'})),EXPECTED,f.deps))).toBe('EXPIRED');
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement({notBefore:'2026-11-01T00:00:00Z',notAfter:'2026-12-31T00:00:00Z'})),EXPECTED,f.deps))).toBe('VALIDITY_TOO_LONG');
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement({notBefore:'2026-12-15T00:00:00Z',notAfter:'2026-12-01T00:00:00Z'})),EXPECTED,f.deps))).toBe('VALIDITY_TOO_LONG');
  });
  it('fails closed on an invalid or unavailable clock before consulting the ledger',()=>{
    const f=fixture();
    let ledgerCalls=0;
    const deps={...f.deps,recordStatement:()=>{ledgerCalls++;return {status:'ACCEPTED' as const};}};
    const expired=f.record(statement({notBefore:'2026-11-20T00:00:00Z',notAfter:'2026-12-01T00:00:00Z'}));
    const future=f.record(statement({notBefore:'2026-12-03T00:00:00Z',notAfter:'2026-12-10T00:00:00Z'}));
    for(const record of [expired,future,f.record()]){
      expect(failure(verifyWindowsAppContainerApproval(record,EXPECTED,{...deps,now:()=>new Date(NaN)}))).toBe('CLOCK_UNAVAILABLE');
      expect(failure(verifyWindowsAppContainerApproval(record,EXPECTED,{...deps,now:()=>{throw new Error('clock unavailable');}}))).toBe('CLOCK_UNAVAILABLE');
    }
    expect(ledgerCalls).toBe(0);
  });
  it('rejects a signed statement containing an isolated surrogate before consulting the ledger',()=>{
    const f=fixture(),body=statement({securityReviewRef:String.fromCharCode(0xd800)});
    const text=JSON.stringify(Object.fromEntries(Object.entries(body).sort(([a],[b])=>a<b?-1:a>b?1:0)));
    let ledgerCalls=0;
    expect(failure(verifyWindowsAppContainerApproval(f.record(body,{},text),EXPECTED,{...f.deps,recordStatement:()=>{ledgerCalls++;return {status:'ACCEPTED' as const};}}))).toBe('STATEMENT_NONCANONICAL');
    expect(ledgerCalls).toBe(0);
  });
  it('honours statement and key revocation from the anchor',()=>{
    const f=fixture(),body=statement(),anchor=f.deps.readTrustAnchor();
    if(anchor.status!=='AVAILABLE')throw new Error('fixture');
    expect(failure(verifyWindowsAppContainerApproval(f.record(body),EXPECTED,{...f.deps,readTrustAnchor:()=>({...anchor,revokedStatementIds:[body.statementId as string]})}))).toBe('REVOKED');
    expect(failure(verifyWindowsAppContainerApproval(f.record(),EXPECTED,{...f.deps,readTrustAnchor:()=>({...anchor,revokedKeyIds:[f.lock.anchor.keyId]})}))).toBe('REVOKED');
  });
  it('separates roles: configured ids, same key, swapped roles, cross-role signatures and aliased anchors all fail',()=>{
    const f=fixture(),anchor=f.deps.readTrustAnchor();
    if(anchor.status!=='AVAILABLE')throw new Error('fixture');
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement(),{operatorSourceLock:f.review}),EXPECTED,f.deps))).toBe('SAME_KEY_BOTH_ROLES');
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement(),{securityReview:f.lock,operatorSourceLock:f.review}),EXPECTED,f.deps))).toBe('KEY_ID_NOT_CONFIGURED');
    const misregistered={...anchor,keys:[{...f.review.anchor,role:'operatorSourceLock' as const},f.lock.anchor]};
    expect(failure(verifyWindowsAppContainerApproval(f.record(),EXPECTED,{...f.deps,readTrustAnchor:()=>misregistered}))).toBe('ROLE_MISMATCH');
    const text=canonicalJson(statement()),good=f.record(undefined,{},text);
    const crossRole={...good,signatures:{...good.signatures,operatorSourceLock:{keyId:f.lock.anchor.keyId,signature:f.signWith('securityReview',text,f.lock.privateKey)}}};
    expect(failure(verifyWindowsAppContainerApproval(crossRole,EXPECTED,f.deps))).toBe('SIGNATURE_INVALID');
    const duplicateId={...anchor,keys:[...anchor.keys,{...synthKey('operatorSourceLock').anchor,keyId:f.review.anchor.keyId}]};
    expect(failure(verifyWindowsAppContainerApproval(good,EXPECTED,{...f.deps,readTrustAnchor:()=>duplicateId}))).toBe('TRUST_ANCHOR_INVALID');
    const aliased={...anchor,keys:[...anchor.keys,{...f.review.anchor,keyId:'security-review-v2'}]};
    expect(failure(verifyWindowsAppContainerApproval(good,EXPECTED,{...f.deps,readTrustAnchor:()=>aliased}))).toBe('TRUST_ANCHOR_INVALID');
    const impostor=synthKey('securityReview');
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement(),{securityReview:impostor}),EXPECTED,f.deps))).toBe('SIGNATURE_INVALID');
    expect(failure(verifyWindowsAppContainerApproval(good,EXPECTED,{...f.deps,readTrustAnchor:()=>({...anchor,keys:[f.lock.anchor]})}))).toBe('KEY_UNKNOWN');
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement(),{securityReview:synthKey('securityReview','other-review')}),EXPECTED,f.deps))).toBe('KEY_ID_NOT_CONFIGURED');
    const custom={securityReview:'review-2027',operatorSourceLock:'lock-2027'};
    const r2=synthKey('securityReview',custom.securityReview),l2=synthKey('operatorSourceLock',custom.operatorSourceLock);
    const customDeps={...f.deps,readTrustAnchor:()=>({...anchor,keys:[r2.anchor,l2.anchor]})};
    expect(verifyWindowsAppContainerApproval(f.record(statement(),{securityReview:r2,operatorSourceLock:l2}),EXPECTED,customDeps,custom)).toMatchObject({ok:true});
    expect(failure(verifyWindowsAppContainerApproval(good,EXPECTED,f.deps,{securityReview:'same',operatorSourceLock:'same'}))).toBe('KEY_ID_NOT_CONFIGURED');
  });
  it('revokes a key by id or by public-key fingerprint',()=>{
    const f=fixture(),anchor=f.deps.readTrustAnchor();
    if(anchor.status!=='AVAILABLE')throw new Error('fixture');
    expect(failure(verifyWindowsAppContainerApproval(f.record(),EXPECTED,{...f.deps,readTrustAnchor:()=>({...anchor,revokedKeyIds:[approvalKeyId(f.review.anchor.publicKeyHex)]})}))).toBe('REVOKED');
  });
  it('rejects tampered, non-canonical, unknown-field and malformed records',()=>{
    const f=fixture(),body=statement(),good=f.record(body);
    const tampered={...good,statement:canonicalJson({...body,securityReviewRef:'other'})};
    expect(failure(verifyWindowsAppContainerApproval(tampered,EXPECTED,f.deps))).toBe('SIGNATURE_INVALID');
    expect(failure(verifyWindowsAppContainerApproval(f.record(body,{},JSON.stringify(body,null,1)),EXPECTED,f.deps))).toBe('STATEMENT_NONCANONICAL');
    const text=canonicalJson(body),duplicated='{"backendId":"windows-appcontainer-v1",'+text.slice(1);
    expect(failure(verifyWindowsAppContainerApproval(f.record(body,{},duplicated),EXPECTED,f.deps))).toBe('STATEMENT_NONCANONICAL');
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement({extra:1})),EXPECTED,f.deps))).toBe('STATEMENT_INVALID');
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement({backendId:'windows-docker-container-v1'})),EXPECTED,f.deps))).toBe('STATEMENT_INVALID');
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement({notAfter:'2026-12-15'})),EXPECTED,f.deps))).toBe('STATEMENT_INVALID');
    expect(failure(verifyWindowsAppContainerApproval({...good,extra:true},EXPECTED,f.deps))).toBe('RECORD_INVALID');
    expect(failure(verifyWindowsAppContainerApproval({...good,signatures:{securityReview:good.signatures.securityReview}},EXPECTED,f.deps))).toBe('RECORD_INVALID');
    expect(failure(verifyWindowsAppContainerApproval({...good,signatures:{...good.signatures,securityReview:{...good.signatures.securityReview,signature:'AAAA'}}},EXPECTED,f.deps))).toBe('RECORD_INVALID');
  });
  it('consults the ledger only after full verification and rejects replay under another binding or config',()=>{
    const f=fixture(),body=statement(),record=f.record(body);
    let calls=0;const counted={...f.deps,recordStatement:(...args:Parameters<NonNullable<ApprovalVerifierDeps['recordStatement']>>)=>{calls++;return f.deps.recordStatement!(...args);}};
    expect(failure(verifyWindowsAppContainerApproval(f.record(statement({osRelease:'x'})),EXPECTED,counted))).toBe('BINDING_MISMATCH');
    expect(calls).toBe(0);
    expect(verifyWindowsAppContainerApproval(record,EXPECTED,counted)).toMatchObject({ok:true});
    expect(verifyWindowsAppContainerApproval(record,EXPECTED,counted)).toMatchObject({ok:true});
    const otherConfig=approvalConfigurationSha256({version:1,approved:true,stagingRoot:'D:/other'});
    expect(failure(verifyWindowsAppContainerApproval(f.record({...body,configurationSha256:otherConfig}),{...EXPECTED,configurationSha256:otherConfig},counted))).toBe('REPLAY');
  });
  it('digests the operator config canonically without its approvalRecord',()=>{
    expect(approvalConfigurationSha256({b:1,a:2,approvalRecord:{x:1}})).toBe(approvalConfigurationSha256({a:2,b:1}));
    expect(approvalConfigurationSha256({a:2,b:1})).not.toBe(approvalConfigurationSha256({a:2,b:2}));
  });
});

describe('live approval currentness (synthetic anchor)',()=>{
  function accepted(){
    const f=fixture(),result=verifyWindowsAppContainerApproval(f.record(),EXPECTED,f.deps);
    if(!result.ok)throw new Error(result.detail);
    const anchor=f.deps.readTrustAnchor();if(anchor.status!=='AVAILABLE')throw new Error('fixture');
    return{f,anchor,current:result.currentness};
  }
  const manual=()=>{let tick=()=>{};let cancelled=0;return{schedule:(t:()=>void)=>{tick=t;return{cancel:()=>{cancelled++;}};},tick:()=>tick(),cancelled:()=>cancelled};};
  it('stays CURRENT while nothing changes and reports both role keys',()=>{
    const {f,anchor,current}=accepted();
    expect(current.keys.map(k=>k.role)).toEqual(['securityReview','operatorSourceLock']);
    expect(checkApprovalCurrentness(current,anchor,f.deps.now())).toEqual({state:'CURRENT'});
  });
  it('lapses on statement revocation, key revocation by id or fingerprint, key removal, rotation and expiry',()=>{
    const {f,anchor,current}=accepted(),now=f.deps.now(),k=current.keys[0]!;
    expect(checkApprovalCurrentness(current,{...anchor,revokedStatementIds:[current.statementId]},now).state).toBe('REVOKED');
    expect(checkApprovalCurrentness(current,{...anchor,revokedKeyIds:[k.keyId]},now).state).toBe('REVOKED');
    expect(checkApprovalCurrentness(current,{...anchor,revokedKeyIds:[approvalKeyId(k.publicKeyHex)]},now).state).toBe('REVOKED');
    expect(checkApprovalCurrentness(current,{...anchor,keys:anchor.keys.filter(x=>x.keyId!==k.keyId)},now).state).toBe('REVOKED');
    expect(checkApprovalCurrentness(current,{...anchor,keys:anchor.keys.map(x=>x.keyId===k.keyId?{...x,publicKeyHex:'00'.repeat(32)}:x)},now).state).toBe('REVOKED');
    expect(checkApprovalCurrentness(current,anchor,new Date(Date.parse(current.notAfter)+1)).state).toBe('REVOKED');
    expect(checkApprovalCurrentness(current,{status:'UNAVAILABLE',reason:'gone'},now)).toEqual({state:'UNKNOWN',reason:'gone'});
  });
  it('watcher latches the first lapse, calls onLapse once and stops polling',()=>{
    const {f,anchor,current}=accepted(),s=manual(),lapses:unknown[]=[];let a=anchor as typeof anchor;
    const w=watchApprovalCurrentness(current,{readTrustAnchor:()=>a,now:f.deps.now},x=>lapses.push(x),{schedule:s.schedule});
    s.tick();expect(w.state).toEqual({state:'CURRENT'});
    a={...anchor,revokedStatementIds:[current.statementId]};s.tick();a=anchor;s.tick();
    expect(w.state.state).toBe('REVOKED');expect(lapses).toHaveLength(1);expect(s.cancelled()).toBe(1);
  });
  it('watcher reports UNKNOWN when the reader throws, even if onLapse throws',()=>{
    const {f,current}=accepted(),s=manual();let calls=0;
    const w=watchApprovalCurrentness(current,{readTrustAnchor:()=>{throw new Error('registry gone');},now:f.deps.now},()=>{calls++;throw new Error('owner failed');},{schedule:s.schedule});
    expect(w.check()).toMatchObject({state:'UNKNOWN'});s.tick();expect(calls).toBe(1);
  });
});

describe('supersession epoch (design r3 rollback floor)',()=>{
  it('rejects statements below the HKLM minimum epoch and an invalid floor',()=>{
    const f=fixture(),anchor=f.deps.readTrustAnchor();if(anchor.status!=='AVAILABLE')throw new Error('fixture');
    expect(failure(verifyWindowsAppContainerApproval(f.record(),EXPECTED,{...f.deps,readTrustAnchor:()=>({...anchor,minimumEpoch:2})}))).toBe('SUPERSEDED');
    expect(failure(verifyWindowsAppContainerApproval(f.record(),EXPECTED,{...f.deps,readTrustAnchor:()=>({...anchor,minimumEpoch:0})}))).toBe('TRUST_ANCHOR_INVALID');
    expect(verifyWindowsAppContainerApproval(f.record(statement({supersessionEpoch:2})),EXPECTED,{...f.deps,readTrustAnchor:()=>({...anchor,minimumEpoch:2})})).toMatchObject({ok:true,audit:'RECORDED'});
  });
  it('lapses currentness when the floor rises',()=>{
    const f=fixture(),r=verifyWindowsAppContainerApproval(f.record(),EXPECTED,f.deps),anchor=f.deps.readTrustAnchor();
    if(!r.ok||anchor.status!=='AVAILABLE')throw new Error('fixture');
    expect(checkApprovalCurrentness(r.currentness,{...anchor,minimumEpoch:2},f.deps.now()).state).toBe('REVOKED');
  });
});
