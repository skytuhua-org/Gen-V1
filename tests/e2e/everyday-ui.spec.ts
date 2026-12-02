import {test,expect,type Page} from '@playwright/test';
import {mkdir,writeFile} from 'node:fs/promises';
import {taskFixture,serveTaskFixture,linkedMapSpec,linkedMapData} from './task-interface-fixture';
import {openApp} from './app-ready';
import {taskDesignScenes} from '../../scripts/task-design-scenes';
import {EVERYDAY_REVIEW_DATA} from '../../scripts/review-fixtures';

const metrics={title:'Site performance',period:'Past seven days',metrics:[{id:'latency',label:'Response time',value:184,unit:'ms',comparison:{value:-12,label:'vs previous seven days',unit:'percent',favorable:true},series:[{label:'Mon',value:210},{label:'Tue',value:205},{label:'Wed',value:null},{label:'Thu',value:190},{label:'Fri',value:184}]},{id:'requests',label:'Requests',value:1280},{id:'missing',label:'Error budget',value:null}],source:'Supplied synthetic telemetry; no monitoring service is connected.'};
const choices={title:'Choose hosting',criteria:[{id:'price',label:'Monthly price',unit:'credits'},{id:'capacity',label:'Project slots'},{id:'region',label:'Region'}],options:[{id:'small',label:'Starter',summary:'For one active project.',values:{price:12,capacity:1,region:'EU'}},{id:'large',label:'Team',summary:'Room for the shared workspace.',values:{price:28,capacity:6,region:'EU'}},{id:'unknown',label:'Custom',values:{price:null,capacity:null,region:'EU'}}],source:'Synthetic supplied plan comparison; no purchase is performed.'};
async function open(page:Page,name:'Stats'|'Comparison',data:unknown){const snapshot=taskFixture({root:'view',elements:{view:{type:name,props:{dataBinding:'data',stateKey:'selected',...(name==='Comparison'?{actionId:'ask',actionLabel:'Review selected plan'}:{})}}}},{data});return {snapshot,host:await serveTaskFixture(page,snapshot)};}

