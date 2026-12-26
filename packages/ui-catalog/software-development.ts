import {z} from 'zod';

const key=z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$/).refine(value=>!['__proto__','constructor','prototype'].includes(value));
const id=z.string().min(1).max(200).regex(/^[^\s\u0000-\u001f]+$/).refine(value=>!['__proto__','constructor','prototype'].includes(value));
const title=z.string().min(1).max(300),detail=z.string().max(2000).optional(),code=z.string().max(40000);
const source=z.string().max(2000).optional();
const softwareCheckStatus=z.enum(['not-run','running','passed','failed','skipped','blocked','unknown']);
const props={dataBinding:key,stateKey:key,actionId:key.optional(),actionLabel:z.string().min(1).max(200).optional()};
export const SOFTWARE_SCHEMAS={Diagnostics:z.strictObject(props),Pipeline:z.strictObject(props)};
export const SOFTWARE_EXAMPLES={
  Diagnostics:{dataBinding:'testEvidence',stateKey:'selectedDiagnostic',actionId:'investigate',actionLabel:'Investigate failure'},
  Pipeline:{dataBinding:'checks',stateKey:'selectedStage'},
};
const unique=(items:{id:string}[])=>new Set(items.map(item=>item.id)).size===items.length;
export const SOFTWARE_DATA_SCHEMAS={
  Diagnostics:z.strictObject({title:title.optional(),source,items:z.array(z.strictObject({id,title,status:softwareCheckStatus,file:z.string().max(1000).optional(),line:z.number().int().min(1).max(1000000).optional(),column:z.number().int().min(1).max(100000).optional(),message:z.string().max(8000).optional(),code:code.optional(),expected:code.optional(),actual:code.optional(),durationMs:z.number().finite().min(0).max(86400000).optional()})).max(100).refine(unique,'Diagnostic identities must be unique')}),
  Pipeline:z.strictObject({title:title.optional(),source,stages:z.array(z.strictObject({id,name:title,status:softwareCheckStatus,command:z.string().max(2000).optional(),durationMs:z.number().finite().min(0).max(86400000).optional(),dependsOn:z.array(id).max(20).optional(),log:code.optional(),detail})).max(40).refine(unique,'Stage identities must be unique')}).superRefine((data,context)=>{const ids=new Set(data.stages.map(stage=>stage.id));if(data.stages.some(stage=>stage.dependsOn?.some(dependency=>dependency===stage.id||!ids.has(dependency))))context.addIssue({code:'custom',message:'Stage dependencies must reference another listed stage'});}),
};
export type SoftwareProps=z.infer<typeof SOFTWARE_SCHEMAS.Diagnostics>;
export type PipelineData=z.infer<typeof SOFTWARE_DATA_SCHEMAS.Pipeline>;
export const SOFTWARE_DESCRIPTIONS={
  Diagnostics:'A source-bound test/diagnostic inspector. Bind {items:[{id,title,status,file?,line?,column?,message?,code?,expected?,actual?,durationMs?}],source?}; status is not-run|running|passed|failed|skipped|blocked|unknown. Up to 100 unique items. Local selection preserves a stable diagnostic ID and reveals its actual error, source line and expected/actual values. Optional actionId routes the selected diagnostic through the existing durable broker; use native approval for test execution. No result is inferred from a click.',
  Pipeline:'A source-bound build/release check inspector. Bind {stages:[{id,name,status,command?,durationMs?,dependsOn?,log?,detail?}],source?}, with status not-run|running|passed|failed|skipped|blocked|unknown. Up to 40 unique stages; dependencies reference listed stage IDs. Select a stage locally to inspect its command and log. Optional actionId returns the selected stage through the existing broker. Only actual supplied evidence changes status; absent build/release executors stay unavailable.',
};
export const SOFTWARE_DISCOVERY={
  id:'software-development',title:'Software development',execution:'No new executor, shell recipe, network client or permission is added. Existing named test and file-change operations still require exact native approval.',
  workflows:[
    {id:'debugging-tests',title:'Debugging and test failures',components:['Diagnostics','Diff','Code','Status','Disclosure'],tools:['repository_files','repository_read','repository_diff','repository_test_prepare','file_replace_prepare'],guidance:'Start with actual failures and source evidence. Preserve the selected failure while diagnosis, a proposed patch and approved verification update the same artifact. Put long logs behind inspection. A completed operation or launched process is not a passing test: derive passed/failed from actual exit codes and assertion output, and retain unknown when evidence is missing.'},
    {id:'architecture-api',title:'Architecture exploration',components:['ArchitectureCanvas','TraceWaterfall','Tree','Code','Disclosure'],tools:['repository_files','repository_read','knowledge_publish'],guidance:'Derive modules, dependencies and contracts from granted files. Use architecture and trace views when they help exploration; keep source explanations inspectable.'},
    {id:'build-release',title:'Build and release checks',components:['Pipeline','Diff','Table','Disclosure'],tools:['repository_read','repository_status','repository_diff','repository_log','knowledge_publish'],guidance:'Inspect supplied CI logs, manifests and lockfiles. Distinguish not-run, blocked, failed and passed stages. Offer exact native approval only for supported operations; build, install, deployment and external release execution require configured executors and must remain visibly unavailable otherwise.'},
  ],
};
