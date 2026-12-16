import type {SurfaceSpec} from '../contracts/index.ts';
export type CompositionExample={id:string;purpose:string;components:string[];spec:SurfaceSpec};
const node=(type:string,props:Record<string,unknown>,children?:string[])=>({type,props,...(children?{children}:{})});
/** Discovery examples only: these are not a task classifier or a production screen router. */
export const COMPOSITION_EXAMPLES:CompositionExample[]=[
 {id:'time-offered',purpose:'Choose among supplied review windows; the intervals themselves are the control.',components:['SchedulePicker'],spec:{root:'times',elements:{times:node('SchedulePicker',{dataBinding:'windows',stateKey:'chosenTime',actionId:'propose',actionLabel:'Propose time'})}}},
 {id:'time-visits',purpose:'Arrange a visit using supplied places and available times; Keep the selected place visible beside the available intervals and submit a proposal with both.',components:['MapView','SchedulePicker','Split'],spec:{root:'visit',elements:{visit:node('Split',{ratio:.56,gap:'md'},['places','times']),places:node('MapView',{dataBinding:'places',stateKey:'selectedPlace'}),times:node('SchedulePicker',{dataBinding:'windows',stateKey:'chosenTime',actionId:'propose',actionLabel:'Propose visit',visit:{placesBinding:'places',placeStateKey:'selectedPlace'}})}}},
 {id:'review-copy',purpose:'Review supplied wording directly and attach decisions to each passage.',components:['ReviewQueue'],spec:{root:'passages',elements:{passages:node('ReviewQueue',{dataBinding:'passages',stateKey:'copyReview',actionId:'sendReview',presentation:'passages'})}}},
 {id:'review-patch',purpose:'Evaluate a proposed code change alongside specific review questions; preserve the actual diff.',components:['Diff','ReviewQueue','Stack','Disclosure'],spec:{root:'patch',elements:{patch:node('Stack',{gap:'sm'},['questions','patchEvidence']),patchEvidence:node('Disclosure',{title:'Full supplied patch',stateKey:'fullPatchOpen'},['diff']),diff:node('Diff',{dataBinding:'patch'}),questions:node('ReviewQueue',{dataBinding:'reviewQuestions',stateKey:'patchReview',actionId:'sendReview',presentation:'patch-notes'})}}},
 {id:'investigation-failure',purpose:'Find why a supplied test failed: assertion, related source and evidence first.',components:['Diagnostics'],spec:{root:'failure',elements:{failure:node('Diagnostics',{dataBinding:'failures',stateKey:'failure'})}}},
 {id:'investigation-latency',purpose:'Pair the supplied latency measurement with exact span timing and correlated logs, using one passive disclosure for the full log source when needed.',components:['Stats','TraceWaterfall','Stack'],spec:{root:'latency',elements:{latency:node('Stack',{gap:'md'},['trend','spans']),trend:node('Stats',{dataBinding:'measurements',stateKey:'metric',compact:true}),spans:node('TraceWaterfall',{dataBinding:'trace',stateKey:'selectedSpan',eventsBinding:'logs'})}}},
 {id:'software-release',purpose:'Keep prerequisite checks mounted while inspecting failure output, changed files, and supplied API responses.',components:['Pipeline','ChangeSet','ApiExplorer','Tabs','Stack'],spec:{root:'release',elements:{
  release:node('Stack',{gap:'sm'},['gate','views']),
  gate:node('Pipeline',{dataBinding:'pipeline',stateKey:'stage',presentation:'overview',detailView:{stateKey:'releaseView',label:'Check output'}}),
  views:node('Tabs',{labels:['Check output','Changes','API contract'],stateKey:'releaseView'},['output','changes','api']),
  output:node('Pipeline',{dataBinding:'pipeline',stateKey:'stage',presentation:'detail'}),
  changes:node('ChangeSet',{dataBinding:'changes',stateKey:'file'}),
  api:node('ApiExplorer',{dataBinding:'api',stateKey:'endpoint'}),
 }}},
 {id:'image-export',purpose:'Inspect the granted original at full width, then return to the same comparison, export proposal, or feedback on the revised image.',components:['ImageCompare','ParameterControls','ImageAnnotator'],spec:{root:'imageExport',elements:{
  image:node('ImageCompare',{beforeResourceId:'before-image',afterResourceId:'after-image',stateKey:'comparison',beforeLabel:'Before',afterLabel:'After',presentation:'export-workbench'},['parameters','feedback']),
  parameters:node('ParameterControls',{dataBinding:'parameters',stateKey:'parameters',actionId:'prepareExport',actionLabel:'Review export proposal'}),
  feedback:node('ImageAnnotator',{resourceId:'after-image',alt:'Supplied revised image',stateKey:'pins',actionId:'sendFeedback',actionLabel:'Send image feedback'}),
  imageExport:node('Stack',{gap:'sm'},['image','original']),
  original:node('Disclosure',{title:'Original image',stateKey:'originalOpen'},['source']),
  source:node('Image',{resourceId:'before-image',alt:'Original source image'}),
 }}},
 {id:'measurements',purpose:'Compare supplied options alongside the observations that distinguish them. Keep missing values explicit.',components:['Comparison'],spec:{root:'comparison',elements:{
  comparison:node('Comparison',{dataBinding:'options',stateKey:'option',actionId:'choose',actionLabel:'Save preference',measurements:{dataBinding:'metrics',stateKey:'metric'}}),
 }}},
 {id:'private-entry',purpose:'Store a project credential in private host memory and show its acknowledged local status within the same control.',components:['CredentialEntry'],spec:{root:'credential',elements:{
  credential:node('CredentialEntry',{slotKey:'projectApiToken',label:'Project API token',service:'Project API',presentation:'receipt'}),
 }}},
 {id:'questions',purpose:'Keep parent and follow-up questions navigable while a source answer arrives. Continue new questions in the conversation composer.',components:['Stack','Disclosure','Code'],spec:{root:'questions',elements:{
  questions:node('Stack',{gap:'sm',presentation:'question-navigation',stateKey:'activeQuestion'},['retry','conflict']),
  retry:node('Disclosure',{title:'How should retries work?',stateKey:'retryOpen',dataBinding:'retry',onOpenActionId:'answer',payload:{questionId:'retry'}},['example']),
  example:node('Code',{language:'http',code:'POST /orders\nIdempotency-Key: order-17'}),
  conflict:node('Disclosure',{title:'What happens when a request conflicts?',stateKey:'conflictOpen',dataBinding:'conflict'}),
 }}},
 {id:'migration',purpose:'Lead with changed records at full width. Link supplied field mappings to the same table tabs, and keep the supplied SQL available for inspection.',components:['Tabs','Table','RelationshipGraph','Stack','Disclosure','Code'],spec:{root:'migration',elements:{
  migration:node('Stack',{gap:'sm'},['tables','schema','sqlDetails']),
  schema:node('RelationshipGraph',{dataBinding:'migrationSchema',stateKey:'table',orientation:'horizontal',label:'Workspace links',highlightSelection:true}),
  tables:node('Tabs',{stateKey:'table',labels:['workspaces','users'],statusBinding:'migrationTabs'},['workspaces','users']),
  workspaces:node('Table',{rowsBinding:'workspaces',changesBinding:'workspacesChanges',rowKey:'id',columns:[{key:'id',label:'id'},{key:'name',label:'name'}]}),
  users:node('Table',{rowsBinding:'users',changesBinding:'usersChanges',rowKey:'id',columns:[{key:'id',label:'id'},{key:'workspace',label:'workspace_id'}]}),
  sqlDetails:node('Disclosure',{title:'Inspect SQL',stateKey:'migrationSqlOpen'},['sql']),
  sql:node('Code',{dataBinding:'migrationSql',language:'sql'}),
 }}},
 {id:'work-objects',purpose:'Keep a workflow item and its proposed lane change visible while inspecting the corresponding architecture or trace evidence supplied by the source.',components:['WorkflowBoard','ArchitectureCanvas','TraceWaterfall','Stack','Tabs'],spec:{root:'work',elements:{
  work:node('Stack',{gap:'sm'},['board','inspect']),
  board:node('WorkflowBoard',{dataBinding:'board',stateKey:'board',actionId:'proposeMove',related:{
   inspectorStateKey:'workView',
   architecture:{dataBinding:'architecture',stateKey:'architecture',tabLabel:'Architecture'},
   trace:{dataBinding:'trace',stateKey:'trace',tabLabel:'Trace'},
  }}),
  inspect:node('Tabs',{labels:['Architecture','Trace'],stateKey:'workView'},['architecture','trace']),
  architecture:node('ArchitectureCanvas',{dataBinding:'architecture',stateKey:'architecture',actionId:'inspectNode',presentation:'compact'}),
  trace:node('TraceWaterfall',{dataBinding:'trace',stateKey:'trace',actionId:'inspectSpan'}),
 }}},
 {id:'delivery',purpose:'Pair one editable handoff with its matching documentDraft and a passive source-files disclosure. Use inputType:textarea for the optional delivery note and label the mapped Boolean "Include original in download". Keep chat attachments separate from the proposed download.',components:['Document','Split','Stack','Form','Input','Select','Toggle','Disclosure','EvidenceList'],spec:{root:'delivery',elements:{
  delivery:node('Split',{ratio:.59,gap:'sm'},['handoff','inspector']),
  handoff:node('Document',{title:'Delivery handoff',dataBinding:'handoff',presentation:'embedded',editableStateKey:'handoffDraft',linkLabel:'Open handoff'}),
  inspector:node('Stack',{gap:'sm'},['form','sources']),
  form:node('Form',{actionId:'proposeDelivery',submitLabel:'Prepare download',documentDraft:{dataBinding:'handoff',payloadKey:'document'},payloadFromState:{note:'note',format:'format',includeOriginal:'original',document:'handoffDraft'}},['note','format','original']),
  note:node('Input',{stateKey:'note',label:'Delivery note',placeholder:'Optional note'}),
  format:node('Select',{stateKey:'format',label:'Format',options:[{label:'PDF',value:'pdf'},{label:'PDF and source',value:'source'}]}),
  original:node('Toggle',{stateKey:'original',label:'Include the original'}),
  sources:node('Disclosure',{title:'Source files',stateKey:'bundleSources'},['evidence']),
  evidence:node('EvidenceList',{rowsBinding:'evidence',title:'Supplied sources'}),
 }}},
 {id:'records',purpose:'Compare original and proposed values at the edited row, then send only the changed values for review.',components:['EditableTable'],spec:{root:'records',elements:{
  records:node('EditableTable',{dataBinding:'records',stateKey:'edits',actionId:'submitRecords'}),
 }}},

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
 {id:'place-comparison',purpose:'Compare only supplied facts about places while using the map to choose the same place by its source ID.',components:['MapView','Comparison','Split'],spec:{root:'placeReview',elements:{
  placeReview:node('Split',{ratio:.49,gap:'sm'},['map','tradeoffs']),
  map:node('MapView',{dataBinding:'places',stateKey:'selectedPlace'}),
  tradeoffs:node('Comparison',{dataBinding:'placeFacts',stateKey:'placeComparison',placeSelection:{dataBinding:'places',stateKey:'selectedPlace'},actionId:'proposePlace',actionLabel:'Propose place'}),
 }}},
 {id:'log-incident',purpose:'Investigate log-only incidents by keeping the selected event beside source events with the exact same correlation ID.',components:['LogExplorer'],spec:{root:'incident',elements:{
  incident:node('LogExplorer',{dataBinding:'logs',stateKey:'incidentLog',actionId:'investigateEvent',presentation:'incident'}),
 }}},
 {id:'document-signing',purpose:'Pair the granted PDF with bound editable details and one signature. Omit routine banners and the whole source/signature explanation section. Replace example resource/field names and signature coordinates only from the actual granted document; preparing review never saves or delivers it.',components:['DocumentPreview','SignaturePad','Steps','Form','Input','Split'],spec:{root:'signing',elements:{
  signing:node('Split',{ratio:.55,gap:'md'},['pdf','details']),
  pdf:node('DocumentPreview',{resourceId:'granted-agreement',fieldStateKeys:{Name:'name',Title:'title',Email:'email',SignedDate:'signedDate'},activeFieldStateKey:'agreementField',signatureStateKey:'signature',signatureBox:{page:1,x:72,y:120,width:180,height:40}}),
  details:node('Steps',{stateKey:'agreementField',presentation:'field-rail',steps:[
   {key:'Name',label:'Signer',valueStateKey:'name'},{key:'Title',label:'Title',valueStateKey:'title'},
   {key:'Email',label:'Notices email',valueStateKey:'email'},{key:'SignedDate',label:'Signed date',valueStateKey:'signedDate'},
   {key:'signature',label:'Signature',valueStateKey:'signature'},{key:'review',label:'Review'},
  ]},['name','title','email','date','signature','review']),
  review:node('Form',{actionId:'reviewAgreement',submitLabel:'Review agreement',payloadFromState:{name:'name',title:'title',email:'email',signedDate:'signedDate',signature:'signature'}}),
  name:node('Input',{label:'Signer',stateKey:'name'}),title:node('Input',{label:'Title',stateKey:'title'}),
  email:node('Input',{label:'Notices email',stateKey:'email'}),date:node('Input',{label:'Signed date',stateKey:'signedDate'}),
  signature:node('SignaturePad',{stateKey:'signature',nameStateKey:'name',label:'Signature'}),
 }}},
 {id:'document-edit',purpose:'Edit the supplied handoff text in place and keep its draft attached to the source.',components:['Document'],spec:{root:'handoff',elements:{handoff:node('Document',{dataBinding:'handoffText',editableStateKey:'handoffDraft',presentation:'window',title:'Handoff',linkLabel:'Edit handoff'})}}},
 {id:'preferences-single',purpose:'Collect one delivery preference and note in the same decision, with one explicit submission.',components:['Form','Select','Input'],spec:{root:'prefs',elements:{prefs:node('Form',{actionId:'submitPreference',submitLabel:'Submit preference',payloadFromState:{method:'method',note:'note'}},['method','note']),method:node('Select',{stateKey:'method',label:'Delivery',options:[{label:'In conversation',value:'chat'},{label:'Download',value:'download'}]}),note:node('Input',{stateKey:'note',label:'Review note',inputType:'textarea'})}}},
 {id:'image-feedback',purpose:'Attach feedback to points on the supplied image and keep each note with its source pin.',components:['ImageAnnotator'],spec:{root:'pins',elements:{pins:node('ImageAnnotator',{resourceId:'source-image-grant',alt:'Delivery screen',stateKey:'imageNotes',actionId:'sendFeedback',actionLabel:'Send feedback'})}}},
];
