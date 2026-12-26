import {z} from 'zod';
const key=z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$/).refine(value=>!['__proto__','constructor','prototype'].includes(value));
export const EVERYDAY_SCHEMAS={
  Comparison:z.strictObject({dataBinding:key,stateKey:key,actionId:key.optional(),actionLabel:z.string().min(1).max(200).optional()}),
};
export const EVERYDAY_EXAMPLES={
  Comparison:{dataBinding:'choices',stateKey:'comparison',actionId:'choose',actionLabel:'Continue with selection'},
};
export const EVERYDAY_DESCRIPTIONS={
  Comparison:'A source-bound comparison table with local option selection and an optional differences-only filter. Bind {options:[{id,label,summary?,values:{criterionId:string|number|boolean|null}}],criteria:[{id,label,unit?}],title?,source?}. Up to 6 options and 16 criteria, unique IDs. Missing/null values remain unavailable. Lead with a source-supported recommendation when the facts justify one, then concrete totals, capacity, weight, setup and fit reasons relevant to the decision. Preserve the supplied arithmetic and unknown costs for inspection on request. Use this table as the single option chooser; omit duplicate ChoiceList controls and default source/fixture essays. No automatic winner or inferred score. stateKey saves {selectedId,differencesOnly}; optional actionId submits only selected option identity through the existing broker, never executes a purchase or other effect.',
};
const id=z.string().min(1).max(160).regex(/^[a-zA-Z0-9_][a-zA-Z0-9_:.-]*$/).refine(value=>!['__proto__','constructor','prototype'].includes(value));
const label=z.string().trim().min(1).max(200),source=z.string().max(4000).optional();
const unique=(items:{id:string}[])=>new Set(items.map(item=>item.id)).size===items.length;
export const EVERYDAY_DATA_SCHEMAS={
  Comparison:z.strictObject({title:label.optional(),options:z.array(z.strictObject({id,label,summary:z.string().max(600).optional(),values:z.record(id,z.union([z.string().max(2000),z.number().finite(),z.boolean(),z.null()]))})).min(2).max(6).refine(unique,'Option identities must be unique'),criteria:z.array(z.strictObject({id,label,unit:z.string().max(40).optional()})).min(1).max(16).refine(unique,'Criterion identities must be unique'),source}).superRefine((data,context)=>{const ids=new Set(data.criteria.map(item=>item.id));if(data.options.some(option=>Object.keys(option.values).some(key=>!ids.has(key))))context.addIssue({code:'custom',message:'Values must reference a declared criterion'});}),
};
export type ComparisonData=z.infer<typeof EVERYDAY_DATA_SCHEMAS.Comparison>;
/** Reject impossible collection sizes before schema traversal. */
export function boundedEverydayData(kind:'Comparison',raw:unknown):boolean{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return false;const record=raw as Record<string,unknown>;
  return Array.isArray(record.options)&&record.options.length>=2&&record.options.length<=6&&Array.isArray(record.criteria)&&record.criteria.length>0&&record.criteria.length<=16&&record.options.every(item=>Boolean(item&&typeof item==='object'&&'values'in item&&item.values&&typeof item.values==='object'&&!Array.isArray(item.values)&&Object.keys(item.values).length<=16));
}
