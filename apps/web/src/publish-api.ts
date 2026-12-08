import type {z} from 'zod';
import {authenticated,csrfToken,read} from './api.ts';
import {publishDraftV1Schema,publishOperationV1Schema,publishRequestV1Schema,type PublishDraftV1,type PublishOperationV1} from '../../../packages/contracts/workspace-publish.ts';

const malformed=(what:string)=>new Error('The '+what+' response was malformed.');
const parseWith=<T>(schema:z.ZodType<T>,what:string)=>async(response:Response):Promise<T>=>{
 const parsed=schema.safeParse(await read<unknown>(response));
 if(!parsed.success)throw malformed(what);
 return parsed.data;
};

const draftUrl=(projectId:string,threadId:string)=>`/api/projects/${encodeURIComponent(projectId)}/publish/draft?threadId=${encodeURIComponent(threadId)}`;
const operationUrl=(projectId:string)=>`/api/projects/${encodeURIComponent(projectId)}/publish`;

export async function loadPublishDraft(projectId:string,threadId:string,signal?:AbortSignal):Promise<PublishDraftV1>{
 return authenticated(()=>fetch(draftUrl(projectId,threadId),{credentials:'same-origin',cache:'no-store',signal})).then(parseWith(publishDraftV1Schema,'publish draft'));
}

export async function readPublishOperation(projectId:string,threadId:string,signal?:AbortSignal):Promise<PublishOperationV1|null>{
 const response=await authenticated(()=>fetch(operationUrl(projectId)+'?threadId='+encodeURIComponent(threadId),{credentials:'same-origin',cache:'no-store',signal}));
 const body=await read<unknown>(response);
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
 return authenticated(()=>fetch(operationUrl(projectId),{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(request)})).then(parseWith(publishOperationV1Schema,'publish operation'));
}
