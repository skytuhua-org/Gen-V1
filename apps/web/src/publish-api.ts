import type {z} from 'zod';
import {getJson,postJson} from './api.ts';
import {publishDraftV1Schema,publishOperationV1Schema,publishRequestV1Schema,type PublishDraftV1,type PublishOperationV1} from '../../../packages/contracts/workspace-publish.ts';

const malformed=(what:string)=>new Error('The '+what+' response was malformed.');
const parseWith=<T>(schema:z.ZodType<T>,what:string)=>(value:unknown):T=>{
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw malformed(what);
 return parsed.data;
};

const draftUrl=(projectId:string,threadId:string)=>`/api/projects/${encodeURIComponent(projectId)}/publish/draft?threadId=${encodeURIComponent(threadId)}`;
const operationUrl=(projectId:string)=>`/api/projects/${encodeURIComponent(projectId)}/publish`;

export async function loadPublishDraft(projectId:string,threadId:string,signal?:AbortSignal):Promise<PublishDraftV1>{
 return getJson<unknown>(draftUrl(projectId,threadId),signal).then(parseWith(publishDraftV1Schema,'publish draft'));
}

export async function readPublishOperation(projectId:string,threadId:string,signal?:AbortSignal):Promise<PublishOperationV1|null>{
 const body=await getJson<unknown>(operationUrl(projectId)+'?threadId='+encodeURIComponent(threadId),signal);
 if(body===null)return null;
 const parsed=publishOperationV1Schema.safeParse(body);
 if(!parsed.success)throw malformed('publish operation');
 return parsed.data;
}

export async function inspectPublishOperation(projectId:string,threadId:string):Promise<PublishOperationV1|null>{
 const response=await authenticated(()=>fetch(operationUrl(projectId)+'/inspect',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify({threadId})}));
 const body=await read<unknown>(response);
 if(body===null)return null;
 const parsed=publishOperationV1Schema.safeParse(body);
 if(!parsed.success)throw malformed('publish inspection');
 return parsed.data;
}

type PublishRequest=z.infer<typeof publishRequestV1Schema>;

export async function executePublish(projectId:string,request:PublishRequest):Promise<PublishOperationV1>{
 publishRequestV1Schema.parse(request);
 return postJson<unknown>(operationUrl(projectId),request).then(parseWith(publishOperationV1Schema,'publish operation'));
}
