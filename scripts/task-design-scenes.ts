import type {ElementSpec,SurfaceSpec} from '../packages/contracts/index.ts';
import {COMPOSITION_EXAMPLES} from '../packages/ui-catalog/composition-examples.ts';
import {EVERYDAY_REVIEW_DATA,INTERACTION_REVIEW_DATA,MAP_DATA,signingSpec,migrationSpec} from './review-fixtures.ts';
import {SOFTWARE_FIXTURE_DATA} from './software-development-fixtures.ts';
import {WORK_OBJECT_REVIEW_DATA} from './work-object-review-data.ts';
import {EXPLORATION_REVIEW_DATA} from './exploration-review-data.ts';
import {graphData,graphSpec} from './review-pr.ts';

export const TASK_DESIGN_PROVENANCE='Actual local renderer with intercepted, synthetic protocol sources. No subscription inference, live calendar, GitHub/CI, API request, external delivery, purchase or deployment. Recorded source transitions are fixture publications, not execution evidence.';
const n=(type:string,props:Record<string,unknown>,children?:string[]):ElementSpec=>({type,props,...(children?{children}:{})});
const example=(id:string)=>structuredClone(COMPOSITION_EXAMPLES.find(item=>item.id===id)!.spec);
export type TaskDesignScene={id:string;title:string;threadTitle?:string;request:string;spec:SurfaceSpec;inputs:Record<string,unknown>;values?:Record<string,unknown>;theme?:'light'|'dark';caption?:string};
const threadTitles:Record<string,string>={
 'time-offered':'Review planning','time-visits':'Studio visits','place-comparison':'Visit options','log-incident':'Checkout operations',
 'review-copy':'Release notes','review-patch':'Quantity calculation','investigation-failure':'Checkout tests','investigation-latency':'Document performance',
 'software-release':'Checkout rollout','image-work':'Export feedback','measurements':'Project options','private-entry':'Project connection',
 document:'Agreement details','pr-dark':'Session changes','pr-light':'Session changes',questions:'Order contract',migration:'Ownership migration',
 'work-objects':'Document processing',delivery:'Agreement delivery',records:'Delivery records',
};
const windows={title:'Design review',timeZone:'America/Los_Angeles',slots:[
 {id:'early',start:'2026-11-03T09:00:00-08:00',end:'2026-11-03T09:30:00-08:00',label:'Design review',availability:'available'},
 {id:'occupied',start:'2026-11-03T10:00:00-08:00',end:'2026-11-03T11:00:00-08:00',label:'Team review',availability:'unavailable'},
 {id:'long',start:'2026-11-03T11:30:00-08:00',end:'2026-11-03T13:00:00-08:00',label:'Working session',availability:'available'},
 {id:'next',start:'2026-11-04T14:00:00-08:00',end:'2026-11-04T14:45:00-08:00',label:'Afternoon review',availability:'tentative',detail:'Confirm with the reviewer.'},
]};
const passages={title:'Compatibility wording',items:[{id:'signature',label:'Public signature',detail:'Review the proposed release note.',evidence:[{label:'Proposed wording',value:'Checkout totals now include item quantity. Existing callers keep the same total(items) signature.'}]},{id:'empty',label:'Empty basket',evidence:[{label:'Proposed wording',value:'An empty basket returns zero without throwing.'}]}]};
const quantityPatch={file:'src/total.ts',before:'return sum + item.price;',after:'return sum + item.price * item.quantity;',beforeStart:12,afterStart:12};
const patchQuestions={...passages,items:passages.items.map(item=>item.id==='signature'?{...item,patch:quantityPatch}:item)};

