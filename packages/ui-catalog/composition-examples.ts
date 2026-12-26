import type {SurfaceSpec} from '../contracts/index.ts';
export type CompositionExample={id:string;purpose:string;components:string[];spec:SurfaceSpec};
const node=(type:string,props:Record<string,unknown>,children?:string[])=>({type,props,...(children?{children}:{})});
/** Discovery examples only: these are not a task classifier or a production screen router. */
export const COMPOSITION_EXAMPLES:CompositionExample[]=[
 {id:'investigation-failure',purpose:'Find why a supplied test failed: assertion, related source and evidence first.',components:['Diagnostics'],spec:{root:'failure',elements:{failure:node('Diagnostics',{dataBinding:'failures',stateKey:'failure'})}}},
 {id:'investigation-trace',purpose:'Inspect latency and failing spans across a supplied trace hierarchy.',components:['TraceWaterfall'],spec:{root:'trace',elements:{trace:node('TraceWaterfall',{dataBinding:'trace',stateKey:'traceView',actionId:'askAboutSpan'})}}},
 {id:'visit-facts',purpose:'Answer a visit question first, expose the decision facts and next step, and keep an optional follow-up independent. Distinguish member hours from visitor windows; bind reservation limits, deadlines, guest/safety limits and booking status; no source essay.',components:['Markdown','Table','Disclosure','Stack'],spec:{root:'visitAnswer',elements:{
  visitAnswer:node('Stack',{gap:'sm'},['answer','facts','next','question']),
  answer:node('Markdown',{dataBinding:'visitAnswer'}),
  facts:node('Table',{rowsBinding:'visitFacts',rowKey:'id',columns:[{key:'topic',label:'Check'},{key:'fact',label:'Visit facts'}]}),
  next:node('Markdown',{dataBinding:'visitNext'}),
  question:node('Disclosure',{title:'What else should I check?',stateKey:'visitFollowupOpen',dataBinding:'visitFollowup',defaultOpen:false,onOpenActionId:'explainVisit',payload:{topic:'otherChecks'}}),
 }}},
 {id:'kit-comparison',purpose:'Lead with a justified recommendation and fit reasons; compare concrete totals with one chooser. Keep calculations and source passages accessible on request, without a default evidence essay.',components:['Markdown','Comparison','Stack'],spec:{root:'kitAnswer',elements:{
  kitAnswer:node('Stack',{gap:'sm'},['answer','options','next']),
  answer:node('Markdown',{dataBinding:'kitAnswer'}),
  options:node('Comparison',{dataBinding:'kits',stateKey:'chosenKit',actionId:'reviewKit',actionLabel:'Review selected kit'}),
  next:node('Markdown',{dataBinding:'kitNext'}),
 }}},
 {id:'document-edit',purpose:'Display the supplied handoff text inline with its source binding.',components:['Document'],spec:{root:'handoff',elements:{handoff:node('Document',{dataBinding:'handoffText',title:'Handoff'})}}},
 {id:'preferences-single',purpose:'Collect one delivery preference and note in the same decision, with one explicit submission.',components:['Form','Select','Input'],spec:{root:'prefs',elements:{prefs:node('Form',{actionId:'submitPreference',submitLabel:'Submit preference',payloadFromState:{method:'method',note:'note'}},['method','note']),method:node('Select',{stateKey:'method',label:'Delivery',options:[{label:'In conversation',value:'chat'},{label:'Download',value:'download'}]}),note:node('Input',{stateKey:'note',label:'Review note',inputType:'textarea'})}}},
];
