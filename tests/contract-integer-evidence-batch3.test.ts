import {describe,expect,it} from 'vitest';
import {wakeupTriggerSchema} from '../packages/contracts/background-work.ts';
import {databaseCellSchema,databaseQueryResultV1Schema,databaseSchemaV1Schema} from '../packages/contracts/database.ts';
import {operationProjectTrustDecisionSchema,operationProjectTrustStatusSchema,operationProjectTrustTargetSchema} from '../packages/contracts/operation-project-trust.ts';
import {searchMatchSchema} from '../packages/contracts/project-search.ts';
import {toolOwnerSchema} from '../packages/contracts/tool-effects.ts';
import {projectContextSchema,projectPullRequestListResponseSchema,workspaceStateSchema} from '../packages/contracts/workspace.ts';

const unsafe=Number.MAX_SAFE_INTEGER+1;
const safe=Number.MAX_SAFE_INTEGER;
const hash='a'.repeat(64);

const databaseResult={version:1 as const,engine:'sqlite' as const,connectionLabel:'local',sqlSha256:hash,columns:[],rows:[],rowCount:0,truncated:false,elapsedMs:0,executedAt:'2026-12-08T00:00:00Z'};
const databaseColumn={name:'id',type:'integer',nullable:false,primaryKey:true};
const databaseSchema={version:1 as const,engine:'postgres' as const,truncated:false,digest:hash,schemas:[{name:'public',objects:[{kind:'table' as const,name:'example',approxRows:1,columns:[databaseColumn],foreignKeys:[],indexes:[]}]}]};
const trustTarget={threadId:'thread-1',operationId:'operation-1',operationRevision:1};
const trustOwner={threadId:'thread-1',runId:null,epoch:0,projectId:null,workspaceId:null,accountBinding:null};
const trustCurrent={trustId:'trust-1',revision:1,decision:'trusted' as const};
const workspaceCanvas={version:1 as const,id:'canvas-1',name:'Canvas',preset:'workspace' as const,viewport:{x:0,y:0,zoom:1},panels:[],filter:'active' as const,projectIds:[]};
const workspaceState={version:1 as const,revision:0,canvases:[workspaceCanvas],activeCanvasId:'canvas-1',disabledKinds:[],integrations:{},profiles:[]};
const projectSummary={id:'project-1',name:'Project',authority:{kind:'local' as const},createdAt:'2026-12-08T00:00:00Z'};
const projectContext={
 project:projectSummary,machineName:'machine',editor:{available:false,label:'editor'},branch:'main',head:null,
 changes:{added:0,removed:0,files:0},lineage:[],scripts:[],lineageTruncated:0,scriptsTruncated:0,
 capabilities:{git:true,terminal:true,pullRequests:true},
};
const pullRequests={repo:'owner/repo',items:[{number:1,title:'pull request',url:'https://github.com/owner/repo/pull/1',state:'OPEN' as const}]};