export const TASK_DESIGN_SELECTORS:Record<string,string>={
 Stack:'.surface-layout,.question-navigation',Grid:'.surface-layout[style*="grid-template-columns"]',Split:'.surface-split',Tabs:'.surface-tabs',Panel:'.surface-section',Disclosure:'.disclosure-node',Steps:'.task-steps',Form:'.surface-form',Input:'.field input,.field textarea',Select:'.field select,.field [role=combobox]',Toggle:'.check-field',Button:'.surface-action>button',ChoiceList:'.task-choices',Text:'.surface-text',Markdown:'.markdown',Document:'.document',Code:'.code-block',Diff:'.diff',EvidenceList:'.evidence-list',Image:'.surface-image',Tree:'.tree',Metric:'.surface-metric',Progress:'.surface-progress',Timeline:'.timeline',Table:'.table-scroll',Chart:'.chart',Status:'.task-status',
 DocumentPreview:'.document-preview',SignaturePad:'.signature-pad',RelationshipGraph:'.task-graph',MapView:'.task-map',Diagnostics:'.software-diagnostics',ChangeSet:'.software-changes',ApiExplorer:'.software-api',Pipeline:'.software-pipeline',ImageCompare:'.image-compare',Stats:'.everyday-stats',Comparison:'.everyday-comparison',CredentialEntry:'.credential-entry',ReviewQueue:'.review-queue',EditableTable:'.editable-table',ParameterControls:'.parameter-controls',ImageAnnotator:'.image-annotator',SchedulePicker:'.schedule-picker',LogExplorer:'.log-explorer',WorkflowBoard:'.workflow-board',ArchitectureCanvas:'.architecture-canvas',TraceWaterfall:'.trace-waterfall',
};

