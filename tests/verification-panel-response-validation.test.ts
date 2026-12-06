import {expect, it} from 'vitest';
import {verificationPanelResponseSchema} from '../packages/contracts/verification-panel.ts';

const sha256='a'.repeat(64);
const details={
 argv:['test'],cwdIdentity:'cwd',codeDigest:sha256,dependencyDigest:sha256,recipeDigest:sha256,environmentId:'env',
 startedAt:'2026-01-01T00:00:00Z',endedAt:'2026-01-01T00:00:01Z',exitCode:0,observationKind:'process',detail:null,visual:null,
};
const row={
 requirement:'req-1',checkId:'check-1',check:'test',phase:'TEST',sourceRevision:'aaaaaaaaaaaa',outcome:'PASS',freshness:'CURRENT',verifier:'execution-1',
 evidence:['artifact-1'],missing:[],details,
};
const canonical={
 seq:7,
 verification:{
  workflow:{
   ownerKey:'owner',executionId:'execution-1',recipeId:'recipe-1',qa:false,canRerun:true,canStartRepair:true,unavailableReason:null,
   suggestedBudget:{tokens:1000,ms:1000},
   repair:{planId:'plan-1',revision:1,attempts:0,maxAttempts:3,state:'READY',remainingTokens:1000,reservedTokens:0,remainingMs:1000,deadline:'2026-01-01T00:10:00Z',stopped:null,stopDetail:null,unavailableReason:null,canContinue:true,canStop:false},
  },
  label:'VERIFIED',staleBanner:false,
  summary:{verified:1,failed:0,unverified:0,blocked:0,missing:[]},
  rows:[row],
  findings:{rows:[{findingId:'finding-1',path:'src/app.ts',line:1,blobRevision:'b'.repeat(12),sourceState:'CURRENT',authorizedScope:'local test target',observation:'observed',impact:'impact',status:'OPEN',reproductionRecorded:false,evidenceQuality:'ADVISORY',updatedAt:'2026-01-01T00:00:00Z'}],omitted:0},
  securityFindings:{items:[{version:1,findingId:'finding-1',source:{path:'src/app.ts',blobSha:'b'.repeat(40),line:1},authorizedScope:'local test target',observation:'observed',impact:'impact',status:'OPEN',reproduction:null,evidenceQuality:'EXECUTED',freshness:'CURRENT',scopeAuthority:'HOST_RECORDED',executionId:'execution-1',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'}],truncated:false,invalid:0},
 },
};

const copy=()=>JSON.parse(JSON.stringify(canonical));
const accept=(value:unknown)=>expect(verificationPanelResponseSchema.safeParse(value).success).toBe(true);
const reject=(value:unknown)=>expect(verificationPanelResponseSchema.safeParse(value).success).toBe(false);

it('accepts the canonical bounded verification response envelope',()=>accept(copy()));

it('accepts a canonical unnamed cleanup row',()=>{
 const cleanup=copy();
 cleanup.verification.rows.push({...row,checkId:'cleanup-1',check:'',phase:'TEARDOWN',details:{...details,argv:[],observationKind:'cleanup'}});
 accept(cleanup);
});

it('rejects foreign envelope and model fields',()=>{
 const foreignEnvelope=copy() as Record<string,unknown>; foreignEnvelope.foreign=true; reject(foreignEnvelope);
 const foreignModel=copy(); (foreignModel.verification as Record<string,unknown>).foreign=true; reject(foreignModel);
});

it('rejects malformed envelope sequence and missing verification model',()=>{
 const negative=copy(); negative.seq=-1; reject(negative);
 const missing=copy() as Record<string,unknown>; delete missing.verification; reject(missing);
});

it('rejects malformed row evidence and foreign row fields',()=>{
 const foreign=copy(); (foreign.verification.rows[0] as Record<string,unknown>).foreign=true; reject(foreign);
 const freshness=copy(); freshness.verification.rows[0].freshness='FRESH'; reject(freshness);
 const outcome=copy(); outcome.verification.rows[0].outcome='PASSED'; reject(outcome);
 const evidence=copy(); evidence.verification.rows[0].evidence=['']; reject(evidence);
});

it('rejects malformed workflow and nested detail fields',()=>{
 const workflow=copy(); (workflow.verification.workflow as Record<string,unknown>).foreign=true; reject(workflow);
 const visual=copy(); visual.verification.rows[0].details.visual={checklistItemId:'item',actionTraceId:'trace',origin:'https://example.test',viewport:{width:0,height:600},assertion:'assert',observed:'observed',screenshotDigest:null}; reject(visual);
 const detail=copy(); (detail.verification.rows[0].details as Record<string,unknown>).foreign=true; reject(detail);
});

it('rejects malformed findings and security finding evidence',()=>{
 const finding=copy(); finding.verification.findings.rows[0].blobRevision='B'.repeat(12); reject(finding);
 const foreignFinding=copy(); (foreignFinding.verification.findings.rows[0] as Record<string,unknown>).foreign=true; reject(foreignFinding);
 const security=copy(); security.verification.securityFindings.items[0].evidenceQuality='HOST'; reject(security);
 const foreignSecurity=copy(); (foreignSecurity.verification.securityFindings.items[0] as Record<string,unknown>).foreign=true; reject(foreignSecurity);
});

it('accepts a bounded page with an explicit row omission count',()=>{
 const bounded=copy();
 bounded.verification.rowsOmitted=1;
 accept(bounded);
});

it('rejects unbounded response collections',()=>{
 const rows=copy(); rows.verification.rows=Array.from({length:8193},()=>({...row})); reject(rows);
 const findings=copy(); findings.verification.findings.rows=Array.from({length:51},()=>({...findings.verification.findings.rows[0]})); reject(findings);
});
