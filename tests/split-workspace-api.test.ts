import {describe,expect,it} from 'vitest';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';

const fixture=`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {useSplitWorkspaceState} from './apps/web/src/split-workspace-api';
import {createSplitWorkspaceLayout} from './packages/core/split-workspace-layout';

const base=createSplitWorkspaceLayout('workspace'),other=createSplitWorkspaceLayout('workspace-two');
window.posts=[];window.sendOutcomes=[];if(typeof crypto.randomUUID!=='function')crypto.randomUUID=()=>'00000000-1000-4000-8000-'+String(Math.floor(Math.random()*0xffffffffffff)).padStart(12,'0');
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
window.fetch=async(url,init)=>{
 const path=String(url);
 if(path.startsWith('/api/bootstrap'))return json({csrfToken:'csrf'});
 if(path.startsWith('/api/split-workspace/commands')){
  const body=JSON.parse(init.body);window.posts.push(body);
  if(window.holdFirstCommand&&window.posts.length===1)await new Promise(resolve=>{window.finishFirstCommand=resolve;});
  const revision=window.posts.length,layout=body.payload.workspaceId==='workspace'?base:other;
  return json({commandId:body.id,eventSeq:revision,result:{...layout,revision}});
 }
 if(path.startsWith('/api/split-workspace')){
  const workspaceId=new URL(path,'http://fixture.test').searchParams.get('workspaceId');
  return json(workspaceId==='workspace-two'?{...other,revision:7}:base);
 }
 return new Response('not found',{status:404});
};
function Probe({workspaceId}){
 const state=useSplitWorkspaceState(true,workspaceId);
 window.splitApi=state;
 return <div data-testid="revision">{state.layout?String(state.layout.revision):'loading'}</div>;
}
function Host(){
 const[workspaceId,setWorkspaceId]=useState('workspace'),[mounted,setMounted]=useState(true);
 window.switchWorkspace=()=>setWorkspaceId('workspace-two');
 window.unmountProbe=()=>setMounted(false);
 return mounted?<Probe workspaceId={workspaceId}/>:<div>unmounted</div>;
}
createRoot(document.getElementById('root')).render(<Host/>);
`;

describe('split workspace api command queue',()=>{
 const browserFixture=bundledBrowserFixture(fixture);
 it('serializes sends and derives omitted base revisions at execution time',async()=>{
  const page=await browserFixture.open();
  await expect.poll(()=>page.evaluate(()=>(window as any).splitApi?.layout?.revision)).toBe(0);
  await page.evaluate(()=>{
   (window as any).holdFirstCommand=true;
   (window as any).sendOutcomes=[];
   for(const viewId of ['one','two','three'])(window as any).splitApi.send('view.activate',{paneId:'pane-main',viewId}).then(
    (value:any)=>(window as any).sendOutcomes.push({status:'resolved',revision:value.revision}),
    (cause:any)=>(window as any).sendOutcomes.push({status:'rejected',message:String(cause?.message??cause)}),
   );
  });
  await expect.poll(()=>page.evaluate(()=>(window as any).posts.length)).toBe(1);
  await page.evaluate(()=>(window as any).finishFirstCommand());
  await expect.poll(()=>page.evaluate(()=>(window as any).sendOutcomes.length)).toBe(3);
  expect(await page.evaluate(()=>(window as any).posts.map((post:any)=>post.payload.baseRevision))).toEqual([0,1,2]);
  expect(await page.evaluate(()=>(window as any).sendOutcomes)).toEqual([{status:'resolved',revision:1},{status:'resolved',revision:2},{status:'resolved',revision:3}]);
 });
 it('rejects queued and in-flight sends after a layout owner switch without posting the stale retry',async()=>{
  const page=await browserFixture.open();
  await expect.poll(()=>page.evaluate(()=>(window as any).splitApi?.layout?.revision)).toBe(0);
  await page.evaluate(()=>{
   (window as any).holdFirstCommand=true;(window as any).sendOutcomes=[];
   for(const viewId of ['one','two'])(window as any).splitApi.send('view.activate',{paneId:'pane-main',viewId}).then(
    (value:any)=>(window as any).sendOutcomes.push({status:'resolved',revision:value.revision}),
    (cause:any)=>(window as any).sendOutcomes.push({status:'rejected',message:String(cause?.message??cause)}),
   );
  });
  await expect.poll(()=>page.evaluate(()=>(window as any).posts.length)).toBe(1);
  await page.evaluate(()=>(window as any).switchWorkspace());
  await expect.poll(()=>page.getByTestId('revision').textContent()).toBe('7');
  await page.evaluate(()=>(window as any).finishFirstCommand());
  await expect.poll(()=>page.evaluate(()=>(window as any).sendOutcomes.length)).toBe(2);
  expect(await page.evaluate(()=>(window as any).posts.length)).toBe(1);
  expect(await page.evaluate(()=>(window as any).sendOutcomes.every((outcome:any)=>outcome.status==='rejected'&&/workspace changed/i.test(outcome.message)))).toBe(true);
 });
 it('clears a queued send when the owner component unmounts before the in-flight command finishes',async()=>{
  const page=await browserFixture.open();
  await expect.poll(()=>page.evaluate(()=>(window as any).splitApi?.layout?.revision)).toBe(0);
  await page.evaluate(()=>{
   (window as any).holdFirstCommand=true;(window as any).sendOutcomes=[];
   for(const viewId of ['one','two'])(window as any).splitApi.send('view.activate',{paneId:'pane-main',viewId}).then(
    (value:any)=>(window as any).sendOutcomes.push({status:'resolved',revision:value.revision}),
    (cause:any)=>(window as any).sendOutcomes.push({status:'rejected',message:String(cause?.message??cause)}),
   );
  });
  await expect.poll(()=>page.evaluate(()=>(window as any).posts.length)).toBe(1);
  await page.evaluate(()=>(window as any).unmountProbe());
  await expect.poll(()=>page.getByText('unmounted',{exact:true}).isVisible()).toBe(true);
  await page.evaluate(()=>(window as any).finishFirstCommand());
  await expect.poll(()=>page.evaluate(()=>(window as any).sendOutcomes.length)).toBe(2);
  expect(await page.evaluate(()=>(window as any).posts.length)).toBe(1);
  expect(await page.evaluate(()=>(window as any).sendOutcomes.every((outcome:any)=>outcome.status==='rejected'))).toBe(true);
 });
});