export function taskDesignScenes():TaskDesignScene[]{
 const latency=example('investigation-latency');
 latency.elements.latency.children!.push('additionalLogs');
 latency.elements.additionalLogs=n('Disclosure',{title:'Other logs',stateKey:'otherLogsOpen'},['logs']);
 latency.elements.logs=n('LogExplorer',{dataBinding:'logs',stateKey:'event',actionId:'investigateEvent'});
 const visitWindows={...windows,slots:windows.slots.map(slot=>
  slot.id==='early'?{...slot,placeIds:['boathouse']}:slot.id==='long'?{...slot,placeIds:['fern']}:slot)};
 const placeFacts={
  title:'Visit tradeoffs',
  criteria:[{id:'setting',label:'Setting'},{id:'arrival',label:'Arrival'},{id:'notes',label:'Supplied notes'}],
  options:MAP_DATA.points.map(point=>({id:point.id,label:point.label,values:{setting:point.category,arrival:point.address,notes:point.detail}})),
 };
 const software=example('software-release');
 const images=example('image-export');
 images.root='imageExport';
 images.elements.imageExport=n('Stack',{gap:'sm'},['image','original']);
 images.elements.original=n('Disclosure',{title:'Original image',stateKey:'originalOpen'},['source']);
 images.elements.source=n('Image',{resourceId:'before-image',alt:'Original source image'});
 const stats=example('measurements');
 const questions=example('questions');
 questions.elements.questions.children=['retry','limits'];
 delete questions.elements.conflict;
 questions.elements.limits=n('Disclosure',{title:'What happens when a request conflicts?',stateKey:'limitsOpen',text:'A 409 response reports the conflicting idempotency key. Inspect the existing order before submitting a new one.'});
 const agreement=signingSpec('agreement');
 Object.assign(agreement.elements.steps.props,{presentation:'field-rail',steps:[
  {key:'Name',label:'Contractor',valueStateKey:'name'},{key:'Email',label:'Notices',valueStateKey:'email'},
  {key:'signature',label:'Signature',valueStateKey:'signature'},{key:'review',label:'Review'},
 ]});
 const migration=migrationSpec();migration.elements.schema.props.highlightSelection=true;migration.elements.root.children=['outcome','schema','recordsAndSql','summary'];migration.elements.recordsAndSql=n('Split',{ratio:.61,gap:'sm'},['tables','sqlDetails']);migration.elements.state=n('Status',{dataBinding:'result'});migration.elements.summary=n('Disclosure',{title:'Migration evidence',stateKey:'migrationEvidence'},['state','count','progress','timeline','chart']);migration.elements.count=n('Metric',{label:'Supplied records',dataBinding:'count'});migration.elements.progress=n('Progress',{label:'Reviewed records',dataBinding:'progress',max:8});migration.elements.timeline=n('Timeline',{rowsBinding:'events'});migration.elements.chart=n('Chart',{rowsBinding:'counts',kind:'bar',xKey:'name',yKey:'value',title:'Rows by table'});
 const work=example('work-objects');
 const workBoard={...WORK_OBJECT_REVIEW_DATA.board,cards:WORK_OBJECT_REVIEW_DATA.board.cards.map(card=>card.id==='grant'?{
  ...card,evidence:{
   architecture:{revision:WORK_OBJECT_REVIEW_DATA.architecture.revision,nodeId:'parser'},
   trace:{revision:WORK_OBJECT_REVIEW_DATA.trace.revision,spanId:'grant'},
  },
 }:card)};
 const delivery=example('delivery');
 delivery.elements.form.children=['fields','original'];
 delivery.elements.fields=n('Grid',{columns:2,gap:'sm'},['note','format']);
 delivery.elements.sources.children=['bundle'];
 delivery.elements.bundle=n('Panel',{title:'Agreement bundle'},['document','files','evidence','noteText']);
 delivery.elements.document=n('Document',{title:'Service agreement.pdf',resourceId:'agreement',linkLabel:'Open source PDF'});
 delivery.elements.files=n('Tree',{rowsBinding:'files'});
 delivery.elements.noteText=n('Text',{text:'The original file stays attached.',size:'sm'});
 const rows=Object.fromEntries(['workspaces','users','projects','messages'].flatMap((name,index)=>[[name,[{id:`${name}-1`,name:['Acme Studio','Ada','Design system','Welcome to the workspace'][index],...(index?{workspace:null}:{})},{id:`${name}-2`,name:['Fieldwork','Lin','Data export','Review the migration'][index],...(index?{workspace:null}:{})}]],[name+'Changes',{revision:0,rows:[]}]]));
 const scenes:TaskDesignScene[]=[
  {id:'time-offered',title:'Choose a review window',request:'Find a time for the design review.',spec:example('time-offered'),inputs:{windows}},
  {id:'time-visits',title:'Arrange a studio visit',request:'Help arrange a visit to the studio.',spec:example('time-visits'),inputs:{windows:visitWindows,places:MAP_DATA}},
  {id:'place-comparison',title:'Compare places for a visit',request:'Compare these places using the supplied notes.',spec:example('place-comparison'),inputs:{places:MAP_DATA,placeFacts},values:{selectedPlace:'fern'}},
  {id:'log-incident',title:'Investigate a checkout incident',request:'Investigate the supplied checkout log events.',spec:example('log-incident'),inputs:{logs:EXPLORATION_REVIEW_DATA.logs}},
  {id:'review-copy',title:'Review compatibility wording',request:'Review these two release-note passages.',spec:example('review-copy'),inputs:{passages}},
  {id:'review-patch',title:'Review the quantity repair',request:'Check the proposed repair and its compatibility note.',spec:example('review-patch'),inputs:{patch:{before:quantityPatch.before,after:quantityPatch.after},reviewQuestions:patchQuestions}},
  {id:'investigation-failure',title:'Investigate the failing assertion',request:'Why is the quantity test failing?',spec:example('investigation-failure'),inputs:{failures:SOFTWARE_FIXTURE_DATA.Diagnostics}},
  {id:'investigation-latency',title:'Investigate document latency',request:'What explains this change in request latency?',spec:latency,inputs:{measurements:EVERYDAY_REVIEW_DATA.Stats,trace:WORK_OBJECT_REVIEW_DATA.trace,logs:EXPLORATION_REVIEW_DATA.logs},values:{metric:'latency'}},
  {id:'software-release',title:'Review the checkout release',request:'Review the changes, contract and blocked release checks.',spec:software,inputs:{changes:SOFTWARE_FIXTURE_DATA.ChangeSet,api:SOFTWARE_FIXTURE_DATA.ApiExplorer,pipeline:SOFTWARE_FIXTURE_DATA.Pipeline}},
  {id:'image-work',title:'Review the image export',request:'Compare these images and help prepare an export proposal.',spec:images,inputs:{parameters:INTERACTION_REVIEW_DATA.ParameterControls},caption:'The source image stays unchanged while parameters form a proposal; the supplied before/after images are fixture assets, not a claimed export.'},
  {id:'measurements',title:'Choose from supplied observations',request:'Compare the supplied plans using these observations.',spec:stats,inputs:{metrics:EVERYDAY_REVIEW_DATA.Stats,options:EVERYDAY_REVIEW_DATA.Comparison}},
  {id:'private-entry',title:'Project API credential',request:'Keep this project token private.',spec:example('private-entry'),inputs:{},caption:'An explicitly synthetic token is saved only in the recorder’s in-memory fixture endpoint, then removed. No external connection or real secret is used.'},
  {id:'document',title:'Service agreement.pdf',request:'Help complete this agreement.',spec:agreement,inputs:{},values:{name:'Alex Morgan',title:'Designer',email:'alex@studio.example',signedDate:'October 31, 2026',step:'Name'},caption:'The PDF canvas renders actual synthetic PDF bytes. Local fields and drawn marks are demonstrated; no legal signature, approval, export or delivery is claimed.'},
  ...(['dark','light'] as const).map(theme=>({id:`pr-${theme}`,title:'Session refresh',request:'Review the overlapping session changes.',spec:graphSpec('vertical','conflicts'),inputs:{graph:graphData('conflicts')},theme,caption:'Vertical history in both themes. Every conflict/check/merge phase is a clearly simulated source publication; no GitHub or CI effect occurs.'})),
  {id:'questions',title:'Understand order retries',request:'Help me understand the retry behavior in this contract.',spec:questions,inputs:{retry:{status:'idle'}},caption:'Answer arrival and a new question are synthetic fixture continuations through the same artifact.'},
  {id:'migration',title:'Add workspace ownership',request:'Review the supplied workspace migration.',spec:migration,inputs:{...rows,migrationSummary:'**2 workspace records** · **6 assignments to review**',migrationSchema:{nodes:[{id:'workspaces',label:'workspaces.id',detail:'Workspace records: id, name',kind:'endpoint',column:2,lane:1},...['users','projects','messages'].map((id,lane)=>({id,label:`${id}.workspace_id`,detail:'Assignment to a workspace',kind:'endpoint',column:0,lane}))],edges:['users','projects','messages'].map(from=>({from,to:'workspaces',label:'workspace_id → id'})),branchLabels:[{label:'workspace_id → id',lane:1,column:1},{label:'Columns: id, name',lane:1,column:2}],source:'Supplied workspace assignment records; no database execution is claimed.'},migrationSql:'UPDATE users SET workspace_id = :workspace_id WHERE id = :id;\nUPDATE projects SET workspace_id = :workspace_id WHERE id = :id;\nUPDATE messages SET workspace_id = :workspace_id WHERE id = :id;',migrationTabs:{detail:'Inspect the proposed assignments',status:'neutral',items:['workspaces','users','projects','messages'].map(label=>({label,status:'neutral'}))},result:{status:'neutral',label:'Workspace assignments ready for review'},count:8,progress:0,events:[{title:'Review source schema',status:'success',time:'Supplied'},{title:'Review workspace links',status:'pending',time:'Pending'}],counts:['workspaces','users','projects','messages'].map(name=>({name,value:2}))},caption:'Changes illustrate accepted source records and do not execute a database migration.'},
  {id:'work-objects',title:'Prepare the document workflow',request:'Review the workflow, architecture and supplied trace.',spec:work,inputs:{board:workBoard,architecture:WORK_OBJECT_REVIEW_DATA.architecture,trace:WORK_OBJECT_REVIEW_DATA.trace}},
  {id:'delivery',title:'Prepare the delivery handoff',request:'Help prepare a local document handoff.',spec:delivery,inputs:{handoff:'# Agreement handoff\n\nPlease review the completed service agreement before saving the delivery bundle.\n\n## Included files\n\n- Service agreement.pdf\n- Original agreement\n\n## Next step\n\nConfirm the recipient and delivery note, then prepare the local download.',files:[{label:'Agreement bundle',children:[{label:'agreement.pdf'},{label:'original.pdf'}]}],evidence:[{label:'Synthetic source PDF',source:'Bundled review fixture'}]},values:{format:'pdf',original:true}},
  {id:'records',title:'Adjust the delivery list',request:'Adjust the quantities before proposing the delivery.',spec:example('records'),inputs:{records:INTERACTION_REVIEW_DATA.EditableTable}},
 ];
 return scenes.map(scene=>({...scene,threadTitle:threadTitles[scene.id]}));
}
