import {z} from 'zod';
import type {RuntimeUsage} from './index.ts';

const INTEGRATION_IDS=['humanizer','emil','impeccable','graphify','promptfoo','biome','superpowers','spec-kit','context7','ponytail'] as const;
export type IntegrationId=typeof INTEGRATION_IDS[number];
export const integrationIdSchema=z.enum(INTEGRATION_IDS);
const ponytailModeSchema=z.enum(['off','lite','full','ultra']);
export type PonytailMode=z.infer<typeof ponytailModeSchema>;
export const integrationPreferenceSchema=z.strictObject({enabled:z.boolean(),mode:ponytailModeSchema.optional()});
export type IntegrationPreference=z.infer<typeof integrationPreferenceSchema>;
export const integrationPreferencesSchema=z.partialRecord(integrationIdSchema,integrationPreferenceSchema);
export type IntegrationPreferences=z.infer<typeof integrationPreferencesSchema>;
export const DEFAULT_INTEGRATIONS:IntegrationPreferences=Object.fromEntries(INTEGRATION_IDS.map(id=>[id,{enabled:true,...(id==='ponytail'?{mode:'full' as const}:{})}]));
const integrationCapabilityList=z.array(z.string().min(1).max(200)).max(64);
export const integrationStatusSchema=z.strictObject({
 id:integrationIdSchema,
 name:z.string().trim().min(1).max(100),
 version:z.string().trim().min(1).max(100),
 installed:z.boolean(),
 enabled:z.boolean(),
 state:z.enum(['ready','disabled','missing','starting','running','stopping','error','needs-configuration']),
 capabilities:z.strictObject({skills:integrationCapabilityList,mcp:z.boolean(),hooks:integrationCapabilityList,commands:integrationCapabilityList}),
 error:z.string().max(1024).optional(),
 configured:z.boolean().optional(),
 mode:ponytailModeSchema.optional(),
});
export const integrationInventoryResponseSchema=z.strictObject({integrations:z.array(integrationStatusSchema).max(INTEGRATION_IDS.length)});
export interface IntegrationStatus {id:IntegrationId;name:string;version:string;installed:boolean;enabled:boolean;state:'ready'|'disabled'|'missing'|'starting'|'running'|'stopping'|'error'|'needs-configuration';capabilities:{skills:string[];mcp:boolean;hooks:string[];commands:string[]};error?:string;configured?:boolean;mode?:PonytailMode}
export interface IntegrationScope {authority:{kind:'local'}|{kind:'company';companyId:string};projectId?:string;threadId?:string;modelId?:string;accountId?:string|null}
export interface NativeCompletion {output:string;usage?:Partial<RuntimeUsage>}
export type HostComplete=(scope:IntegrationScope,prompt:string,signal?:AbortSignal)=>Promise<NativeCompletion>;