describe('contract integer evidence batch 3',()=>{
 it('keeps previously bounded runtime evidence exact at the safe-integer boundary',()=>{
  expect(wakeupTriggerSchema.safeParse({kind:'AT_UTC',dueAtMs:safe}).success).toBe(true);
  expect(wakeupTriggerSchema.safeParse({kind:'AT_UTC',dueAtMs:unsafe}).success).toBe(false);
  expect(wakeupTriggerSchema.safeParse({kind:'AT_UTC',dueAtMs:-safe}).success).toBe(true);
  expect(wakeupTriggerSchema.safeParse({kind:'AT_UTC',dueAtMs:-unsafe}).success).toBe(false);
  expect(toolOwnerSchema.safeParse({threadId:'thread',runId:null,epoch:safe,projectId:null,workspaceId:null,accountBinding:null}).success).toBe(true);
  expect(toolOwnerSchema.safeParse({threadId:'thread',runId:null,epoch:unsafe,projectId:null,workspaceId:null,accountBinding:null}).success).toBe(false);
  const match={path:'src/index.ts',kind:'text' as const,line:safe,column:1,preview:'hit',sha256:hash};
  expect(searchMatchSchema.safeParse(match).success).toBe(true);
  expect(searchMatchSchema.safeParse({...match,line:unsafe}).success).toBe(false);
 });

 it('rejects imprecise database byte, row, and elapsed counters while preserving exact values',()=>{
  const bytes={kind:'bytes' as const,length:safe,sha256:hash,previewHex:'00'};
  const truncated={kind:'truncated' as const,preview:'x',length:safe};
  expect(databaseCellSchema.safeParse(bytes).success).toBe(true);
  expect(databaseCellSchema.safeParse({...bytes,length:unsafe}).success).toBe(false);
  expect(databaseCellSchema.safeParse({...bytes,length:-1}).success).toBe(false);
  expect(databaseCellSchema.safeParse(truncated).success).toBe(true);
  expect(databaseCellSchema.safeParse({...truncated,length:unsafe}).success).toBe(false);
  expect(databaseQueryResultV1Schema.safeParse({...databaseResult,rowCount:safe,elapsedMs:safe}).success).toBe(true);
  expect(databaseQueryResultV1Schema.safeParse({...databaseResult,rowCount:unsafe}).success).toBe(false);
  expect(databaseQueryResultV1Schema.safeParse({...databaseResult,elapsedMs:unsafe}).success).toBe(false);
  expect(databaseQueryResultV1Schema.safeParse({...databaseResult,rowCount:-1}).success).toBe(false);
  expect(databaseCellSchema.safeParse({...bytes,sha256:'not-a-digest'}).success).toBe(false);
  expect(databaseCellSchema.safeParse({...bytes,previewHex:'0'}).success).toBe(false);
  expect(databaseCellSchema.safeParse({...bytes,previewHex:'zz'}).success).toBe(false);
  expect(databaseQueryResultV1Schema.safeParse({...databaseResult,sqlSha256:'A'.repeat(64)}).success).toBe(false);
  expect(databaseSchemaV1Schema.safeParse(databaseSchema).success).toBe(true);
  expect(databaseSchemaV1Schema.safeParse({...databaseSchema,digest:'not-a-digest'}).success).toBe(false);
  const object={...databaseSchema.schemas[0].objects[0],approxRows:safe};
  expect(databaseSchemaV1Schema.safeParse({...databaseSchema,schemas:[{...databaseSchema.schemas[0],objects:[object]}]}).success).toBe(true);
  for(const approxRows of [unsafe,-1,Infinity,NaN])expect(databaseSchemaV1Schema.safeParse({...databaseSchema,schemas:[{...databaseSchema.schemas[0],objects:[{...object,approxRows}]}]}).success).toBe(false);
 });

 it('rejects imprecise operation trust revision and epoch evidence',()=>{
  expect(operationProjectTrustTargetSchema.safeParse({...trustTarget,operationRevision:safe}).success).toBe(true);
  expect(operationProjectTrustTargetSchema.safeParse({...trustTarget,operationRevision:unsafe}).success).toBe(false);
  expect(operationProjectTrustDecisionSchema.safeParse({...trustTarget,reviewId:'review-1',expectedTrustRevision:safe,decision:'declined'}).success).toBe(true);
  expect(operationProjectTrustDecisionSchema.safeParse({...trustTarget,reviewId:'review-1',expectedTrustRevision:unsafe,decision:'declined'}).success).toBe(false);
  const status={...trustTarget,version:1 as const,enabled:true as const,owner:{...trustOwner,epoch:safe},current:trustCurrent};
  expect(operationProjectTrustStatusSchema.safeParse(status).success).toBe(true);
  expect(operationProjectTrustStatusSchema.safeParse({...status,owner:{...trustOwner,epoch:unsafe}}).success).toBe(false);
  expect(operationProjectTrustStatusSchema.safeParse({...status,current:{...trustCurrent,revision:unsafe}}).success).toBe(false);
 });

 it('rejects imprecise workspace revision, truncation, and pull-request number evidence',()=>{
  expect(workspaceStateSchema.safeParse({...workspaceState,revision:safe}).success).toBe(true);
  expect(workspaceStateSchema.safeParse({...workspaceState,revision:unsafe}).success).toBe(false);
  expect(projectContextSchema.safeParse({...projectContext,lineageTruncated:safe,scriptsTruncated:safe}).success).toBe(true);
  expect(projectContextSchema.safeParse({...projectContext,lineageTruncated:unsafe}).success).toBe(false);
  expect(projectContextSchema.safeParse({...projectContext,scriptsTruncated:unsafe}).success).toBe(false);
  expect(projectPullRequestListResponseSchema.safeParse({repo:'owner/repo',items:[{...pullRequests.items[0],number:safe,url:`https://github.com/owner/repo/pull/${safe}`}]}).success).toBe(true);
  expect(projectPullRequestListResponseSchema.safeParse({repo:'owner/repo',items:[{...pullRequests.items[0],number:unsafe,url:'https://github.com/owner/repo/pull/9007199254740992'}]}).success).toBe(false);
 });
});
