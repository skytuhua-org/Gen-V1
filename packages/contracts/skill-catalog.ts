import {z} from 'zod';
import { Sha256Hex } from './hashing.ts';

const identity=z.string().min(1).max(240);
const hash=Sha256Hex;
export const skillCatalogScopeSchema=z.discriminatedUnion('kind',[
 z.strictObject({kind:z.literal('personal')}),
 z.strictObject({kind:z.literal('provider'),providerId:identity,scopeId:identity}),
]);
export type SkillCatalogScope=z.infer<typeof skillCatalogScopeSchema>;
export const skillReferenceSchema=z.strictObject({version:z.literal(1),scope:skillCatalogScopeSchema,sourceId:identity,skillId:z.string().min(1).max(305),locator:hash,revision:hash,digest:hash,sourceBinding:hash});
/** Data identity only. This reference conveys no read, tool, account or execution authority. */
export type SkillReference=z.infer<typeof skillReferenceSchema>;
export const skillAvailabilitySchema=z.discriminatedUnion('status',[
 z.strictObject({status:z.literal('available')}),
 z.strictObject({status:z.literal('unavailable'),reason:z.enum(['disabled','disconnected','unsupported','denied','changed','limit','invalid','missing'])}),
]);
export type SkillAvailability=z.infer<typeof skillAvailabilitySchema>;
export const skillSourceKindSchema=z.enum(['harness','bundled','personal','project','app']);
export type SkillSourceKind=z.infer<typeof skillSourceKindSchema>;
export const skillCatalogSourceSchema=z.strictObject({id:identity,kind:skillSourceKindSchema,label:z.string().min(1).max(200),availability:skillAvailabilitySchema});
export type SkillCatalogSource=z.infer<typeof skillCatalogSourceSchema>;
export const skillCatalogEntrySchema=z.strictObject({
 id:z.string().min(1).max(305),sourceId:identity,name:z.string().min(1).max(200),description:z.string().max(4096),
 files:z.number().int().nonnegative().max(512),availability:skillAvailabilitySchema,ref:skillReferenceSchema.nullable(),
}).superRefine((entry,ctx)=>{
 if((entry.availability.status==='available')!==(entry.ref!==null))ctx.addIssue({code:'custom',message:'A catalog reference exists only for available skills.'});
 if(entry.ref&&(entry.ref.skillId!==entry.id||entry.ref.sourceId!==entry.sourceId))ctx.addIssue({code:'custom',message:'The catalog reference must identify its entry.'});
});
export type SkillCatalogEntry=z.infer<typeof skillCatalogEntrySchema>;
export const skillCatalogPageSchema=z.strictObject({
 scope:skillCatalogScopeSchema,sources:z.array(skillCatalogSourceSchema).max(512),skills:z.array(skillCatalogEntrySchema).max(100),
 inventoryRevision:hash,nextCursor:z.string().max(2048).nullable(),
});
export type SkillCatalogPage=z.infer<typeof skillCatalogPageSchema>;
export const skillCatalogQuerySchema=z.strictObject({query:z.string().max(200).optional(),limit:z.number().int().min(1).max(100).optional(),cursor:z.string().min(1).max(2048).optional(),threadId:identity.optional(),projectId:identity.optional()});
export type SkillCatalogQuery=z.infer<typeof skillCatalogQuerySchema>;

// A package can opt in to Personal metadata only. Private catalogs require their own scoped provider.
const packagePath=z.string().min(1).max(240).refine(value=>value.split('/').every(part=>/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part)&&!/[. ]$/.test(part)&&! /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)));
const pluginSkillMetadataSchema=z.strictObject({id:identity.regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/),scope:z.literal('personal'),entry:packagePath.refine(path=>path.endsWith('/SKILL.md')),files:z.array(packagePath).min(1).max(512)}).superRefine((value,ctx)=>{
 if(!value.files.includes(value.entry)||new Set(value.files.map(path=>path.toLowerCase())).size!==value.files.length||value.files.some(path=>!path.startsWith(value.entry.slice(0,-8))))ctx.addIssue({code:'custom',message:'Declare the complete unique skill package under its entry directory.'});
});
export const pluginSkillsMetadataSchema=z.array(pluginSkillMetadataSchema).max(128).refine(values=>new Set(values.map(value=>value.id)).size===values.length);