test('stats select a sourced metric, retain explicit unknowns and preserve selection through updates and reload',async({page})=>{
 const {host}=await open(page,'Stats',metrics);await page.goto('/');
 const value=page.getByRole('region',{name:'Selected statistic',exact:true});await expect(value).toContainText('184');await expect(value).toContainText('-12%');
 await page.getByRole('tab',{name:'Error budget',exact:true}).click();await expect(value).toContainText('Unavailable');await expect(value.locator('.everyday-stat-value')).not.toContainText('0');
 await page.getByRole('tab',{name:'Requests',exact:true}).click();await expect.poll(()=>host.snapshot.userStates[0].values.selected).toBe('requests');
 host.setInput('data',{...metrics,metrics:metrics.metrics.map(item=>item.id==='requests'?{...item,value:1295}:item)});await host.publish();await expect(value).toContainText('1,295');
 await page.reload();await expect(page.getByRole('tab',{name:'Requests',exact:true})).toHaveAttribute('aria-selected','true');await expect(value).toContainText('1,295');
});
test('statistical trends leave gaps for missing evidence and provide the exact values for inspection',async({page})=>{
 await open(page,'Stats',metrics);await page.goto('/');await expect(page.getByRole('img',{name:'Response time trend',exact:true})).toBeVisible();
 const path=await page.locator('.everyday-trend-line').getAttribute('d');expect(path?.match(/M/g)?.length).toBe(2);expect(path).not.toMatch(/NaN|Infinity/);
 await page.getByText('View source values',{exact:true}).click();const table=page.getByRole('table',{name:'Response time source values',exact:true});await expect(table).toContainText('Wed');await expect(table).toContainText('Unavailable');
});
test('comparison keeps all options visible, filters only equal criteria and submits only a selected identity',async({page})=>{
 const {host}=await open(page,'Comparison',choices);await page.goto('/');
 const table=page.getByRole('table',{name:'Compare options',exact:true});await expect(table).toContainText('Starter');await expect(table).toContainText('Team');await expect(table).toContainText('Unavailable');
 await page.getByRole('radio',{name:/^Team/}).click();await page.getByRole('checkbox',{name:'Hide matching values',exact:true}).check();await expect(table.getByRole('rowheader',{name:'Region',exact:true})).toHaveCount(0);await expect(table.getByRole('rowheader',{name:/Monthly price/})).toBeVisible();
 await expect.poll(()=>host.snapshot.userStates[0].values.selected).toMatchObject({selectedId:'large',differencesOnly:true});await page.reload();await expect(page.getByRole('radio',{name:/^Team/})).toHaveAttribute('aria-checked','true');await expect(page.getByRole('checkbox',{name:'Hide matching values',exact:true})).toBeChecked();
 await page.getByRole('button',{name:'Review selected plan',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({optionId:'large',label:'Team'});
});

test('desktop differences keep unavailable criteria visible and preserve the selected proposal',async({page})=>{
 await page.setViewportSize({width:1920,height:1080});
 const source={...choices,criteria:[
  {id:'price',label:'Monthly price'}, {id:'region',label:'Region'}, {id:'capacity',label:'Project slots'},
  {id:'exports',label:'Exports'}, {id:'fees',label:'Setup fee'}, {id:'renewal',label:'Auto-renew'},
 ],options:[
  {...choices.options[0],values:{price:null,capacity:0,exports:false,fees:0,renewal:false}},
  {...choices.options[1],values:{price:null,capacity:8,exports:true,fees:0,renewal:false}},
  {...choices.options[2],values:{price:null,capacity:12,exports:false,fees:0,renewal:false}},
 ]};
 const {host}=await open(page,'Comparison',source);
 await openApp(page);
 const comparison=page.getByRole('region',{name:'Choose hosting',exact:true});
 const table=comparison.getByRole('table',{name:'Compare options',exact:true});
 const monthlyPrice=table.getByRole('row').filter({has:page.getByRole('rowheader',{name:'Monthly price',exact:true})});
 const region=table.getByRole('row').filter({has:page.getByRole('rowheader',{name:'Region',exact:true})});
 await expect(monthlyPrice.getByRole('cell',{name:'Unavailable',exact:true})).toHaveCount(3);
 await expect(region.getByRole('cell',{name:'Unavailable',exact:true})).toHaveCount(3);
 await comparison.getByRole('radio',{name:/^Team/}).click();
 await comparison.getByRole('checkbox',{name:'Hide matching values',exact:true}).check();
 await expect(monthlyPrice.getByRole('cell',{name:'Unavailable',exact:true})).toHaveCount(3);
 await expect(region.getByRole('cell',{name:'Unavailable',exact:true})).toHaveCount(3);
 await expect(table.getByRole('rowheader',{name:'Setup fee',exact:true})).toHaveCount(0);
 await expect(table.getByRole('rowheader',{name:'Auto-renew',exact:true})).toHaveCount(0);
 await expect(table.getByRole('cell',{name:'0',exact:true})).toBeVisible();
 await expect(table.getByRole('cell',{name:'No',exact:true})).toHaveCount(2);
 await expect(table.getByRole('cell',{name:'Yes',exact:true})).toBeVisible();
 await expect(comparison.getByRole('radio',{name:/^Team/})).toHaveAttribute('aria-checked','true');
 await comparison.getByRole('button',{name:'Review selected plan',exact:true}).click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').map(command=>command.payload.payload))
  .toEqual([{optionId:'large',label:'Team'}]);
});

test('comparison retains complete decision facts at desktop and narrow widths',async({page})=>{
 const fact='Only if product accepts pending acknowledgement: durable handoff, idempotency, deduplication, status reconciliation and bounded Retry-After-aware retries.';
 await open(page,'Comparison',{...choices,options:choices.options.map(option=>({...option,values:{...option.values,region:fact}}))});
 await page.goto('/');
 const cell=page.getByRole('table',{name:'Compare options',exact:true}).getByRole('cell',{name:fact,exact:true}).first();
 for(const width of [1440,390]){
  await page.setViewportSize({width,height:1000});await expect(cell).toBeVisible();
  const reading=await cell.evaluate(node=>({whiteSpace:getComputedStyle(node).whiteSpace,clipped:node.scrollHeight>node.clientHeight+1||node.scrollWidth>node.clientWidth+1}));
  expect(reading.whiteSpace).toBe('normal');expect(reading.clipped).toBe(false);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }
});

async function credentials(page:Page,{outerForm=false,ambiguous=false,receipt=false}:{outerForm?:boolean;ambiguous?:boolean;receipt?:boolean}={}){
 const elements:Record<string,{type:string;props:Record<string,unknown>;children?:string[]}>= {credential:{type:'CredentialEntry',props:{slotKey:'apiToken',label:'Project API token',service:'Example project API',...(receipt?{presentation:'receipt'}:{})}}};if(outerForm)elements.form={type:'Form',props:{actionId:'ask'},children:['credential']};
 const snapshot=taskFixture({root:outerForm?'form':'credential',elements});const host=await serveTaskFixture(page,snapshot);let meta={present:false,version:0,expiresAt:null as number|null};const writes:{method:string;body:Record<string,unknown>}[]=[];
 await page.route('**/api/artifacts/task-surface/credentials/apiToken*',async route=>{const method=route.request().method();if(method==='GET')return route.fulfill({json:meta});const body=route.request().postDataJSON();writes.push({method,body});if(method==='PUT'){meta={present:true,version:meta.version+1,expiresAt:Date.now()+3600000};if(ambiguous){ambiguous=false;return route.abort('failed');}}else meta={present:false,version:meta.version+1,expiresAt:null};return route.fulfill({json:meta});});
 await page.goto('/');return {host,writes,snapshot};
}
function credentialBrowserStorage(page:Page){
 return page.evaluate(async()=>{
  const journal=await new Promise<unknown[]>((resolve,reject)=>{
   const opening=indexedDB.open('generative-harness-journal',1);
   opening.onsuccess=()=>{
    const db=opening.result,request=db.transaction('entries').objectStore('entries').getAll();
    request.onsuccess=()=>{resolve(request.result);db.close();};
    request.onerror=()=>{reject(request.error);db.close();};
   };
   opening.onerror=()=>reject(opening.error);
  });
  return JSON.stringify({journal,local:Object.fromEntries(Object.entries(localStorage)),session:Object.fromEntries(Object.entries(sessionStorage))});
 });
}
test('private credential entry clears its field and never sends a secret through commands or the draft journal',async({page})=>{
 const {host,writes}=await credentials(page,{outerForm:true});const token=page.getByLabel('Project API token',{exact:true});await expect(token).toBeEnabled();await token.fill('SYNTHETIC-ONLY-private-sentinel');await token.press('Enter');
 await expect(page.getByText('Saved for this host session',{exact:true})).toBeVisible();await expect(token).toHaveValue('');expect(writes).toHaveLength(1);expect(writes[0]).toMatchObject({method:'PUT',body:{artifactRevision:1,threadId:'task-thread',version:0,token:'SYNTHETIC-ONLY-private-sentinel'}});expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);expect(JSON.stringify(host.commands)).not.toContain('private-sentinel');
 expect(await credentialBrowserStorage(page)).not.toContain('private-sentinel');
 await page.getByRole('button',{name:'Remove token',exact:true}).click();await expect(page.getByText('No token saved',{exact:true})).toBeVisible();expect(writes[1].method).toBe('DELETE');
});
test('ambiguous credential writes are not replayed and metadata distinguishes saved state from an uncertain acknowledgment',async({page})=>{
 const {writes}=await credentials(page,{ambiguous:true});await page.getByLabel('Project API token',{exact:true}).fill('SYNTHETIC-ONLY-ambiguous');await page.getByRole('button',{name:'Save token',exact:true}).click();
 await expect(page.locator('.credential-entry .credential-error[role="status"]')).toContainText(/confirm|interrupted|saved/i);await expect(page.getByText('Saved for this host session',{exact:true})).toBeVisible();expect(writes.filter(write=>write.method==='PUT')).toHaveLength(1);await expect(page.getByLabel('Project API token',{exact:true})).toHaveValue('');
});

test('credential status refresh recovers from an unavailable request without retaining its old error',async({page})=>{
 const {snapshot}=await credentials(page);let fail=true;
 await page.route('**/api/artifacts/task-surface/credentials/apiToken*',route=>fail?route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'Synthetic outage'}}}):route.fulfill({json:{present:false,version:0,expiresAt:null}}));
 await page.reload();await expect(page.locator('.credential-entry .credential-error[role="status"]')).toContainText('unavailable');await expect(page.locator('.credential-status')).toContainText('Status unavailable');fail=false;
 await page.getByRole('button',{name:'Refresh status',exact:true}).click();await expect(page.getByLabel('Project API token',{exact:true})).toBeEnabled();await expect(page.locator('.credential-entry .credential-error[role="status"]')).toHaveCount(0);expect(snapshot.artifacts[0].revision).toBe(1);
});
test('inactive retained artifact clears private input without unmounting it',async({page})=>{
 await credentials(page);
 const entry=await (await page.request.get('/src/main.tsx')).text(),context=await (await page.request.get('/src/secure-artifact-context.tsx')).text(),react=context.match(/from ["']([^"']+\/react\.js\?[^"']*)["']/)?.[1],dom=entry.match(/from ["']([^"']+\/react-dom_client\.js\?[^"']*)["']/)?.[1];expect(react).toBeTruthy();expect(dom).toBeTruthy();
 await page.route('**/__everyday-active',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script><script type="module">
 import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(dom)};
 import {SecureArtifactProvider} from '/src/secure-artifact-context.tsx';import {CredentialEntry} from '/src/CredentialEntry.tsx';
 function Fixture(){const [active,setActive]=React.useState(true);return React.createElement(React.Fragment,null,React.createElement('button',{onClick:()=>setActive(value=>!value)},'Switch thread'),React.createElement(SecureArtifactProvider,{value:{artifactId:'task-surface',threadId:'task-thread',revision:1,active}},React.createElement(CredentialEntry,{slotKey:'apiToken',label:'Project API token',service:'Example project API'})));}
 ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Fixture));</script></body></html>`}));
 await page.goto('/__everyday-active');const input=page.getByLabel('Project API token',{exact:true});await expect(input).toBeEnabled();await input.fill('SYNTHETIC-ONLY-unsent');const original=await input.elementHandle();
 await page.getByRole('button',{name:'Switch thread',exact:true}).click();await expect(input).toHaveValue('');await expect(input).toBeDisabled();expect(await input.evaluate((current,prior)=>current===prior,original)).toBe(true);
 await page.getByRole('button',{name:'Switch thread',exact:true}).click();await expect(input).toBeEnabled();await expect(input).toHaveValue('');
});

test('a late credential acknowledgment cannot replace the newer slot version after an artifact update',async({page})=>{
 const {host,snapshot,writes}=await credentials(page);let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});let version=0;
 await page.route('**/api/artifacts/task-surface/credentials/apiToken*',async route=>{
  const method=route.request().method();if(method==='GET')return route.fulfill({json:{present:version>0,version,expiresAt:version?Date.now()+3600000:null}});
  const body=route.request().postDataJSON();writes.push({method,body});const own=++version;if(method==='PUT'&&own===1)await held;return route.fulfill({json:{present:method==='PUT',version:own,expiresAt:method==='PUT'?Date.now()+3600000:null}});
 });
 const input=page.getByLabel('Project API token',{exact:true});await expect(input).toBeEnabled();await input.fill('SYNTHETIC-ONLY-first');await page.getByRole('button',{name:'Save token',exact:true}).click();await expect.poll(()=>writes.length).toBe(1);
 snapshot.artifacts[0].revision++;await host.publish();await expect(page.getByText('Saved for this host session',{exact:true})).toBeVisible();await expect(input).toBeEnabled();await input.fill('SYNTHETIC-ONLY-second');await page.getByRole('button',{name:'Replace token',exact:true}).click();await expect.poll(()=>writes.length).toBe(2);await expect(input).toBeEnabled();release();
 await page.getByRole('button',{name:'Remove token',exact:true}).click();await expect.poll(()=>writes.length).toBe(3);expect(writes.map(write=>write.body.version)).toEqual([0,1,2]);await expect(page.getByText('No token saved',{exact:true})).toBeVisible();
});
for(const name of ['Stats','Comparison'] as const)test(`${name} supports narrow keyboard selection and rejects oversized sources`,async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});const {host}=await open(page,name,name==='Stats'?metrics:choices);await page.goto('/');
 if(name==='Stats'){await page.getByRole('tab',{name:'Response time',exact:true}).focus();await page.keyboard.press('ArrowRight');await expect(page.getByRole('tab',{name:'Requests',exact:true})).toBeFocused();}else{await page.getByRole('radio',{name:/^Team/}).focus();await page.keyboard.press('Enter');await expect(page.getByRole('radio',{name:/^Team/})).toHaveAttribute('aria-checked','true');}
 expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);host.setInput('data',name==='Stats'?{metrics:new Array(13)}:{options:new Array(7),criteria:[]});await host.publish();await expect(page.locator('.everyday-unavailable')).toBeVisible();await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();
});

if(process.env.HARNESS_EVERYDAY_CAPTURE)test('captures the everyday interfaces in both themes and a narrow layout',async({browser})=>{
 const folder='.harness-everyday-captures';await mkdir(folder,{recursive:true});await writeFile(folder+'/README.md','Synthetic intercepted protocol fixtures for trusted catalog UI review. No model, real API credentials or external monitoring service was used. Credential screenshots show an empty private input.\n');
 for(const name of ['Stats','Comparison','CredentialEntry'] as const)for(const variant of ['light','dark','narrow'] as const){
  const page=await browser.newPage({viewport:variant==='narrow'?{width:390,height:844}:{width:1440,height:1000},colorScheme:variant==='dark'?'dark':'light'});
  try{if(name==='CredentialEntry')await credentials(page);else{await open(page,name,name==='Stats'?metrics:choices);await page.goto('/');}await expect(page.locator(name==='Stats'?'.everyday-stats':name==='Comparison'?'.everyday-comparison':'.credential-entry')).toBeVisible();if(name==='CredentialEntry')await expect(page.getByLabel('Project API token',{exact:true})).toBeEnabled();await expect(page.getByText('Unsaved changes',{exact:true})).toHaveCount(0);await page.screenshot({path:`${folder}/${name}-${variant}.png`});}finally{await page.close();}
 }
});

function authoredMeasurementsSnapshot(){
 const scene=taskDesignScenes().find(item=>item.id==='measurements')!;
 const snapshot=taskFixture(scene.spec,scene.inputs,scene.values);
 snapshot.artifacts[0].title=scene.title;
 snapshot.artifacts[0].actions.choose={kind:'agent'};
 snapshot.messages[0].role='user';
 snapshot.messages[0].content=scene.request;
 snapshot.threads[0].title=scene.threadTitle??scene.title;
 snapshot.threads[0].projectName='Task-specific interface review';
 snapshot.settings.theme='dark';
 return snapshot;
}

for(const motion of ['full','reduced','off'] as const)test(`desktop Project options measurements keep a full-width trend and native source values (${motion})`,async({page})=>{
 const snapshot=authoredMeasurementsSnapshot();
 if(motion==='off')snapshot.settings.preferences={motion:'off'};
 const host=await serveTaskFixture(page,snapshot);
 await page.emulateMedia({reducedMotion:motion==='reduced'?'reduce':'no-preference'});
 await page.addInitScript(()=>{
  const animate=Element.prototype.animate;
  const trendCues:{duration:number;frames:Keyframe[]}[]=[];
  Object.assign(window,{trendCues});
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(this.matches('.everyday-selected-stat')&&Array.isArray(frames)){
    trendCues.push({duration:Number(animation.effect?.getTiming().duration),frames});
   }
   return animation;
  };
 });
 const cues=()=>page.evaluate(()=>(window as unknown as {trendCues:{duration:number;frames:Keyframe[]}[]}).trendCues);
 await openApp(page);
 expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);

 const comparison=page.getByRole('region',{name:'Choose a project plan',exact:true});
 const detail=comparison.getByRole('region',{name:'Selected statistic',exact:true});
 const requests=comparison.getByRole('tab',{name:'Requests',exact:true});
 const latency=comparison.getByRole('tab',{name:'Response time',exact:true});
 await comparison.getByRole('button',{name:'Measurements',exact:true}).press('Enter');
 await expect(comparison.locator('.everyday-measurements-region')).toHaveAttribute('data-motion-phase','open');
 await requests.press('ArrowRight');
 await expect(latency).toBeFocused();
 await expect(latency).toHaveAttribute('aria-selected','true');
 const plot=detail.getByRole('img',{name:'Response time trend',exact:true});
 const scale=detail.getByRole('group',{name:'Trend scale',exact:true});
 const comparisonCaption=detail.locator('.everyday-stat-comparison');
 const values=detail.locator('.everyday-source-values');
 const summary=values.locator('summary');
 const raw=values.getByRole('table',{name:'Response time source values',exact:true});
 await expect(plot).toBeVisible();
 await expect(scale.locator('span')).toHaveText(['230 ms','184 ms']);
 await expect(comparisonCaption).toHaveCount(1);
 await expect(comparisonCaption.locator('span')).toHaveText('-26');
 await expect(comparisonCaption).toContainText('versus the previous 7 days');
 await expect(summary).toHaveText('View source values');
 await expect(values).toHaveJSProperty('open',false);
 const expectedCues=motion==='off'?[]:motion==='reduced'
  ?[{duration:80,frames:[{opacity:.7},{opacity:1}]}]
  :[{duration:200,frames:[{opacity:.7,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}]}];
 await expect.poll(cues).toEqual(expectedCues);
 await page.evaluate(()=>document.fonts.ready);
 await expect.poll(()=>detail.evaluate(node=>node.getAnimations().filter(animation=>animation.playState==='running').length)).toBe(0);

 const geometry=()=>detail.evaluate(node=>{
  const panel=node.getBoundingClientRect();
  const box=(selector:string)=>{
   const {x,y,width,height}=node.querySelector(selector)!.getBoundingClientRect();
   return {x:x-panel.x,y:y-panel.y,width,height};
  };
  return {width:panel.width,trend:box('.everyday-trend'),svg:box('.everyday-trend svg'),scale:box('.everyday-trend-scale'),
   days:box('.everyday-trend-labels'),delta:box('.everyday-stat-comparison'),summary:box('.everyday-source-values summary')};
 });
 const {width,trend,svg,scale:axis,days,delta,summary:control}=await geometry();
 expect(trend.width,'The trend scale and plot share the full evidence width').toBeGreaterThanOrEqual(width-1);
 expect(trend.x,'The scale starts at the evidence edge').toBeCloseTo(0,0);
 expect(svg.width,'The plot gets the lane after the actual scale and its gap').toBeGreaterThanOrEqual(width-axis.width-9);
 expect(days.x).toBeCloseTo(svg.x,0);
 expect(delta.y,'The previous-period delta follows the plot and day labels').toBeGreaterThanOrEqual(days.y+days.height-1);
 expect(Math.abs((delta.y+delta.height/2)-(control.y+control.height/2)),'Delta and the existing native summary share a line').toBeLessThanOrEqual(2);

 const summaryNode=await summary.elementHandle();
 const tableNode=await values.locator('table').elementHandle();
 await summary.press('Enter');
 await expect(summary).toBeFocused();
 await expect(values).toHaveJSProperty('open',true);
 await expect(raw).toBeVisible();
 expect(await raw.evaluate((node,original)=>node===original,tableNode)).toBe(true);
 const lane=await values.locator('.everyday-comparison-scroll').evaluate(node=>{
  const panel=node.closest('.everyday-selected-stat')!.getBoundingClientRect(),box=node.getBoundingClientRect();
  return {start:box.x-panel.x,offset:box.y-panel.y,width:box.width};
 });
 expect(lane.start).toBeCloseTo(0,0);
 expect(lane.offset).toBeGreaterThanOrEqual(control.y+control.height-1);
 expect(lane.width,'The open table scroll area spans the full evidence width').toBeGreaterThanOrEqual(width-1);
 await expect(raw.getByRole('rowheader')).toHaveText(['Mon','Tue','Wed','Thu','Fri','Sat','Sun']);
 await expect(raw.getByRole('cell')).toHaveText(['230','215','224','196','200','190','184']);
 const stationaryEvidence={trend,svg,scale:axis,days,summary:control};
 expect(await geometry(),'Opening values leaves the plot and native summary stationary').toMatchObject(stationaryEvidence);
 await summary.press('Space');
 await expect(summary).toBeFocused();
 await expect(values).toHaveJSProperty('open',false);
 await expect(raw).toBeHidden();
 expect(await summary.evaluate((node,original)=>node===original,summaryNode)).toBe(true);
 expect(await geometry(),'Closing values leaves the plot and native summary stationary').toMatchObject(stationaryEvidence);
 await expect(latency).toHaveAttribute('aria-selected','true');

 const provenance=comparison.locator('.everyday-source > summary').filter({hasText:'Measurement source'});
 await provenance.press('Enter');
 await expect(provenance).toBeFocused();
 await expect(comparison.getByText('Bundled illustrative project observations; no live monitoring connection.',{exact:true})).toBeVisible();
 await expect(values).toHaveJSProperty('open',false);
 await expect(latency).toHaveAttribute('aria-selected','true');
 expect(await cues()).toEqual(expectedCues);
 await expect.poll(()=>host.snapshot.userStates[0].values.metric).toBe('latency');
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});

test('desktop Project options keeps zero comparisons and exact missing measurement fallback',async({page})=>{
 const snapshot=authoredMeasurementsSnapshot();
 snapshot.settings.preferences={motion:'off'};
 const host=await serveTaskFixture(page,snapshot);
 const supplied=EVERYDAY_REVIEW_DATA.Stats;
 const latencySource=supplied.metrics.find(metric=>metric.id==='latency')!;
 const replaceLatency=async(metric:typeof latencySource)=>{
  host.setInput('metrics',{...supplied,metrics:supplied.metrics.map(item=>item.id===metric.id?metric:item)});
  await host.publish();
 };
 await openApp(page);
 const comparison=page.getByRole('region',{name:'Choose a project plan',exact:true});
 const latency=comparison.getByRole('tab',{name:'Response time',exact:true});
 const detail=comparison.getByRole('region',{name:'Selected statistic',exact:true});
 const comparisonCaption=detail.locator('.everyday-stat-comparison');
 const values=detail.locator('.everyday-source-values');
 const summary=values.locator('summary');
 const plot=detail.getByRole('img',{name:'Response time trend',exact:true});
 await comparison.getByRole('button',{name:'Measurements',exact:true}).press('Enter');
 await comparison.getByRole('tab',{name:'Requests',exact:true}).press('ArrowRight');
 await expect(latency).toBeFocused();
 await expect(summary).toBeVisible();
 const naturalSummaryHeight=(await summary.boundingBox())!.height;
 const longLabel='Compared with the preceding period '+ 'reference'.repeat(16);
 await replaceLatency({...latencySource,comparison:{...latencySource.comparison!,value:0,label:longLabel}});
 await expect(comparisonCaption.locator('span')).toHaveText('0');
 await expect(comparisonCaption).toContainText(longLabel);
 const longLayout=await detail.evaluate(node=>{
  const panel=node.getBoundingClientRect(),trend=node.querySelector('.everyday-trend')!.getBoundingClientRect();
  const caption=node.querySelector('.everyday-stat-comparison')!,text=document.createRange();
  text.selectNodeContents(caption);
  const summary=node.querySelector('.everyday-source-values summary')!.getBoundingClientRect();
  return {width:panel.width,trendWidth:trend.width,summaryHeight:summary.height,lines:[...text.getClientRects()].map(rect=>rect.y),
   fits:summary.left>=panel.left&&summary.right<=panel.right+1&&node.scrollWidth<=node.clientWidth+1};
 });
 expect(longLayout.trendWidth).toBeGreaterThanOrEqual(longLayout.width-1);
 expect(new Set(longLayout.lines).size).toBeGreaterThan(1);
 expect(longLayout.fits).toBe(true);
 expect(longLayout.summaryHeight,'Native summary retains its own height beside a wrapped comparison')
  .toBeLessThanOrEqual(Math.min(naturalSummaryHeight+1,24));
 await expect(summary).toBeVisible();

 await replaceLatency({...latencySource,comparison:{...latencySource.comparison!,value:null}});
 await expect(comparisonCaption).toContainText('Change unavailable');
 await expect(plot).toBeVisible();
 const legacyWidth=await detail.evaluate(node=>node.querySelector('.everyday-trend')!.getBoundingClientRect().width/node.getBoundingClientRect().width);
 expect(legacyWidth).toBeLessThan(.8);
 const {comparison:unusedComparison,...withoutComparison}=latencySource;
 await replaceLatency(withoutComparison);
 await expect(comparisonCaption).toHaveCount(0);
 await expect(detail.getByRole('group',{name:'Trend scale',exact:true})).toBeVisible();
 await expect(summary).toBeVisible();
 await replaceLatency({...latencySource,value:null,series:latencySource.series!.map(point=>({...point,value:null}))});
 await expect(detail.getByText('Trend unavailable',{exact:true})).toBeVisible();
 await expect(detail.getByRole('group',{name:'Trend scale',exact:true})).toHaveCount(0);
 await expect(detail.locator('.everyday-trend-line')).toHaveCount(0);
 await expect(comparisonCaption.locator('span')).toHaveText('-26');
 await summary.press('Enter');
 const raw=values.getByRole('table',{name:'Response time source values',exact:true});
 await expect(raw.getByRole('cell')).toHaveText(Array<string>(7).fill('Unavailable'));
 await expect(summary).toBeFocused();
 await expect(latency).toHaveAttribute('aria-selected','true');

 await latency.press('End');
 const cost=comparison.getByRole('tab',{name:'Cost',exact:true});
 await expect(cost).toBeFocused();
 await expect(cost).toHaveAttribute('aria-selected','true');
 await expect(detail).toContainText('Unavailable');
 await expect(detail.getByRole('img')).toHaveCount(0);
 await expect(summary).toHaveCount(0);
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});

type MeasurementMotion={phases:string[];partialHeights:string[];receipts:{insideAction:boolean;duration:number;frames:Keyframe[]}[]};

for(const reducedMotion of ['no-preference','reduce'] as const)test(`desktop saved measurements keep evidence and their preference action in place (${reducedMotion})`,async({page})=>{
 const snapshot=authoredMeasurementsSnapshot();
 let acknowledge!:()=>void;
 const held=new Promise<void>(resolve=>{acknowledge=resolve;});
 const host=await serveTaskFixture(page,snapshot,async()=>{await held;return {accepted:true};});
 await page.emulateMedia({reducedMotion});
 await page.addInitScript(()=>{
  const motion:MeasurementMotion={phases:[],partialHeights:[],receipts:[]};
  Object.assign(window,{measurementMotion:motion});
  new MutationObserver(records=>{
   for(const {target} of records){
    if(!(target instanceof HTMLElement)||!target.matches('.everyday-measurements-region'))continue;
    const phase=target.dataset.motionPhase;
    if(phase&&phase!==motion.phases.at(-1))motion.phases.push(phase);
    if((phase==='opening'||phase==='closing')&&!motion.partialHeights.includes(phase)){
     const height=target.getBoundingClientRect().height;
     const evidenceHeight=target.firstElementChild?.getBoundingClientRect().height??0;
     if(height>1&&height<evidenceHeight-1)motion.partialHeights.push(phase);
    }
   }
  }).observe(document,{subtree:true,attributes:true,attributeFilter:['data-motion-phase','style']});
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(this.closest('.everyday-comparison-footer')&&this.textContent?.trim()==='Preference submitted'&&Array.isArray(frames)){
    motion.receipts.push({insideAction:Boolean(this.closest('button')),duration:Number(animation.effect?.getTiming().duration),frames});
   }
   return animation;
  };
 });
 const recorded=()=>page.evaluate(()=>(window as unknown as {measurementMotion:MeasurementMotion}).measurementMotion);
 await page.setViewportSize({width:1920,height:1080});
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await openApp(page);
 expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);

 const comparison=page.getByRole('region',{name:'Choose a project plan',exact:true});
 await expect(comparison).toBeVisible();
 const table=comparison.getByRole('table',{name:'Compare options',exact:true});
 const button=comparison.getByRole('button',{name:'Measurements',exact:true});
 const disclosure=comparison.locator('.everyday-measurements-region');
 const trigger=await button.count()?button:comparison.locator('.everyday-measurements > summary');
 const detail=comparison.getByRole('region',{name:'Selected statistic',exact:true});
 const footer=comparison.locator('.everyday-comparison-footer');
 const action=footer.getByRole('button');
 const source=comparison.getByText('Source',{exact:true});
 const ready=await action.boundingBox();
 expect(ready).not.toBeNull();
 expect.soft(await button.count(),'Measurements has a keyboard button for the local disclosure').toBe(1);
 expect.soft(await disclosure.count(),'Disclosure exposes the controlled evidence region').toBe(1);
 if(await button.count()){
  await expect(button).toHaveAttribute('aria-expanded','false');
  expect(await button.getAttribute('aria-controls')).toBe(await disclosure.getAttribute('id'));
 }
 await expect(detail).toBeHidden();
 await trigger.press('Enter');
 await expect(detail).toBeVisible();
 if(await button.count())await expect(button).toHaveAttribute('aria-expanded','true');
 expect(await action.boundingBox(),'Opening measurements leaves the decision action anchored').toEqual(ready);

 const requests=comparison.getByRole('tab',{name:'Requests',exact:true});
 const latency=comparison.getByRole('tab',{name:'Response time',exact:true});
 const availability=comparison.getByRole('tab',{name:'Availability',exact:true});
 const cost=comparison.getByRole('tab',{name:'Cost',exact:true});
 for(const [tab,reading] of [[requests,'12,480'],[latency,'184 ms'],[availability,'99.98%'],[cost,'Unavailable']] as const){
  expect.soft((await tab.innerText()).replace(/\s+/g,' ')).toContain(reading);
  if(await button.count())await expect(tab).toHaveAccessibleDescription(reading);
 }
 expect.soft(await comparison.locator('.everyday-stat-label, .everyday-missing-metrics').count(),'Compact readings appear next to the metric choices once').toBe(0);
 await requests.focus();
 await requests.press('End');
 await expect(cost).toBeFocused();
 await expect(cost).toHaveAttribute('aria-selected','true');
 await expect(detail).toContainText('Unavailable');
 await expect(detail.getByRole('img')).toHaveCount(0);
 expect.soft(await detail.getByText('No trend values supplied.',{exact:true}).count()).toBe(0);
 await cost.press('ArrowLeft');
 await expect(availability).toBeFocused();
 await expect(detail.getByRole('img',{name:'Availability trend',exact:true})).toBeVisible();
 expect((await detail.locator('.everyday-trend-line').getAttribute('d'))?.match(/M/g)).toHaveLength(2);
 await availability.press('ArrowLeft');
 await expect(latency).toBeFocused();
 await expect(detail).toContainText('184');
 await expect(detail).toContainText('versus the previous 7 days');
 const rawToggle=detail.getByText('View source values',{exact:true});
 await rawToggle.press('Enter');
 const raw=detail.getByRole('table',{name:'Response time source values',exact:true});
 await expect(raw).toBeVisible();
 for(const [day,reading] of [['Mon','230'],['Tue','215'],['Wed','224'],['Thu','196'],['Fri','200'],['Sat','190'],['Sun','184']]){
  const row=raw.getByRole('row').filter({has:page.getByRole('rowheader',{name:day,exact:true})});
  await expect(row.getByRole('cell',{name:reading,exact:true})).toBeVisible();
 }
 const rawNode=await raw.elementHandle();
 if(await button.count())await expect(disclosure).toHaveAttribute('data-motion-phase','open');
 await trigger.press('Enter');
 await expect(detail).toBeHidden();
 await expect(trigger).toBeFocused();
 if(await button.count())await expect(disclosure).toHaveAttribute('data-motion-phase','closed');
 await trigger.press('Enter');
 await expect(raw).toBeVisible();
 expect(await raw.evaluate((node,prior)=>node===prior,rawNode)).toBe(true);
 await expect(latency).toHaveAttribute('aria-selected','true');
 await rawToggle.press('Enter');
 await source.press('Enter');
 await expect(comparison.getByText('Bundled illustrative plan terms. Selection saves a preference; it does not purchase or activate a service.',{exact:true})).toBeVisible();
 await source.press('Enter');

 await table.getByRole('radio',{name:/^Starter/}).focus();
 await page.keyboard.press('ArrowRight');
 const studio=table.getByRole('radio',{name:/^Studio/});
 await expect(studio).toBeFocused();
 await expect(studio).toHaveAttribute('aria-checked','true');
 await comparison.getByRole('checkbox',{name:'Hide matching values',exact:true}).check();
 await expect(table.getByRole('rowheader',{name:'Exports',exact:true})).toHaveCount(0);
 await expect(table.getByRole('cell',{name:'Email',exact:true})).toBeVisible();
 expect.soft(await footer.getByText('Selected plan',{exact:true}).count()).toBe(0);
 const prior=await action.elementHandle();
 const anchored=await action.boundingBox();
 const sourceBox=await source.boundingBox();
 expect(sourceBox!.x+sourceBox!.width).toBeLessThanOrEqual(anchored!.x);
 expect.soft(Math.abs(sourceBox!.y+sourceBox!.height/2-anchored!.y-anchored!.height/2),'Plan Source is anchored with the preference action').toBeLessThanOrEqual(2);
 const status=comparison.getByRole('status');
 const liveNode=await status.count()?await status.elementHandle():null;
 if(liveNode)await expect(status).toBeEmpty();
 await action.press('Enter');
 await expect(action).toHaveAccessibleName('Submitting…');
 expect.soft(await action.boundingBox(),'Pending action uses the same native rectangle').toEqual(anchored);
 expect.soft(await action.evaluate(node=>node===document.activeElement),'Pending action keeps keyboard focus').toBe(true);
 await page.keyboard.press('Enter');
 acknowledge();
 await expect(footer.getByText('Preference submitted',{exact:true}).first()).toBeVisible();
 expect.soft(await footer.getByRole('button',{name:'Preference submitted',exact:true}).count(),'The original action shows the acknowledgment').toBe(1);
 expect.soft(await action.evaluate((node,original)=>node===original&&node===document.activeElement,prior),'Accepted action remains mounted and focused').toBe(true);
 expect(await action.boundingBox()).toEqual(anchored);
 expect.soft(await status.count(),'One persistent live region announces acceptance').toBe(1);
 if(liveNode){
  await expect(status).toContainText('Preference submitted');
  expect(await status.evaluate((node,original)=>node===original&&node.classList.contains('sr-only'),liveNode)).toBe(true);
  await expect(action).toBeDisabled();
  await expect(footer.locator('.everyday-preference-receipt')).toHaveCount(0);
 }
 await page.keyboard.press('Enter');
 const sameSource=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/snapshot');
 await host.publish();
 await sameSource;
 if(liveNode)await expect(action).toHaveAccessibleName('Preference submitted');
 expect(host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}))).toEqual([{actionId:'choose',payload:{optionId:'studio',label:'Studio'}}]);
 await expect.poll(()=>host.snapshot.userStates[0].values).toMatchObject({metric:'latency',option:{selectedId:'studio',differencesOnly:true}});
 const {phases,partialHeights,receipts}=await recorded();
 if(reducedMotion==='reduce'){
  expect(phases.filter(phase=>phase==='opening'||phase==='closing')).toEqual([]);
  expect(partialHeights).toEqual([]);
 }else{
  expect.soft(phases).toEqual(expect.arrayContaining(['opening','closing']));
  expect.soft(partialHeights).toEqual(['opening','closing']);
 }
 expect.soft(receipts).toEqual([{insideAction:true,duration:reducedMotion==='reduce'?80:160,frames:[{opacity:.45},{opacity:1}]}]);
});

test('desktop measured comparison keeps a longer metric list in the full evidence view',async({page})=>{
 const snapshot=authoredMeasurementsSnapshot();
 const source=snapshot.data.find(row=>row.id==='input-metrics')!;
 const original=source.value as {metrics:{id:string;label:string;value:number|null}[]};
 source.value={...original,metrics:[...original.metrics,{id:'jobs',label:'Queued jobs',value:32,series:[{label:'Mon',value:27},{label:'Sun',value:32}]}]};
 await serveTaskFixture(page,snapshot);
 await page.setViewportSize({width:1920,height:1080});
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await openApp(page);
 const comparison=page.getByRole('region',{name:'Choose a project plan',exact:true});
 await comparison.getByRole('button',{name:'Measurements',exact:true}).press('Enter');
 const tabs=comparison.getByRole('tab');
 await expect(tabs).toHaveText(['Requests','Response time','Availability','Cost','Queued jobs']);
 await comparison.getByRole('tab',{name:'Requests',exact:true}).press('End');
 const jobs=comparison.getByRole('tab',{name:'Queued jobs',exact:true});
 await expect(jobs).toBeFocused();
 await expect(jobs).toHaveAttribute('aria-selected','true');
 const detail=comparison.getByRole('region',{name:'Selected statistic',exact:true});
 await expect(detail.getByText('Queued jobs',{exact:true})).toBeVisible();
 await expect(detail.getByRole('strong')).toHaveText('32');
 await detail.getByText('View source values',{exact:true}).press('Enter');
 const values=detail.getByRole('table',{name:'Queued jobs source values',exact:true});
 await expect(values.getByRole('cell',{name:'27',exact:true})).toBeVisible();
 await expect(values.getByRole('cell',{name:'32',exact:true})).toBeVisible();
});

for(const motion of ['full','reduced','off'] as const)test(`desktop measured preference identifies the submitted plan while another is selected (${motion})`,async({page})=>{
 const snapshot=authoredMeasurementsSnapshot();
 if(motion==='off')snapshot.settings.preferences={motion:'off'};
 await page.emulateMedia({reducedMotion:motion==='reduced'?'reduce':'no-preference'});
 await page.addInitScript(()=>{
  const receipts:{duration:number;frames:Keyframe[]}[]=[];
  Object.assign(window,{pendingPreferenceReceipts:receipts});
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(this.closest('.everyday-measured-action')&&this.textContent?.trim()==='Preference submitted'&&Array.isArray(frames)){
    receipts.push({duration:Number(animation.effect?.getTiming().duration),frames});
   }
   return animation;
  };
 });
 const receipts=()=>page.evaluate(()=>(window as unknown as {pendingPreferenceReceipts:unknown[]}).pendingPreferenceReceipts);
 let release!:()=>void;
 let attempts=0;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const host=await serveTaskFixture(page,snapshot,async()=>{if(++attempts===1)await held;return {accepted:true};});
 const commands=()=>host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({
  actionId:payload.actionId,payload:payload.payload,dataRevisions:payload.dataRevisions,
 }));
 const request=(optionId:string,label:string)=>({actionId:'choose',payload:{optionId,label},dataRevisions:{'input-metrics':1,'input-options':1}});
 await page.setViewportSize({width:1920,height:1080});
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 try{
  await openApp(page);
  expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
  const comparison=page.getByRole('region',{name:'Choose a project plan',exact:true});
  const table=comparison.getByRole('table',{name:'Compare options',exact:true});
  const footer=comparison.locator('.everyday-comparison-footer');
  const action=footer.getByRole('button');
  const proof=footer.getByText('Studio',{exact:true});
  const studio=table.getByRole('radio',{name:/^Studio/}),team=table.getByRole('radio',{name:/^Team/});
  const status=comparison.getByRole('status');
  const visibleProof=()=>proof.evaluateAll(nodes=>nodes.filter(node=>{
   const box=node.getBoundingClientRect(),style=getComputedStyle(node);
   return box.width>1&&box.height>1&&style.visibility==='visible'&&!node.closest('.sr-only');
  }).length);
  await studio.press('Enter');
  await expect(studio).toHaveAttribute('aria-checked','true');
  await expect(action).toHaveAccessibleDescription('Selected plan Studio');
  expect(await visibleProof()).toBe(0);
  await page.evaluate(()=>document.fonts.ready);
  const anchor=(await action.boundingBox())!;
  const original=await action.elementHandle();
  const describedBy=await action.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  const description=await comparison.locator(`[id="${describedBy}"]`).elementHandle();
  const sameAction=async()=>{
   expect(await action.evaluate((node,previous)=>node===previous,original)).toBe(true);
   expect(await action.evaluate((node,previous)=>document.getElementById(node.getAttribute('aria-describedby')!)===previous,description)).toBe(true);
   expect(await action.boundingBox()).toEqual(anchor);
  };

  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Submitting…');
  await expect(action).toBeFocused();
  await expect(action).toBeDisabled();
  await expect(action).toHaveAccessibleDescription('Plan being saved Studio');
  expect(await visibleProof()).toBe(0);
  await sameAction();
  await expect.poll(commands).toEqual([request('studio','Studio')]);
  await action.press('Enter');
  expect(commands()).toEqual([request('studio','Studio')]);

  await studio.press('ArrowRight');
  await expect(team).toHaveAttribute('aria-checked','true');
  await expect(team).toBeFocused();
  await expect(proof).toBeVisible();
  expect(await visibleProof()).toBe(1);
  await expect(action).toHaveAccessibleDescription('Plan being saved Studio');
  expect(await proof.evaluate((node,parent)=>parent!.contains(node),description)).toBe(true);
  await expect(footer.getByText('Submitting…',{exact:true}).filter({visible:true})).toHaveCount(1);
  const proofBox=(await proof.boundingBox())!;
  expect(anchor.x-(proofBox.x+proofBox.width)).toBeGreaterThanOrEqual(0);
  expect(anchor.x-(proofBox.x+proofBox.width)).toBeLessThanOrEqual(16);
  expect(Math.abs(proofBox.y+proofBox.height/2-anchor.y-anchor.height/2)).toBeLessThanOrEqual(3);
  await sameAction();

  await team.press('ArrowLeft');
  await expect(studio).toBeFocused();
  await expect(studio).toHaveAttribute('aria-checked','true');
  expect(await visibleProof()).toBe(0);
  await expect(action).toHaveAccessibleDescription('Plan being saved Studio');
  await studio.press('ArrowRight');
  await expect(team).toBeFocused();
  expect(await visibleProof()).toBe(1);
  const differences=comparison.getByRole('checkbox',{name:'Hide matching values',exact:true});
  await differences.check();
  await expect(table.getByRole('rowheader',{name:'Exports',exact:true})).toHaveCount(0);
  await expect(action).toHaveAccessibleDescription('Plan being saved Studio');
  expect(await visibleProof()).toBe(1);
  await differences.uncheck();
  await team.focus();
  expect(commands()).toEqual([request('studio','Studio')]);

  release();
  await expect(action).toHaveAccessibleName('Save preference');
  await expect(action).toHaveAccessibleDescription('Selected plan Team');
  expect(await visibleProof()).toBe(0);
  await expect(team).toBeFocused();
  await expect(team).toHaveAttribute('aria-checked','true');
  await expect(status).toBeEmpty();
  expect(await receipts()).toEqual([]);
  await sameAction();

  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Preference submitted');
  await expect(action).toHaveAccessibleDescription('Selected plan Team');
  await expect(action).toBeFocused();
  await expect(action).toBeDisabled();
  await expect(status).toHaveText('Preference submitted');
  expect(await visibleProof()).toBe(0);
  await sameAction();
  await action.press('Enter');
  expect(commands()).toEqual([request('studio','Studio'),request('team','Team')]);
  expect(await receipts()).toEqual(motion==='off'?[]:[{duration:motion==='reduced'?80:160,frames:[{opacity:.45},{opacity:1}]}]);
 }finally{release();}
});

test('desktop measured preference ignores a reply for replaced facts and can retry the current choice',async({page})=>{
 const snapshot=authoredMeasurementsSnapshot();
 let releasePrior!:()=>void;
 const held=new Promise<void>(resolve=>{releasePrior=resolve;});
 let attempts=0;
 const host=await serveTaskFixture(page,snapshot,async()=>{
  attempts+=1;
  if(attempts===1)await held;
  if(attempts===2)throw new Error('The preference host rejected this attempt.');
  return {accepted:true};
 });
 await page.setViewportSize({width:1920,height:1080});
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await openApp(page);
 const comparison=page.getByRole('region',{name:'Choose a project plan',exact:true});
 const table=comparison.getByRole('table',{name:'Compare options',exact:true});
 const footer=comparison.locator('.everyday-comparison-footer');
 const action=footer.getByRole('button');
 const proof=footer.getByText('Studio',{exact:true});
 const studio=table.getByRole('radio',{name:/^Studio/}),team=table.getByRole('radio',{name:/^Team/});
 await studio.click();
 await action.press('Enter');
 await expect(action).toHaveAccessibleName('Submitting…');
 await expect.poll(()=>attempts).toBe(1);
 await studio.press('ArrowRight');
 await expect(team).toHaveAttribute('aria-checked','true');
 await expect(proof).toBeVisible();
 await expect(action).toHaveAccessibleDescription('Plan being saved Studio');
 const original=snapshot.data.find(row=>row.id==='input-options')!.value as {options:{id:string;values:Record<string,unknown>}[]};
 host.setInput('options',{...original,options:original.options.map(option=>option.id==='studio'?{...option,values:{...option.values,price:19}}:option)});
 await host.publish();
 await expect(table.getByRole('cell',{name:'19',exact:true})).toBeVisible();
 await expect(team).toHaveAttribute('aria-checked','true');
 await expect(action).toHaveAccessibleName('Save preference');
 await expect(action).toHaveAccessibleDescription('Selected plan Team');
 await expect(proof).toBeHidden();
 await studio.press('Enter');
 await expect(studio).toHaveAttribute('aria-checked','true');
 await action.focus();
 const priorResponse=page.waitForResponse(response=>{
  return new URL(response.url()).pathname==='/api/commands'&&response.request().postDataJSON().type==='action.submit';
 });
 releasePrior();
 await priorResponse;
 await expect(action).toHaveAccessibleName('Save preference');
 await expect(action).toBeFocused();
 await expect(action).toBeEnabled();
 await action.press('Enter');
 await expect(comparison.getByText('The preference host rejected this attempt.',{exact:true})).toBeVisible();
 await expect(action).toBeFocused();
 await expect(action).toBeEnabled();
 await action.press('Enter');
 await expect(action).toHaveAccessibleName('Preference submitted');
 await expect(comparison.getByText('The preference host rejected this attempt.',{exact:true})).toHaveCount(0);
 await expect(action).toBeFocused();
 await expect(action).toBeDisabled();
 await action.press('Enter');
 const submits=host.commands.filter(command=>command.type==='action.submit');
 expect(submits.map(({payload})=>({actionId:payload.actionId,payload:payload.payload,dataRevisions:payload.dataRevisions}))).toEqual([
  {actionId:'choose',payload:{optionId:'studio',label:'Studio'},dataRevisions:{'input-metrics':1,'input-options':1}},
  {actionId:'choose',payload:{optionId:'studio',label:'Studio'},dataRevisions:{'input-metrics':1,'input-options':2}},
  {actionId:'choose',payload:{optionId:'studio',label:'Studio'},dataRevisions:{'input-metrics':1,'input-options':2}},
 ]);
});

test('comparison keeps its sourced observations and selected column visible after acknowledging a preference', async ({page}) => {
 const snapshot = taskFixture({root:'comparison',elements:{comparison:{
   type:'Comparison',props:{dataBinding:'plans',stateKey:'plan',measurements:{dataBinding:'metrics',stateKey:'metric'},actionId:'ask',actionLabel:'Save preference'},
 }}},{plans:choices,metrics});
 const host = await serveTaskFixture(page,snapshot);
 await page.setViewportSize({width:1920,height:1080});
 await openApp(page);
 const table = page.getByRole('table',{name:'Compare options',exact:true});
 const observations = page.getByRole('region',{name:'Selected statistic',exact:true});
 const propose=page.getByRole('button',{name:'Save preference',exact:true});
 await expect(table).toBeVisible();
 await expect(propose).toBeInViewport();
 await expect(observations).toBeHidden();
 await page.getByRole('button',{name:'Measurements',exact:true}).click();
 await expect(observations).toContainText('184');
 await page.getByRole('tab',{name:'Error budget',exact:true}).click();
 await expect(observations).toContainText('Unavailable');
 await table.getByRole('radio',{name:/^Team/}).click();
 await page.getByRole('button',{name:'Save preference',exact:true}).click();
 await expect(page.getByRole('button',{name:'Preference submitted',exact:true})).toBeVisible();
 await expect(observations).toContainText('Unavailable');
 expect(host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({optionId:'large',label:'Team'});
});

type CredentialMotion='full'|'reduced'|'off';
type CredentialCue={label:string;duration:number;frames:Keyframe[]};

function credentialResponse(){
 let resolve!:()=>void;
 const pending=new Promise<void>(release=>{resolve=release;});
 return {pending,resolve};
}

async function authoredCredentialFixture(page:Page,motion:CredentialMotion){
 const scene=taskDesignScenes().find(item=>item.id==='private-entry')!;
 const snapshot=taskFixture(scene.spec,scene.inputs,scene.values);
 snapshot.settings.theme='dark';
 if(motion==='off')snapshot.settings.preferences={motion:'off'};
 snapshot.artifacts[0].title=scene.title;
 snapshot.messages[0].content=scene.request;
 snapshot.messages[0].role='user';
 snapshot.threads[0].title=scene.threadTitle??scene.title;
 snapshot.threads[0].projectName='Task-specific interface review';
 const host=await serveTaskFixture(page,snapshot);
 const checking=credentialResponse(),saving=credentialResponse(),removing=credentialResponse();
 let metadata={present:false,version:0,expiresAt:null as number|null};
 const checks:{revision:string|null;thread:string|null}[]=[];
 const writes:{method:string;body:Record<string,unknown>}[]=[];
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await page.route('**/api/artifacts/task-surface/credentials/projectApiToken*',async route=>{
  const method=route.request().method();
  if(method==='GET'){
   const query=new URL(route.request().url()).searchParams;
   checks.push({revision:query.get('artifactRevision'),thread:query.get('threadId')});
   await checking.pending;
   return route.fulfill({json:metadata});
  }
  if(method!=='PUT'&&method!=='DELETE')return route.fulfill({status:405});
  writes.push({method,body:route.request().postDataJSON() as Record<string,unknown>});
  await (method==='PUT'?saving.pending:removing.pending);
  metadata={present:method==='PUT',version:metadata.version+1,expiresAt:method==='PUT'?Date.now()+3600000:null};
  return route.fulfill({json:metadata});
 });
 await page.setViewportSize({width:1920,height:1080});
 await page.emulateMedia({reducedMotion:motion==='reduced'?'reduce':'no-preference'});
 return {host,checking,saving,removing,checks,writes};
}

for(const motion of ['full','reduced','off'] as const)test(`desktop private credential receipt keeps its keyboard action through scoped writes (${motion})`,async({page})=>{
 const {host,checking,saving,removing,checks,writes}=await authoredCredentialFixture(page,motion);
 await page.addInitScript(()=>{
  const samples:CredentialCue[]=[];
  Object.assign(window,{credentialCues:samples});
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(this.matches('.credential-status')&&Array.isArray(frames))samples.push({label:this.textContent??'',duration:Number(animation.effect?.getTiming().duration),frames});
   return animation;
  };
 });
 const cues=()=>page.evaluate(()=>(window as unknown as {credentialCues:CredentialCue[]}).credentialCues);
 try{
  await openApp(page);
  expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
  const area=page.locator('.credential-entry');
  const group=area.getByRole('group',{name:'Local host storage',exact:true});
  const status=group.getByRole('status');
  const field=group.getByLabel('Project API token',{exact:true});
  const save=group.getByRole('button',{name:'Save token',exact:true});
  const replace=group.getByRole('button',{name:'Replace token',exact:true});
  const remove=group.getByRole('button',{name:'Remove token',exact:true});
  await expect(status).toHaveText('Checking private token…');
  await expect(field).toBeDisabled();
  checking.resolve();
  await expect(status).toHaveText('No token saved');
  await expect(field).toBeEnabled();
  expect.soft(await area.getByText('Local host',{exact:true}).count(),'The panel does not repeat the local host label').toBe(0);
  expect.soft(await area.getByText('Project API',{exact:true}).count(),'The authored field already names its service').toBe(0);
  await expect(area.getByText(/memory.*(?:one hour|1 hour).*restart/i)).toHaveCount(1);
  await expect(field).toHaveAccessibleDescription(/memory.*(?:one hour|1 hour).*restart/i);
  const originalGroup=await group.elementHandle(),originalField=await field.elementHandle(),originalStatus=await status.elementHandle();
  const sentinel='SYNTHETIC_ONLY_R28_PRIVATE_UI';
  const cancelled='SYNTHETIC_ONLY_R28_CANCELLED';
  await expect(field).toHaveAttribute('type','password');
  await field.fill(sentinel);
  await group.getByRole('button',{name:'Show token',exact:true}).press('Enter');
  await expect(field).toHaveAttribute('type','text');
  await group.getByRole('button',{name:'Hide token',exact:true}).press('Enter');
  await expect(field).toHaveAttribute('type','password');
  const saveNode=await save.elementHandle(),saveBox=await save.boundingBox();
  await save.press('Enter');
  await expect.poll(()=>writes.length).toBe(1);
  expect.soft(await status.innerText()).toBe('Saving token…');
  expect.soft(await save.evaluate((el,prior)=>el===prior&&el===document.activeElement,saveNode),'The original save button owns pending keyboard focus').toBe(true);
  expect(await save.boundingBox()).toEqual(saveBox);
  expect.soft(await save.getAttribute('aria-disabled')).toBe('true');
  expect.soft(await field.evaluate((input:HTMLInputElement)=>({disabled:input.disabled,readOnly:input.readOnly}))).toEqual({disabled:false,readOnly:true});
  await expect(field).toHaveValue('');
  await page.keyboard.press('Enter');
  expect(await cues()).toEqual([]);
  saving.resolve();
  await expect(status).toHaveText('Saved for this host session');
  await expect(replace).toBeFocused();
  await expect(field).toBeHidden();
  await expect(area.locator('.credential-identity').getByText('Project API token',{exact:true})).toBeVisible();
  const replaceBox=await replace.boundingBox();
  expect.soft(Math.abs(saveBox!.y-replaceBox!.y),'The action rail stays anchored after save').toBeLessThanOrEqual(3);
  await replace.press('Enter');
  await expect(field).toBeFocused();
  await field.fill(cancelled);
  await group.getByRole('button',{name:'Cancel',exact:true}).press('Enter');
  await expect(replace).toBeFocused();
  await expect(field).toHaveValue('');
  const removeNode=await remove.elementHandle(),removeBox=await remove.boundingBox();
  await remove.press('Enter');
  await expect.poll(()=>writes.length).toBe(2);
  expect.soft(await status.innerText()).toBe('Removing token…');
  expect.soft(await remove.evaluate((el,prior)=>el===prior&&el===document.activeElement,removeNode),'The original remove button owns pending keyboard focus').toBe(true);
  expect(await remove.boundingBox()).toEqual(removeBox);
  expect.soft(await remove.getAttribute('aria-disabled')).toBe('true');
  await page.keyboard.press('Enter');
  removing.resolve();
  await expect(status).toHaveText('No token saved');
  await expect(field).toHaveValue('');
  await expect(field).toHaveAttribute('type','password');
  expect.soft(await field.evaluate((el,prior)=>el===prior&&el===document.activeElement,originalField),'After removal the original cleared password field gets focus').toBe(true);
  expect.soft(Math.abs((await save.boundingBox())!.y-saveBox!.y),'The action rail returns to its original desktop baseline').toBeLessThanOrEqual(3);
  expect(await group.evaluate((el,prior)=>el===prior,originalGroup)).toBe(true);
  expect(await status.evaluate((el,prior)=>el===prior,originalStatus)).toBe(true);
  expect(checks[0]).toEqual({revision:'1',thread:'task-thread'});
  expect(writes).toEqual([{method:'PUT',body:{threadId:'task-thread',artifactRevision:1,version:0,token:sentinel}},
   {method:'DELETE',body:{threadId:'task-thread',artifactRevision:1,version:1}}]);
  const ordinary=JSON.stringify([host.commands,host.snapshot]),browserStorage=await credentialBrowserStorage(page);
  for(const value of [sentinel,cancelled]){
   expect(ordinary).not.toContain(value);
   expect(browserStorage).not.toContain(value);
  }
  expect(host.commands.filter(command=>command.type==='action.submit')).toEqual([]);
  const duration=motion==='reduced'?80:160;
  await expect.poll(cues).toEqual(motion==='off'?[]:['Saved for this host session','No token saved'].map(label=>({label,duration,frames:[{opacity:.45},{opacity:1}]})));
 }finally{checking.resolve();saving.resolve();removing.resolve();}
});

test('desktop private credential acknowledgment respects focus moved outside the control',async({page})=>{
 const {checking,saving,removing,writes}=await authoredCredentialFixture(page,'full');
 const group=page.getByRole('group',{name:'Local host storage',exact:true});
 const field=group.getByLabel('Project API token',{exact:true});
 const outside=page.getByRole('button',{name:'Settings',exact:true});
 try{
  await openApp(page);
  checking.resolve();
  await expect(field).toBeEnabled();
  const original=await field.elementHandle();
  await field.fill('SYNTHETIC_ONLY_R28_FOCUS');
  await field.press('Enter');
  await expect.poll(()=>writes.length).toBe(1);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await expect(field).toHaveAttribute('readonly','');
  await outside.focus();
  saving.resolve();
  await expect(group.getByRole('status')).toHaveText('Saved for this host session');
  await expect(outside).toBeFocused();
  await group.getByRole('button',{name:'Remove token',exact:true}).press('Enter');
  await expect.poll(()=>writes.length).toBe(2);
  await outside.focus();
  removing.resolve();
  await expect(group.getByRole('status')).toHaveText('No token saved');
  await expect(outside).toBeFocused();
  await expect(field).toHaveValue('');
  expect(await field.evaluate((node,prior)=>node===prior,original)).toBe(true);
 }finally{checking.resolve();saving.resolve();removing.resolve();}
});

test('the credential scope panel retains its identity across local save and removal', async ({page}) => {
 await credentials(page,{receipt:true});
 const scope = page.getByRole('group',{name:'Local host storage',exact:true});
 const original = await scope.elementHandle();
 await expect(page.locator('.credential-entry').getByText('Example project API',{exact:true})).toBeVisible();
 await expect(scope).toContainText('No token saved');
 await scope.getByLabel('Project API token',{exact:true}).fill('SYNTHETIC-ONLY-receipt');
 await scope.getByRole('button',{name:'Save token',exact:true}).click();
 await expect(scope).toContainText('Saved for this host session');
 await expect(scope.getByLabel('Project API token',{exact:true})).toHaveValue('');
 await expect(scope.getByLabel('Project API token',{exact:true})).toBeHidden();
 await scope.getByRole('button',{name:'Replace token',exact:true}).click();
 await expect(scope.getByLabel('Project API token',{exact:true})).toBeFocused();
 await scope.getByRole('button',{name:'Cancel',exact:true}).click();
 await scope.getByRole('button',{name:'Remove token',exact:true}).click();
 await expect(scope).toContainText('No token saved');
 expect(await scope.evaluate((node,prior)=>node===prior,original)).toBe(true);
});

function authoredPlaceSnapshot(){
 const scene=taskDesignScenes().find(item=>item.id==='place-comparison')!;
 const snapshot=taskFixture(scene.spec,scene.inputs,scene.values);
 snapshot.artifacts[0].title=scene.title;
 snapshot.artifacts[0].actions.proposePlace={kind:'agent'};
 return {snapshot,scene};
}

async function openPlaceComparison(page:Page){
 await page.setViewportSize({width:1920,height:1080});
 expect(await page.evaluate(()=>devicePixelRatio)).toBe(1);
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await openApp(page);
}

type PlaceMotion={target:'selection'|'receipt';text:string;duration:number;properties:string[]};
async function recordPlaceMotion(page:Page){
 await page.addInitScript(()=>{
  const original=Element.prototype.animate;
  const samples:PlaceMotion[]=[];
  Object.assign(window,{placeMotion:samples});
  Element.prototype.animate=function(frames,options){
   const animation=original.call(this,frames,options);
   const target=this.matches('.everyday-diff [role="columnheader"]')?'selection':this.matches('.everyday-preference-receipt,.everyday-place-action[data-phase="sent"] [data-active]')?'receipt':undefined;
   if(target&&Array.isArray(frames))samples.push({target,text:this.textContent??'',duration:Number(animation.effect?.getTiming().duration),properties:[...new Set(frames.flatMap(frame=>Object.keys(frame)))]});
   return animation;
  };
 });
 return ()=>page.evaluate(()=>(window as unknown as {placeMotion:PlaceMotion[]}).placeMotion);
}

for(const policy of ['full','reduced'] as const)test(`the authored place comparison keeps evidence and its proposal anchored with ${policy} motion`,async({page})=>{
 const {snapshot}=authoredPlaceSnapshot();
 const host=await serveTaskFixture(page,snapshot);
 await page.emulateMedia({reducedMotion:policy==='reduced'?'reduce':'no-preference'});
 const recorded=await recordPlaceMotion(page);
 await openPlaceComparison(page);
 const map=page.getByRole('region',{name:'Places and route',exact:true});
 const table=page.getByRole('table',{name:'Compare options',exact:true});
 const details=map.locator('summary:not([inert] *)').filter({hasText:/^Place details$/});
 const source=map.locator('summary').filter({hasText:/^Source$/});
 const boatPin=map.getByRole('button',{name:'Select The Boathouse',exact:true});
 const coffeePin=map.getByRole('button',{name:'Select Lumen Coffee',exact:true});
 const boatOption=table.getByRole('radio',{name:'The Boathouse',exact:true});
 const coffeeOption=table.getByRole('radio',{name:'Lumen Coffee',exact:true});
 const footer=page.locator('.everyday-comparison-footer');
 const proposal=footer.getByRole('button',{name:'Propose place',exact:true});
 const accepted=footer.getByRole('button',{name:'Place proposed',exact:true});
 const receipt=accepted.locator('[data-active]');
 await expect(proposal).toBeEnabled();
 const initial=(await proposal.boundingBox())!;
 const initialCoffeePin=(await coffeePin.boundingBox())!;
 await expect(map.getByLabel('Place carousel',{exact:true})).toHaveCount(0);
 await expect(map.getByRole('button',{name:/^(Previous|Next) place$/})).toHaveCount(0);
 await expect(map.getByText('Places along the route',{exact:true})).toHaveCount(0);
 await expect(map.getByRole('group',{name:'Map style',exact:true})).toBeVisible();
 await expect(footer.getByText('Selected place',{exact:true})).toHaveCount(0);
 const detailsBox=(await details.boundingBox())!;
 const sourceBox=(await source.boundingBox())!;
 expect(Math.abs(sourceBox.y-detailsBox.y)).toBeLessThanOrEqual(1);
 const evidenceGap=sourceBox.x-detailsBox.x-detailsBox.width;
 expect(evidenceGap).toBeGreaterThanOrEqual(0);
 expect(evidenceGap,'Related map disclosures stay together at native desktop width').toBeLessThanOrEqual(20);
 expect(await recorded()).toEqual([]);

 await coffeePin.focus();
 await page.keyboard.press('Tab');
 await expect(details).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(map.getByText('Bakery café',{exact:true})).toBeVisible();
 await expect(map.getByText('West entrance',{exact:true})).toBeVisible();
 await expect(map.getByText('Bright tables · Outlets · Good espresso',{exact:true})).toBeVisible();
 await page.keyboard.press('Tab');
 await expect(source).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(map.getByText('Bundled illustrative locations and routes; not live places or routing.',{exact:true})).toBeVisible();
 expect(await proposal.boundingBox(),'Opening map evidence leaves the comparison action anchored').toEqual(initial);
 expect(await coffeePin.boundingBox()).toEqual(initialCoffeePin);
 await source.press('Enter');
 await details.press('Enter');
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);

 await boatPin.click();
 await expect(boatPin).toBeFocused();
 await expect(boatOption).toHaveAttribute('aria-checked','true');
 await boatOption.focus();
 await page.keyboard.press('ArrowLeft');
 await expect(coffeeOption).toBeFocused();
 await expect(coffeeOption).toHaveAttribute('aria-checked','true');
 await expect(coffeePin).toHaveAttribute('aria-pressed','true');
 await expect(coffeePin.locator('.task-map-point-label')).toBeVisible();
 expect(await coffeePin.boundingBox()).toEqual(initialCoffeePin);
 await expect(table.getByRole('cell',{name:'Coffee shop',exact:true})).toBeVisible();
 await expect(table.getByRole('cell',{name:'North entrance',exact:true})).toBeVisible();
 await expect(table.getByRole('cell',{name:'Fast Wi-Fi · Outlets · Open late',exact:true})).toBeVisible();
 await expect(footer.getByText('Lumen Coffee',{exact:true})).toHaveCount(0);
 await expect(proposal).toHaveAccessibleDescription('Selected place Lumen Coffee');
 await expect.poll(()=>host.snapshot.userStates[0].values.selectedPlace).toBe('lumen');
 await expect.poll(async()=>(await recorded()).map(item=>[item.target,item.text])).toEqual([['selection','The Boathouse'],['selection','Lumen Coffee']]);

 expect(await proposal.boundingBox()).toEqual(initial);
 await proposal.click();
 await expect(receipt).toHaveText('Place proposed');
 await expect(receipt).toBeVisible();
 await expect(accepted).toBeDisabled();
 await expect(accepted).toBeFocused();
 await expect(footer.locator('.everyday-preference-receipt')).toHaveCount(0);
 expect(await accepted.boundingBox(),'An accepted proposal leaves its button at the same native coordinates').toEqual(initial);
 await expect(coffeePin).toHaveAttribute('aria-pressed','true');
 await expect(coffeeOption).toHaveAttribute('aria-checked','true');
 const submits=host.commands.filter(command=>command.type==='action.submit');
 expect(submits.map(({payload})=>({actionId:payload.actionId,payload:payload.payload}))).toEqual([{actionId:'proposePlace',payload:{optionId:'lumen',label:'Lumen Coffee'}}]);
 await expect.poll(async()=>(await recorded()).map(item=>[item.target,item.text])).toEqual([['selection','The Boathouse'],['selection','Lumen Coffee'],['receipt','Place proposed']]);
 for(const cue of await recorded()){
  expect(cue.properties).toEqual(['opacity']);
  expect(cue.duration).toBeGreaterThan(0);
  if(policy==='reduced')expect(cue.duration).toBeLessThanOrEqual(80);
  else expect(cue.duration).toBeGreaterThan(80);
 }
});

for(const policy of ['full','reduced','off'] as const)test(`the authored place comparison keeps the held proposal attributed to Fern & Fig (${policy})`,async({page})=>{
 const {snapshot}=authoredPlaceSnapshot();
 snapshot.settings.preferences={motion:policy==='full'?'system':policy};
 await page.emulateMedia({reducedMotion:'no-preference'});
 const recorded=await recordPlaceMotion(page);
 let accept!:()=>void;
 const hold=new Promise<void>(resolve=>{accept=resolve;});
 const host=await serveTaskFixture(page,snapshot,async()=>{await hold;return {accepted:true};});
 await openPlaceComparison(page);
 const map=page.getByRole('region',{name:'Places and route',exact:true});
 const table=page.getByRole('table',{name:'Compare options',exact:true});
 const footer=page.locator('.everyday-comparison-footer');
 const proposal=footer.getByRole('button',{name:'Propose place',exact:true});
 const action=footer.locator('button');
 const fernPin=map.getByRole('button',{name:'Select Fern & Fig',exact:true});
 const fern=table.getByRole('radio',{name:'Fern & Fig',exact:true});
 const lumen=table.getByRole('radio',{name:'Lumen Coffee',exact:true});
 const receipt=action.locator('[data-active]').filter({hasText:/^Place proposed$/});
 const pendingVenue=footer.locator('p > strong');
 const status=footer.getByRole('status');
 const submissions=()=>host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
 const expected=[{actionId:'proposePlace',payload:{optionId:'fern',label:'Fern & Fig'}}];
 await expect(fern).toHaveAttribute('aria-checked','true');
 await expect(fernPin).toHaveAttribute('aria-pressed','true');
 await expect(footer.getByText('Fern & Fig',{exact:true})).toHaveCount(0);
 await expect(action).toHaveAccessibleDescription('Selected place Fern & Fig');
 await expect(status).toHaveText('');
 const originalStatus=await status.elementHandle();
 await page.evaluate(()=>document.fonts.ready);
 const initial=(await action.boundingBox())!;
 const mounted=await action.elementHandle();
 try{
  await proposal.press('Enter');
  await expect(action).toHaveAccessibleName('Submitting…');
  await expect(action).toBeFocused();
  await expect(action).toHaveAttribute('aria-disabled','true');
  await expect(action).toHaveAttribute('aria-busy','true');
  await expect(pendingVenue).toHaveText('Fern & Fig');
  expect(await action.evaluate(node=>(node as HTMLButtonElement).disabled)).toBe(false);
  expect(await action.boundingBox(),'The pending proposal keeps its ready-state box').toEqual(initial);
  expect(await action.evaluate((node,first)=>node===first,mounted)).toBe(true);
  await expect.poll(submissions).toEqual(expected);
  await page.keyboard.press('Enter');

  await lumen.press('Enter');
  await expect(lumen).toBeFocused();
  await expect(lumen).toHaveAttribute('aria-checked','true');
  await expect(map.getByRole('button',{name:'Select Lumen Coffee',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(table.getByRole('cell',{name:'North entrance',exact:true})).toBeVisible();
  await expect(pendingVenue).toHaveCount(1);
  await expect(pendingVenue).toBeVisible();
  await expect(footer.getByText('Lumen Coffee',{exact:true})).toHaveCount(0);
  await expect(action).toHaveAccessibleDescription('Proposing Fern & Fig');
  const heldPosition=await pendingVenue.evaluate(node=>{
   const button=node.closest('footer')!.querySelector('button')!.getBoundingClientRect();
   const text=document.createRange();
   text.selectNodeContents(node);
   const venue=text.getBoundingClientRect();
   return {gap:button.left-venue.right,centerDelta:Math.abs(button.top+button.height/2-venue.top-venue.height/2)};
  });
  expect(heldPosition.gap).toBeGreaterThanOrEqual(0);
  expect(heldPosition.gap,'The rendered venue name stays beside its submitting action').toBeLessThanOrEqual(20);
  expect(heldPosition.centerDelta).toBeLessThanOrEqual(2);
  expect(await action.boundingBox()).toEqual(initial);
  expect(await action.evaluate((node,first)=>node===first,mounted)).toBe(true);
  expect(submissions()).toEqual(expected);
 }finally{accept();}

 await expect(proposal).toBeEnabled();
 await expect(lumen).toBeFocused();
 await expect(footer.getByText('Lumen Coffee',{exact:true})).toHaveCount(0);
 await expect(pendingVenue).toHaveCount(0);
 await expect(action).toHaveAccessibleDescription('Selected place Lumen Coffee');
 await expect(status).toHaveText('');
 await expect(receipt).toHaveCount(0);
 expect(await action.boundingBox()).toEqual(initial);
 expect((await recorded()).filter(cue=>cue.target==='receipt')).toEqual([]);
 await fernPin.press('Enter');
 await expect(fernPin).toBeFocused();
 await expect(fernPin).toHaveAttribute('aria-pressed','true');
 await expect(fern).toHaveAttribute('aria-checked','true');
 await expect(receipt).toHaveCount(1);
 await expect(receipt).toBeVisible();
 await expect(action).toHaveAccessibleName('Place proposed');
 await expect(action).toHaveAccessibleDescription('Selected place Fern & Fig');
 await expect(status).toHaveText('Place proposed');
 expect(await status.evaluate((node,first)=>node===first,originalStatus)).toBe(true);
 await expect(action).toBeDisabled();
 await expect(pendingVenue).toHaveCount(0);
 await expect(footer.locator('.everyday-preference-receipt')).toHaveCount(0);
 expect(await action.boundingBox()).toEqual(initial);
 expect(await action.evaluate((node,first)=>node===first,mounted)).toBe(true);
 expect(submissions()).toEqual(expected);
 if(policy==='off')expect(await recorded()).toEqual([]);
 else{
  await expect.poll(async()=>(await recorded()).filter(cue=>cue.target==='receipt').map(cue=>cue.text)).toEqual(['Place proposed']);
  const cues=await recorded();
  expect(cues.filter(cue=>cue.target==='selection').map(cue=>cue.text)).toEqual(['Lumen Coffee','Fern & Fig']);
  for(const cue of cues){
   expect(cue.properties).toEqual(['opacity']);
   expect(cue.duration).toBeGreaterThan(0);
   if(policy==='reduced')expect(cue.duration).toBeLessThanOrEqual(80);
   else expect(cue.duration).toBeGreaterThan(80);
  }
 }
});

test('the compact place comparison preserves an authored ready label through its receipt',async({page})=>{
 const {snapshot,scene}=authoredPlaceSnapshot();
 const comparison=Object.values(scene.spec.elements).find(element=>element.type==='Comparison')!;
 const label='Request a venue review';
 comparison.props.actionLabel=label;
 snapshot.settings.preferences={motion:'off'};
 const host=await serveTaskFixture(page,snapshot);
 await openPlaceComparison(page);
 const footer=page.locator('.everyday-comparison-footer');
 const action=footer.locator('button');
 await expect(action).toHaveAccessibleName(label);
 await expect(footer.getByText('Fern & Fig',{exact:true})).toHaveCount(0);
 const original=await action.elementHandle();
 const box=await action.boundingBox();
 await action.press('Enter');
 await expect(action).toHaveAccessibleName('Place proposed');
 await expect(action.locator('[data-active]')).toHaveText('Place proposed');
 await expect(action).toBeFocused();
 expect(await action.boundingBox()).toEqual(box);
 expect(await action.evaluate((node,first)=>node===first,original)).toBe(true);
 const submissions=host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
 expect(submissions).toEqual([{actionId:'proposePlace',payload:{optionId:'fern',label:'Fern & Fig'}}]);

 await page.getByRole('radio',{name:'Lumen Coffee',exact:true}).press('Enter');
 await expect(action).toHaveAccessibleName(label);
 await expect(action).toHaveAccessibleDescription('Selected place Lumen Coffee');
 await expect(action).toBeEnabled();
 await expect(footer.getByText('Lumen Coffee',{exact:true})).toHaveCount(0);
 expect(await action.boundingBox()).toEqual(box);
 expect(await action.evaluate((node,first)=>node===first,original)).toBe(true);
});

test('the authored place comparison keeps the registered request on the ordinary proposal flow',async({page})=>{
 const {snapshot}=authoredPlaceSnapshot();
 snapshot.artifacts[0].actions.proposePlace={kind:'request',requestId:'fixture-place-review',requestRevision:1};
 let accept!:()=>void;
 const hold=new Promise<void>(resolve=>{accept=resolve;});
 const host=await serveTaskFixture(page,snapshot,async()=>{await hold;return {accepted:true};});
 await openPlaceComparison(page);
 const footer=page.locator('.everyday-comparison-footer');
 const submits=()=>host.commands.filter(command=>command.type==='action.submit').map(({payload})=>payload.payload);
 try{
  await expect(footer.locator('p > strong')).toHaveText('Fern & Fig');
  await footer.getByRole('button',{name:'Propose place',exact:true}).press('Enter');
  const action=footer.getByRole('button',{name:'Submitting…',exact:true});
  await expect(action).toBeDisabled();
  expect(await action.evaluate(node=>(node as HTMLButtonElement).disabled)).toBe(true);
  await expect.poll(submits).toEqual([{optionId:'fern',label:'Fern & Fig'}]);
 }finally{accept();}
 await expect(footer.locator('.everyday-preference-receipt')).toHaveText('Place proposed');
 await expect(footer.getByRole('button',{name:'Propose place',exact:true})).toBeDisabled();
 await expect(footer.getByRole('button',{name:'Place proposed',exact:true})).toHaveCount(0);
 await page.getByRole('radio',{name:'Lumen Coffee',exact:true}).press('Enter');
 await expect(footer.getByRole('button',{name:'Propose place',exact:true})).toBeEnabled();
 await expect(footer.getByText('Place proposed',{exact:true})).toHaveCount(0);
});

test('the authored place comparison keeps mounted evidence and rejects a stale proposal receipt',async({page})=>{
 const {snapshot,scene}=authoredPlaceSnapshot();
 let accept!:()=>void;
 const pending=new Promise<void>(resolve=>{accept=resolve;});
 const host=await serveTaskFixture(page,snapshot,async()=>{await pending;return {accepted:true};});
 await openPlaceComparison(page);
 const map=page.getByRole('region',{name:'Places and route',exact:true});
 const table=page.getByRole('table',{name:'Compare options',exact:true});
 const pin=map.getByRole('button',{name:'Select Fern & Fig',exact:true});
 const details=map.getByText('Place details',{exact:true});
 const proposal=page.getByRole('button',{name:'Propose place',exact:true});
 await details.click();
 await expect(map.getByText('West entrance',{exact:true})).toBeVisible();
 const mountedDetails=await details.elementHandle();
 const mountedTable=await table.elementHandle();
 const mountedMap=await map.elementHandle();
 try{
  await proposal.click();
  await expect(page.getByRole('button',{name:'Submitting…',exact:true})).toBeDisabled();
  const facts=structuredClone(scene.inputs.placeFacts) as {options:Array<{id:string;label:string;values:Record<string,string>}>};
  host.setInput('placeFacts',{...facts,options:facts.options.map(item=>item.id==='fern'?{...item,values:{...item.values,arrival:'Use the north gate'}}:item)});
  await host.publish();
  await expect(table.getByRole('cell',{name:'Use the north gate',exact:true})).toBeVisible();
  expect(await map.evaluate((node,prior)=>node===prior,mountedMap)).toBe(true);
  expect(await details.evaluate((node,prior)=>node===prior,mountedDetails)).toBe(true);
  await expect(map.getByText('West entrance',{exact:true})).toBeVisible();
 }finally{accept();}
 await expect(proposal).toBeEnabled();
 await expect(page.getByRole('button',{name:'Place proposed',exact:true})).toHaveCount(0);
 await expect(page.locator('.everyday-comparison-footer .everyday-preference-receipt')).toHaveCount(0);
 expect(host.commands.filter(command=>command.type==='action.submit').map(({payload})=>payload.payload)).toEqual([{optionId:'fern',label:'Fern & Fig'}]);

 const current=host.snapshot.data.find(item=>item.id==='input-placeFacts')!.value as {options:Array<{id:string;label:string}>};
 await pin.focus();
 host.setInput('placeFacts',{...current,options:current.options.map(item=>item.id==='fern'?{...item,label:'A different display label'}:item)});
 await host.publish();
 await expect(table.getByRole('radio',{name:'A different display label',exact:true})).toBeVisible();
 await expect(map.getByLabel('Place carousel',{exact:true})).toBeVisible();
 await expect(map.getByRole('button',{name:'Next place',exact:true})).toBeVisible();
 expect(await map.evaluate((node,prior)=>node===prior,mountedMap)).toBe(true);
 expect(await table.evaluate((node,prior)=>node===prior,mountedTable)).toBe(true);
 await expect(pin).toBeFocused();
 await expect(pin).toHaveAttribute('aria-pressed','true');
 await expect(page.getByRole('button',{name:'Place proposed',exact:true})).toHaveCount(0);
 await expect(page.locator('.everyday-comparison-footer .everyday-preference-receipt')).toHaveCount(0);

 host.setInput('placeFacts',{...current,options:current.options.filter(item=>item.id!=='fern')});
 await host.publish();
 await expect(table.getByRole('radio',{name:'Fern & Fig',exact:true})).toHaveCount(0);
 await expect(map.getByLabel('Place carousel',{exact:true})).toBeVisible();
 await expect(proposal).toBeDisabled();
 host.setInput('placeFacts',current);
 await host.publish();
 await expect(map.getByLabel('Place carousel',{exact:true})).toHaveCount(0);
 await expect(proposal).toBeEnabled();
 await expect(pin).toBeFocused();
 expect(await table.evaluate((node,prior)=>node===prior,mountedTable)).toBe(true);
});

test('a place comparison with a declared map feedback action keeps the ordinary map controls',async({page})=>{
 const {snapshot,scene}=authoredPlaceSnapshot();
 scene.spec.elements.map.props.label='Around Linden Park';
 scene.spec.elements.map.props.feedbackActionId='feedback';
 const host=await serveTaskFixture(page,snapshot);
 await openPlaceComparison(page);
 const map=page.getByRole('region',{name:'Around Linden Park',exact:true});
 await expect(map.getByRole('heading',{name:'Around Linden Park',exact:true})).toBeVisible();
 await expect(map.getByLabel('Place carousel',{exact:true})).toBeVisible();
 await map.getByRole('button',{name:'Send feedback request',exact:true}).click();
 await expect(map.getByText('Feedback requested for Fern & Fig.',{exact:true})).toBeVisible();
 expect(host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}))).toEqual([{actionId:'feedback',payload:{pointId:'fern'}}]);
});

test('a place comparison shares exact map selection and keeps filters in its own saved state', async ({page}) => {
 const places={points:[{id:'studio',label:'Studio',x:24,y:36},{id:'cafe',label:'Café',x:64,y:45},{id:'garden',label:'North garden',x:79,y:67}]};
 const facts={title:'Compare places',criteria:[{id:'access',label:'Step-free entry'},{id:'hours',label:'Opening hours'}],options:[
   {id:'studio',label:'Studio',values:{access:true,hours:'9–5'}},
   {id:'cafe',label:'Café',values:{access:null,hours:'9–5'}},
   {id:'unmatched-garden',label:'North garden',values:{access:false,hours:'9–5'}},
 ]};
 const snapshot=taskFixture({root:'workbench',elements:{
   workbench:{type:'Split',props:{ratio:.5},children:['map','comparison']},
   map:{type:'MapView',props:{dataBinding:'places',stateKey:'place'}},
   comparison:{type:'Comparison',props:{dataBinding:'facts',stateKey:'filters',placeSelection:{dataBinding:'places',stateKey:'place'},actionId:'ask',actionLabel:'Propose place'}},
 }},{places,facts});
 const host=await serveTaskFixture(page,snapshot);
 await openApp(page);
 const table=page.getByRole('table',{name:'Compare options',exact:true});
 await page.getByRole('button',{name:'Select Café',exact:true}).click();
 const cafe=table.getByRole('radio',{name:'Café',exact:true});
 const studio=table.getByRole('radio',{name:'Studio',exact:true});
 await expect(cafe).toHaveAttribute('aria-checked','true');
 await expect(table).toContainText('Unavailable');
 await page.getByRole('checkbox',{name:'Hide matching values',exact:true}).check();
 await expect(table).not.toContainText('Opening hours');
 await cafe.press('ArrowRight');
 await expect(studio).toBeFocused();
 await expect(page.getByRole('button',{name:'Select Studio',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect.poll(()=>host.snapshot.userStates[0].values).toMatchObject({place:'studio',filters:{differencesOnly:true}});
 await page.reload();
 await expect(studio).toHaveAttribute('aria-checked','true');
 await expect(page.getByRole('checkbox',{name:'Hide matching values',exact:true})).toBeChecked();
 await page.getByRole('button',{name:'Propose place',exact:true}).click();
 await expect(page.locator('.everyday-comparison-footer')).toContainText('Place proposed');
 expect(host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({optionId:'studio',label:'Studio'});
 host.setInput('facts',{...facts,options:facts.options.map(option=>option.id==='studio'?{...option,values:{...option.values,hours:'10–6'}}:option)});
 await host.publish();
 await expect(table).toContainText('10–6');
 await expect(page.getByRole('button',{name:'Propose place',exact:true})).toBeEnabled();
 await expect(page.locator('.everyday-comparison-footer')).not.toContainText('Place proposed');

 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:'Select North garden',exact:true}).click();
 await expect(table.getByRole('radio',{name:/^North garden/})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Propose place',exact:true})).toBeDisabled();
 await expect(page.locator('.everyday-comparison-footer')).not.toContainText('Place proposed');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);
});

for(const motion of ['reduced','off'] as const)test(`map pins stay under the pointer with ${motion} motion`,async({page})=>{
 const snapshot=taskFixture(linkedMapSpec,{places:linkedMapData},{selectedPlace:'print'});
 snapshot.settings.preferences={motion};
 await serveTaskFixture(page,snapshot);
 await openApp(page);
 const point=page.getByRole('button',{name:'Select Ceramics room',exact:true});
 await expect(point).toBeVisible();
 const initial=(await point.boundingBox())!;
 await page.mouse.move(initial.x+initial.width/2,initial.y+initial.height/2);
 await page.mouse.down();
 try{
  const pressed=(await point.boundingBox())!;
  expect(pressed.x).toBeCloseTo(initial.x,0);
  expect(pressed.y).toBeCloseTo(initial.y,0);
 }finally{await page.mouse.up();}
 await expect(point).toHaveAttribute('aria-pressed','true');
});
