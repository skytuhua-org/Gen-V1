import {createRoot} from 'react-dom/client';
import {WorkspaceSurfaceBody} from '../../apps/web/src/WorkspaceSurfaceBody';
import {taskFixture} from './task-interface-fixture';
import '../../apps/web/src/styles.css';
const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Code intelligence fixture'}}}});
const thread={...snapshot.threads[0],id:'thread-a',projectId:'project-one'};snapshot.threads=[thread];snapshot.activeThreadId='thread-a';snapshot.artifacts=[];
const hex=(char:string)=>char.repeat(64);
const range={start:{line:0,character:6},end:{line:0,character:11}};
const plan={version:1,planId:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',workspaceIdentity:'workspace',serverVersion:'fake',sourceVersions:[],textEdits:[{path:'/project/a.ts',beforeDigest:hex('a'),edits:[{range,newText:'beta'}]}],expectedBeforeDigests:{'/project/a.ts':hex('a')},exactApprovalId:'approval-token'};
window.fetch=async(input,options)=>{
 const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.origin);
 if(url.pathname==='/api/bootstrap')return Response.json({csrfToken:'fixture'});
 if(url.pathname==='/api/projects/project-one/git')return Response.json({projectId:'project-one',threadId:'thread-a',workingCopyId:'copy-a',head:'a'.repeat(40),revision:hex('b'),branch:'work',gitWrite:false,files:[],diff:'',stagedDiff:''});
 if(url.pathname==='/api/projects/project-one/intelligence/capability')return Response.json({projectId:'project-one',intelligence:true,rename:true,debugger:true,languageServers:{typescript:true,javascript:true,python:false},executionBackend:'UNSUPPORTED_BACKEND',debuggerBackend:false});
 if(url.pathname==='/api/projects/project-one/intelligence/problems')return Response.json({problems:[{version:1,id:'one',projectId:'project-one',threadId:'thread-a',path:'/project/a.ts',relativePath:'a.ts',operationId:'op',observation:{version:1,workspaceIdentity:'workspace',language:'typescript',serverIdentity:'fake',editInvocationId:'op',documentVersion:2,beforeDigest:hex('a'),afterDigest:hex('c'),rangeEncoding:'UTF16',baselineStatus:'AVAILABLE',diagnostics:[],state:'CURRENT',observedAt:'2026-01-01T00:00:00Z'},introduced:[{range,severity:'error',message:'new error'}],existing:[{range,severity:'warning',message:'existing warning'}],recordedAt:'2026-01-01T00:00:01Z'}]});
 if(url.pathname==='/api/projects/project-one/previews')return Response.json({previews:[{version:1,previewId:'preview-one',owner:'owner',schemaDigest:hex('d'),finalArgumentsDigest:hex('e'),targetFiles:[{path:'a.ts',identity:null,beforeDigest:hex('a'),proposedDigest:hex('c')}],state:'READY_UNAPPLIED'}]});
 if(url.pathname==='/api/projects/project-one/intelligence/navigate')return Response.json({locations:[{path:'/project/a.ts',range}],truncated:false});
 if(url.pathname==='/api/projects/project-one/intelligence/rename'){
  const body=JSON.parse(String(options?.body??'{}'));
  if(body.command==='plan')return Response.json({plan,review:[{path:'/project/a.ts',beforeDigest:hex('a'),hunks:[{range,beforeText:'alpha',afterText:'beta'}]}]});
  if(body.command==='prepare')return Response.json({id:'operation-one',threadId:'thread-a',revision:1,kind:'code-intelligence.rename.apply',args:{},resourceIds:[],preconditions:{},description:'Apply reviewed rename',status:'prepared',approved:false,createdAt:'2026-01-01T00:00:00Z'});
  if(body.command==='inspect')return Response.json({version:1,planId:plan.planId,state:'PARTIAL_RECOVERY_REQUIRED',entries:[{path:'/project/a.ts',disposition:'Unchanged'}]});
  if(body.command==='recover')return Response.json({version:1,planId:plan.planId,state:'PARTIAL_RECOVERY_REQUIRED',entries:[{path:'/project/a.ts',disposition:'Conflict',detail:'External edit preserved'}]});
 }
 throw Error('Unexpected fixture request: '+url.pathname);
};
function Fixture(){return <WorkspaceSurfaceBody kind="diff" binding={{authority:{kind:'local'},threadId:'thread-a',projectId:'project-one'}} snapshot={snapshot} refresh={async()=>{}}/>}
createRoot(document.getElementById('root')!).render(<Fixture/>);
