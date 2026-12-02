import {test,expect,type Locator,type Page} from '@playwright/test';
async function chooseField(page:Page,name:string,label:string){await page.getByRole('combobox',{name,exact:true}).click();await page.getByRole('option',{name:label,exact:true}).click();}
import {mkdir,writeFile} from 'node:fs/promises';
import {taskFixture,serveTaskFixture} from './task-interface-fixture';
import {INTERACTION_REVIEW_DATA} from '../../scripts/review-fixtures';
import {taskDesignScenes} from '../../scripts/task-design-scenes';
const review={title:'Review the delivery changes',items:[{id:'publicApi',label:'Keep the public API',detail:'Existing callers keep the same function signature.',evidence:[{label:'Files',value:'src/total.ts and tests/total.test.ts'}]},{id:'coverage',label:'Cover empty input',detail:'A new case checks an empty basket.'}],source:'Supplied synthetic change summary.'};
const records={title:'Adjust the work items',columns:[{id:'name',label:'Task',type:'text',required:true},{id:'hours',label:'Hours',type:'number',min:0,max:40},{id:'owner',label:'Owner',type:'choice',options:[{value:'ada',label:'Ada'},{value:'lee',label:'Lee'}]},{id:'ready',label:'Ready',type:'boolean'},{id:'reference',label:'Reference',type:'text',readOnly:true}],rows:[{id:'design',label:'Design',values:{name:'Review layout',hours:4,owner:'ada',ready:null,reference:'TASK-14'}},{id:'verify',label:'Verify',values:{name:'Verify keyboard flow',hours:2,owner:'lee',ready:false,reference:'TASK-15'}}],source:'Supplied local planning records. Edits form a draft.'};
const parameters={title:'Tune the image export',controls:[{id:'quality',label:'Quality',type:'range',min:10,max:100,step:5,value:80,description:'Choose the requested output quality.'},{id:'width',label:'Width',type:'number',min:320,max:4096,step:1,value:1600},{id:'metadata',label:'Include metadata',type:'boolean',value:false},{id:'format',label:'Format',type:'choice',value:'png',options:[{value:'png',label:'PNG'},{value:'webp',label:'WebP'}]},{id:'limit',label:'File size limit',type:'number',min:1,max:20,value:null}],source:'Synthetic export settings. No export is executed by editing.'};
const data={ReviewQueue:review,EditableTable:records,ParameterControls:parameters};
test('malformed saved decisions are not counted or submitted as reviewed choices',async({page})=>{const {host,snapshot}=await open(page,'ReviewQueue');snapshot.userStates[0].values={draft:{selectedId:'publicApi',items:{publicApi:{decision:['approve'],comment:''},coverage:{decision:['defer'],comment:''}}}};await page.goto('/');await expect(page.locator('.interaction-heading')).toContainText('0 of 2 reviewed');await expect(page.getByRole('radio',{name:'Accept',exact:true})).not.toBeChecked();await page.getByRole('button',{name:'Send review',exact:true}).click();await expect(page.locator('.interaction-tools .error-text')).toContainText('Choose a decision');expect(host.commands.some(command=>command.type==='action.submit')).toBe(false);});
test('an unfinished numeric draft survives navigation and reload until it becomes a valid number',async({page})=>{const {host}=await open(page,'EditableTable');await page.goto('/');const hours=page.getByRole('spinbutton',{name:'Design · Hours',exact:true});await hours.fill('');await hours.pressSequentially('-');await expect.poll(()=>host.snapshot.userStates[0].values.draft).toMatchObject({edits:{design:{hours:'-'}}});await page.reload();await expect(hours).toHaveValue('-');await page.getByRole('button',{name:'Review changes',exact:true}).click();await expect(page.locator('.editable-table').getByRole('status').filter({hasText:'Design · Hours: Enter a number'})).toBeVisible();expect(host.commands.some(command=>command.type==='action.submit')).toBe(false);await hours.fill('5');await hours.press('ArrowUp');await expect(hours).toHaveValue('6');});
test('typed edits keep stable row identity through source reorder and do not copy read-only drafts into actions',async({page})=>{const {host}=await open(page,'EditableTable');await page.goto('/');const hours=page.getByRole('spinbutton',{name:'Design · Hours',exact:true});await hours.fill('9');await hours.evaluate(node=>Object.assign(window,{editedCell:node}));await expect.poll(()=>host.snapshot.userStates[0].values.draft).toMatchObject({edits:{design:{hours:'9'}}});host.setInput('data',{...records,rows:[records.rows[1],{...records.rows[0],values:{...records.rows[0].values,reference:'TASK-14b'}}]});await host.publish();await expect(hours).toHaveValue('9');expect(await hours.evaluate(node=>node===(window as unknown as {editedCell:Node}).editedCell)).toBe(true);await expect(page.getByRole('cell',{name:'TASK-14b',exact:true})).toBeVisible();await page.getByRole('button',{name:'Review changes',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({changes:[{rowId:'design',columnId:'hours',value:9}]});});
test('invalid parameter drafts survive reload until repaired and do not overwrite the supplied value',async({page})=>{const {host}=await open(page,'ParameterControls');await page.goto('/');const width=page.getByRole('spinbutton',{name:'Width',exact:true});await width.fill('100');await page.getByRole('button',{name:'Apply settings',exact:true}).click();await expect(page.locator('.interaction-tools .error-text')).toContainText('Minimum 320');await page.reload();await expect(width).toHaveValue('100');expect(host.commands.some(command=>command.type==='action.submit')).toBe(false);expect(host.snapshot.data[0].value).toEqual(parameters);await width.fill('1920');await page.getByRole('button',{name:'Apply settings',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toMatchObject({values:{width:1920}});});
test('review layout responds to available artifact width rather than viewport width',async({page})=>{await page.setViewportSize({width:1440,height:1000});await open(page,'ReviewQueue');await page.goto('/');await page.locator('.review-queue').evaluate(node=>(node as HTMLElement).style.width='380px');const geometry=await page.locator('.review-queue-layout').evaluate(node=>{const nav=node.querySelector('nav')!.getBoundingClientRect(),detail=node.querySelector('.review-item-detail')!.getBoundingClientRect();return{stacked:nav.top>=detail.bottom-1,width:node.getBoundingClientRect().width,scroll:node.scrollWidth};});expect(geometry.stacked).toBe(true);expect(geometry.scroll).toBeLessThanOrEqual(geometry.width+1);});
async function open(page:Page,name:keyof typeof data){const snapshot=taskFixture({root:'view',elements:{view:{type:name,props:{dataBinding:'data',stateKey:'draft',actionId:'ask',actionLabel:name==='ReviewQueue'?'Send review':name==='EditableTable'?'Review changes':'Apply settings'}}}},{data:data[name]});const host=await serveTaskFixture(page,snapshot);return{snapshot,host};}

test('shared parameter choices retain false and null, restore focus and submit the original typed owner payload',async({page})=>{
 const {host}=await open(page,'ParameterControls');await page.goto('/');const metadata=page.getByRole('combobox',{name:'Include metadata',exact:true}),format=page.getByRole('combobox',{name:'Format',exact:true});
 const main=page.getByRole('textbox',{name:'Message',exact:true});await expect(main).toBeEnabled();await main.fill('Keep the anchored draft');const node=await main.elementHandle();
 await metadata.press('ArrowDown');await expect(page.getByRole('listbox',{name:'Include metadata',exact:true})).toBeVisible();await page.getByRole('option',{name:'Yes',exact:true}).click();await expect.poll(()=>((host.snapshot.userStates[0].values.draft as { values?: { metadata?: unknown } } | undefined)?.values?.metadata)).toBe(true);
 for(const [label,value] of [['No',false],['Not set',null],['No',false]] as const){await metadata.click();await page.getByRole('option',{name:label,exact:true}).click();await expect.poll(()=>((host.snapshot.userStates[0].values.draft as { values?: { metadata?: unknown } } | undefined)?.values?.metadata)).toBe(value);}
 await format.click();await expect(page.getByRole('listbox',{name:'Format',exact:true})).toBeVisible();await page.getByRole('option',{name:'WebP',exact:true}).click();await page.getByRole('button',{name:'Reset Format',exact:true}).click();await expect(format).toBeFocused();await expect(format).toHaveText('PNG');
 await format.click();await page.getByRole('option',{name:'WebP',exact:true}).click();await expect(main).toHaveValue('Keep the anchored draft');expect(await main.evaluate((element,original)=>element===original,node)).toBe(true);expect(host.commands.some(command=>command.type==='action.submit')).toBe(false);
 await page.reload();await expect(metadata).toHaveText('No');await expect(format).toHaveText('WebP');await page.getByRole('button',{name:'Apply settings',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({values:{quality:80,width:1600,metadata:false,format:'webp',limit:null}});expect(host.snapshot.data[0].value).toEqual(parameters);
});

test('shared invalid parameter choices retain validation and can explicitly clear an unmatched draft',async({page})=>{
 const {host,snapshot}=await open(page,'ParameterControls');snapshot.userStates[0].values={draft:{values:{metadata:0,format:'missing'}}};await page.goto('/');
 await page.getByRole('button',{name:'Apply settings',exact:true}).click();const metadata=page.getByRole('combobox',{name:'Include metadata',exact:true}),format=page.getByRole('combobox',{name:'Format',exact:true});await expect(metadata).toHaveAttribute('aria-invalid','true');await expect(format).toHaveAttribute('aria-invalid','true');
 await metadata.click();await expect(page.getByRole('listbox',{name:'Include metadata',exact:true})).toBeVisible();await page.getByRole('option',{name:'Not set',exact:true}).click();await format.click();await page.getByRole('option',{name:'Not set',exact:true}).click();
 await expect.poll(()=>((host.snapshot.userStates[0].values.draft as { values?: unknown }).values)).toEqual({metadata:null,format:null});await expect(metadata).not.toHaveAttribute('aria-invalid','true');await expect(format).not.toHaveAttribute('aria-invalid','true');expect(host.commands.some(command=>command.type==='action.submit')).toBe(false);expect(host.snapshot.data[0].value).toEqual(parameters);
});
test('review decisions and comments persist while submission returns content review rather than execution approval',async({page})=>{const {host}=await open(page,'ReviewQueue');await page.goto('/');await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();await expect(page.getByRole('heading',{name:'Keep the public API',exact:true})).toBeVisible();await page.getByRole('radio',{name:'Request changes',exact:true}).check();await page.getByRole('textbox',{name:'Review comment',exact:true}).fill('Keep both overloads for compatibility.');await page.getByRole('button',{name:'Next item',exact:true}).click();await page.getByRole('radio',{name:'Accept',exact:true}).check();await expect.poll(()=>host.snapshot.userStates[0].values.draft).toMatchObject({selectedId:'coverage',items:{publicApi:{decision:'revise',comment:'Keep both overloads for compatibility.'},coverage:{decision:'approve'}}});await page.reload();await expect(page.getByRole('heading',{name:'Cover empty input',exact:true})).toBeVisible();await page.getByRole('button',{name:'Send review',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({reviews:[{itemId:'publicApi',decision:'revise',comment:'Keep both overloads for compatibility.'},{itemId:'coverage',decision:'approve',comment:''}]});expect(host.commands.some(command=>command.type==='operation.approve')).toBe(false);});
test('review missing decisions and revision requests block submission without losing the draft',async({page})=>{const {host}=await open(page,'ReviewQueue');await page.goto('/');await page.getByRole('button',{name:'Send review',exact:true}).click();await expect(page.locator('.interaction-tools .error-text')).toContainText('Choose a decision for every item');await page.getByRole('radio',{name:'Request changes',exact:true}).check();await page.getByRole('button',{name:'Next item',exact:true}).click();await page.getByRole('radio',{name:'Defer',exact:true}).check();await page.getByRole('button',{name:'Send review',exact:true}).click();await expect(page.locator('.interaction-tools .error-text')).toContainText('Add a comment');expect(host.commands.some(command=>command.type==='action.submit')).toBe(false);});
test('typed table edits survive reload, keep explicit false and submit only changed editable cells',async({page})=>{const {host}=await open(page,'EditableTable');await page.goto('/');await page.getByRole('spinbutton',{name:'Design · Hours',exact:true}).fill('7');await chooseField(page,'Design · Ready','No');await chooseField(page,'Verify · Owner','Ada');await expect.poll(()=>host.snapshot.userStates[0].values.draft).toMatchObject({edits:{design:{hours:'7',ready:false},verify:{owner:'ada'}}});await page.reload();await expect(page.getByRole('spinbutton',{name:'Design · Hours',exact:true})).toHaveValue('7');await expect(page.getByRole('combobox',{name:'Design · Ready',exact:true})).toHaveText('No');await expect(page.getByRole('cell',{name:'TASK-14',exact:true})).toBeVisible();await page.getByRole('button',{name:'Review changes',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({changes:[{rowId:'design',columnId:'hours',value:7},{rowId:'design',columnId:'ready',value:false},{rowId:'verify',columnId:'owner',value:'ada'}]});});
test('table invalid drafts remain editable and recoverable without sending or changing source records',async({page})=>{const {host}=await open(page,'EditableTable');await page.goto('/');const hours=page.getByRole('spinbutton',{name:'Design · Hours',exact:true});await hours.fill('99');await page.getByRole('button',{name:'Review changes',exact:true}).click();await expect(page.locator('.editable-table').getByRole('status').filter({hasText:'Design · Hours: Maximum 40'})).toBeVisible();await page.reload();await expect(hours).toHaveValue('99');await hours.fill('6');await expect.poll(()=>host.snapshot.userStates[0].values.draft).toMatchObject({edits:{design:{hours:'6'}}});expect(host.snapshot.data[0].value).toEqual(records);expect(host.commands.some(command=>command.type==='action.submit')).toBe(false);});
test('parameter sliders respond locally, retain false and unknown, and apply a typed durable payload',async({page})=>{const {host}=await open(page,'ParameterControls');await page.goto('/');await page.getByRole('slider',{name:'Quality',exact:true}).focus();await page.keyboard.press('ArrowRight');await expect(page.getByRole('spinbutton',{name:'Quality value',exact:true})).toHaveValue('85');await chooseField(page,'Format','WebP');await expect.poll(()=>host.snapshot.userStates[0].values.draft).toMatchObject({values:{quality:85,format:'webp'}});await page.reload();await expect(page.getByRole('slider',{name:'Quality',exact:true})).toHaveValue('85');await page.getByRole('button',{name:'Apply settings',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({values:{quality:85,width:1600,metadata:false,format:'webp',limit:null}});expect(host.commands.some(command=>command.type==='operation.approve')).toBe(false);});
for(const name of ['ReviewQueue','EditableTable','ParameterControls'] as const)test(`${name} keeps narrow keyboard flow and denies invalid sources without affecting the composer`,async({page})=>{await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});const {host}=await open(page,name);await page.goto('/');await expect(page.locator('.interaction-tools')).toBeVisible();if(name==='ReviewQueue'){await page.getByRole('radio',{name:'Accept',exact:true}).focus();await page.keyboard.press('Space');await expect(page.getByRole('radio',{name:'Accept',exact:true})).toBeChecked();}else if(name==='EditableTable'){await page.getByRole('spinbutton',{name:'Design · Hours',exact:true}).focus();await page.keyboard.press('ArrowUp');}else{await page.getByRole('slider',{name:'Quality',exact:true}).focus();await page.keyboard.press('ArrowLeft');}expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);host.setInput('data',name==='ReviewQueue'?{items:new Array(25)}:name==='EditableTable'?{columns:[],rows:[]}:{controls:new Array(17)});await host.publish();await expect(page.locator('.interaction-unavailable')).toBeVisible();await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();});
if(process.env.INTERACTION_TOOLS_CAPTURE)test('captures review, editable records and parameters in light, dark and narrow layouts',async({browser})=>{const folder='.harness-interaction-tools-captures';await mkdir(folder,{recursive:true});await writeFile(folder+'/README.md','Synthetic intercepted local protocol fixtures, not live model composition or execution. Each component uses the reusable trusted renderer.\n');for(const name of ['ReviewQueue','EditableTable','ParameterControls'] as const)for(const variant of ['light','dark','narrow'] as const){const page=await browser.newPage({viewport:variant==='narrow'?{width:390,height:844}:{width:1440,height:1000},colorScheme:variant==='dark'?'dark':'light'});try{await open(page,name);await page.goto('/');await expect(page.locator('.interaction-tools')).toBeVisible();if(name==='ReviewQueue'){await page.getByRole('radio',{name:'Request changes',exact:true}).check();await page.getByRole('textbox',{name:'Review comment',exact:true}).fill('Keep the existing callers compatible.');}else if(name==='EditableTable'){await page.getByRole('spinbutton',{name:'Design · Hours',exact:true}).fill('7');}else{await page.getByRole('slider',{name:'Quality',exact:true}).focus();await page.keyboard.press('ArrowRight');}await expect(page.getByText('Unsaved changes',{exact:true})).toHaveCount(0);await page.evaluate(()=>{(document.activeElement as HTMLElement|null)?.blur();const scroll=document.querySelector<HTMLElement>('.conversation-scroll');if(scroll)scroll.scrollTop=0;});await page.screenshot({path:`${folder}/${name}-${variant}.png`});}finally{await page.close();}}});


test('editable records use compact typed columns with aligned draft and previous-value areas',async({page})=>{
 await open(page,'EditableTable');await page.goto('/');
 const table=page.locator('.editable-table');await expect(table.locator('.interaction-heading')).toHaveCount(0);
 await expect(table.getByRole('region',{name:'Proposed record changes',exact:true})).toHaveCount(0);
 const hours=page.getByRole('spinbutton',{name:'Design \u00b7 Hours',exact:true}),task=page.getByRole('textbox',{name:'Design \u00b7 Task',exact:true});
 const before=await hours.boundingBox();const textBox=await task.boundingBox();expect(before!.width).toBeLessThan(textBox!.width*.75);expect(before!.height).toBe(32);
 await hours.fill('0');const after=await hours.boundingBox();expect(after!.height).toBe(before!.height);await expect(table.getByRole('region',{name:'Proposed record changes',exact:true})).toBeVisible();
 const aligned=await table.locator('tbody tr').first().evaluate(row=>{const controls=[...row.querySelectorAll('input,button[role="combobox"]')].map(node=>node.getBoundingClientRect());return Math.max(...controls.map(box=>box.top))-Math.min(...controls.map(box=>box.top));});expect(aligned).toBeLessThan(1);
 await expect(hours.locator('..').locator('.editable-original')).toHaveText('Was 4');
});

test('desktop delivery records fit untouched rows to their controls and preserve the exact edit proposal',async({page})=>{
 await page.setViewportSize({width:1920,height:1080});
 const delivery=INTERACTION_REVIEW_DATA.EditableTable;
 const addedRows=['Envelopes','Folders','Booklets','Cards','Posters','Labels','Proofs','Stickers'].map((label,index)=>({
  id:label.toLowerCase(),label,values:{...delivery.rows[0].values,item:label,quantity:index+1},
 }));
 const snapshot=taskFixture({root:'records',elements:{records:{type:'EditableTable',props:{dataBinding:'records',stateKey:'edits',actionId:'ask'}}}},
  {records:{...delivery,rows:[...delivery.rows,...addedRows]}});
 const host=await serveTaskFixture(page,snapshot);
 await page.goto('/');
 const table=page.locator('.editable-table'),quantity=table.getByRole('spinbutton',{name:'Prints · Quantity',exact:true});
 await expect(table.locator('tbody tr')).toHaveCount(10);
 const before=await quantity.boundingBox();
 expect(before!.height).toBe(32);
 const unchangedRows=()=>table.locator('tbody tr:not([data-record-id="prints"])').evaluateAll(rows=>rows.map(row=>row.getBoundingClientRect().height));
 expect(Math.max(...await unchangedRows())).toBeLessThanOrEqual(before!.height+16);
 await quantity.fill('6');
 await expect(quantity).toBeFocused();
 await expect(quantity.locator('..').locator('.editable-original')).toHaveText('Was 4');
 expect((await quantity.boundingBox())!.height).toBe(before!.height);
 expect(Math.max(...await unchangedRows())).toBeLessThanOrEqual(before!.height+16);
 const proposal=table.getByRole('region',{name:'Proposed record changes',exact:true});
 await expect(proposal.getByRole('group',{name:'Prints',exact:true})).toContainText('Proposed: 6');
 await table.getByRole('button',{name:'Send changes for review',exact:true}).click();
 await expect(table.getByRole('button',{name:'Sent for review',exact:true})).toBeVisible();
 expect(host.commands.filter(command=>command.type==='action.submit').map(command=>command.payload.payload))
  .toEqual([{changes:[{rowId:'prints',columnId:'quantity',value:6}]}]);
});


async function watchEditableReviewPaint(action:Locator){
 return action.evaluateHandle(button=>{
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1;
  const context=canvas.getContext('2d',{willReadFrequently:true})!;
  const rgba=(css:string)=>{
   context.clearRect(0,0,1,1);
   context.fillStyle=css;
   context.fillRect(0,0,1,1);
   const [r,g,b,alpha]=context.getImageData(0,0,1,1).data;
   return {channels:[r,g,b],alpha:alpha/255};
  };
  const over=(front:ReturnType<typeof rgba>,back:number[])=>front.channels.map((channel,i)=>channel*front.alpha+back[i]*(1-front.alpha));
  const luminance=(rgb:number[])=>rgb.map(channel=>channel/255).map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4)
   .reduce((sum,channel,i)=>sum+channel*[.2126,.7152,.0722][i],0);
  const colors=(foreground:string,background:string)=>{
   const probe=document.createElement('span');
   probe.style.cssText=`position:absolute;color:${foreground};background-color:${background}`;
   button.parentElement!.append(probe);
   const style=getComputedStyle(probe),result={foreground:style.color,background:style.backgroundColor};
   probe.remove();
   return result;
  };
  const read=()=>{
   const layers:string[]=[];
   for(let ancestor=button.parentElement;ancestor;ancestor=ancestor.parentElement)layers.unshift(getComputedStyle(ancestor).backgroundColor);
   const surface=layers.reduce((back,fill)=>over(rgba(fill),back),[255,255,255]);
   const buttonStyle=getComputedStyle(button),labelStyle=getComputedStyle(button.querySelector('span[data-active]')!);
   const foreground=labelStyle.color,background=buttonStyle.backgroundColor,opacity=Number(buttonStyle.opacity);
   const fill=over(rgba(background),surface),label=rgba(foreground);
   const ink=over({...label,alpha:label.alpha*Number(labelStyle.opacity)},fill);
   const fadedFill=luminance(over({channels:fill,alpha:opacity},surface));
   const fadedInk=luminance(over({channels:ink,alpha:opacity},surface));
   return {foreground,background,opacity,contrast:(Math.max(fadedFill,fadedInk)+.05)/(Math.min(fadedFill,fadedInk)+.05)};
  };
  const frames:ReturnType<typeof read>[]=[];
  let frame=0;
  const sample=()=>{
   if(button.getAttribute('data-phase')==='sending')frames.push(read());
   frame=requestAnimationFrame(sample);
  };
  return {read,start:sample,finish(){cancelAnimationFrame(frame);return {frames,held:read()};},tokens(){return {
   ready:colors('var(--accent-ink,#fff)','var(--accent-solid)'),
   sending:colors('var(--accent-fg)','var(--accent-bg)'),
   sent:colors('var(--success)','transparent'),
  };}};
 });
}

function savedDeliveryRecordsFixture(theme:'dark'|'light',preferences:NonNullable<ReturnType<typeof taskFixture>['settings']['preferences']>){
 const scene=taskDesignScenes().find(entry=>entry.id==='records')!;
 const snapshot=taskFixture(scene.spec,scene.inputs,scene.values);
 snapshot.settings.theme=theme;
 snapshot.settings.preferences=preferences;
 snapshot.artifacts[0].title=scene.title;
 snapshot.artifacts[0].actions.submitRecords={kind:'agent'};
 snapshot.messages[0].role='user';
 snapshot.messages[0].content=scene.request;
 snapshot.threads[0].title=scene.threadTitle!;
 return snapshot;
}

const recordAppearances=[
 {name:'dark full',theme:'dark',motion:'full',customAccent:null},
 {name:'light full',theme:'light',motion:'full',customAccent:null},
 {name:'dark custom reduced',theme:'dark',motion:'reduced',customAccent:'#7C5AC8'},
 {name:'light custom off',theme:'light',motion:'off',customAccent:'#6B8CD3'},
] as const;

for (const {name,theme,motion,customAccent} of recordAppearances) {
 test(`desktop saved delivery records keep one review action and receipt (${name})`,async({page,context})=>{
  await page.setViewportSize({width:1920,height:1080});
  await page.emulateMedia({reducedMotion:motion==='reduced'?'reduce':'no-preference'});
  await page.addInitScript(()=>{
   const animate=Element.prototype.animate;
   const receiptCues:{duration:number;opacity:(number | string | null | undefined)[]}[]=[];
   Object.assign(window,{receiptCues});
   Element.prototype.animate=function(frames,options){
    const animation=animate.call(this,frames,options);
    if(this.matches('.editable-review-action[data-phase="sent"] > span[data-active]')){
     const effect=animation.effect as KeyframeEffect;
     receiptCues.push({duration:Number(effect.getTiming().duration),opacity:effect.getKeyframes().map(frame=>frame.opacity)});
    }
    return animation;
   };
  });
  const snapshot=savedDeliveryRecordsFixture(theme,{
   ...(customAccent?{customAccent}:{}),...(motion==='off'?{motion:'off' as const}:{}),
  });
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  const host=await serveTaskFixture(page,snapshot,async()=>{await held;});
  await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
  const submitted=()=>host.commands.filter(command=>command.type==='action.submit')
   .map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
  try {
   await context.grantPermissions(['clipboard-read','clipboard-write']);
   await page.goto('/');
   expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
   const table=page.locator('.editable-table');
   const quantity=table.getByRole('spinbutton',{name:'Prints · Quantity',exact:true});
   const action=table.locator('.editable-review-action');
   const activeLabel=action.locator('span[data-active]');
   const paintedLabels=()=>action.locator('span').evaluateAll(labels=>labels.filter(label=>{
    const style=getComputedStyle(label),box=label.getBoundingClientRect();
    return style.visibility==='visible'&&Number(style.opacity)>0&&box.width>0&&box.height>0;
   }).map(label=>label.textContent));
   const proposal=table.getByRole('region',{name:'Proposed record changes',exact:true});
   const status=table.getByRole('status');
   await expect(quantity).toHaveValue('4');
   await expect(action).toBeDisabled();
   await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
   if(customAccent)expect(await page.locator('html').evaluate(node=>node.style.getPropertyValue('--project-accent-ink'))).toBe(customAccent);
   const palette=await watchEditableReviewPaint(action);
   const paint=()=>palette.evaluate(recording=>recording.read());
   const tokens=await palette.evaluate(recording=>recording.tokens());
   expect(await paint()).toMatchObject({...tokens.ready,opacity:.55});
   await expect.soft(action).toHaveAccessibleName('Send changes for review',{timeout:750});
   await expect.soft(activeLabel).toHaveText('Send changes for review',{timeout:750});
   await expect(activeLabel).toBeVisible();
   expect.soft(await paintedLabels()).toEqual(['Send changes for review']);
   const announcement=await status.elementHandle();
   expect.soft(await table.getByText(/0 cells changed|Edit a value to review it/).count()).toBe(0);
   await expect(proposal).toHaveCount(0);

   const quantityNode=await quantity.elementHandle();
   const control=await action.elementHandle();
   await quantity.focus();
   await page.evaluate(()=>navigator.clipboard.writeText('6'));
   await quantity.press('ControlOrMeta+a');
   await quantity.press('ControlOrMeta+v');
   await expect(quantity).toHaveValue('6');
   await expect(quantity).toBeFocused();
   await expect(quantity.locator('..').locator('.editable-original')).toHaveText('Was 4');
   await expect(table.getByText('Was 4',{exact:true})).toHaveCount(1);
   await expect.soft(quantity).toHaveAccessibleDescription('Was 4',{timeout:750});
   await expect.soft(table.locator('.editable-record-proposal')).toHaveCount(0,{timeout:750});
   const source=table.locator('.interaction-source > summary');
   await source.press('Enter');
   await expect(source).toBeFocused();
   await expect(table.getByText(INTERACTION_REVIEW_DATA.EditableTable.source!,{exact:true})).toBeVisible();
   await source.press('Enter');

   const revert=table.getByRole('button',{name:'Revert changes to Prints',exact:true});
   const revertNode=await revert.elementHandle();
   const toolbar=table.locator('.editable-review-toolbar');
   await expect.soft(toolbar.getByRole('button',{name:'Revert changes to Prints',exact:true})).toHaveCount(1,{timeout:750});
   await revert.focus();
   await page.keyboard.press('Tab');
   await expect.soft(action).toBeFocused({timeout:750});
   await action.focus();
   const before=(await action.boundingBox())!;
   const revertBox=(await revert.boundingBox())!;
   expect.soft(await revert.evaluate((node,send)=>node.nextElementSibling===send,control)).toBe(true);
   expect.soft(revertBox.x+revertBox.width).toBeLessThanOrEqual(before.x);
   expect.soft(Math.abs((revertBox.y+revertBox.height/2)-(before.y+before.height/2)),
    `Revert and Send should share a row (Revert y=${revertBox.y}, Send y=${before.y})`).toBeLessThanOrEqual(1);
   expect.soft(await table.getByText(/1 cell changed/).count()).toBe(0);

   await expect.poll(paint).toMatchObject({...tokens.ready,opacity:1});
   await palette.evaluate(recording=>recording.start());
   await page.keyboard.press('Enter');
   const pending=table.getByRole('button',{name:'Sending…',exact:true});
   await expect(activeLabel).toHaveText('Sending…');
   await expect(activeLabel).toBeVisible();
   expect(await paintedLabels()).toEqual(['Sending…']);
   await expect(pending).toBeFocused();
   await expect(pending).toHaveAttribute('aria-busy','true');
   expect(await pending.boundingBox()).toEqual(before);
   expect(await pending.evaluate((current,original)=>current===original,control)).toBe(true);
   expect(await revert.evaluate((node,original)=>node===original,revertNode)).toBe(true);
   expect(await revert.boundingBox()).toEqual(revertBox);
   const expected=[{actionId:'submitRecords',payload:{changes:[{rowId:'prints',columnId:'quantity',value:6}]}}];
   await expect.poll(submitted).toEqual(expected);
   await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
   const {frames,held:heldPaint}=await palette.evaluate(recording=>recording.finish());
   expect(frames.length).toBeGreaterThan(0);
   const pendingPaint=[...frames,heldPaint];
   expect.soft(heldPaint).toMatchObject({...tokens.sending,opacity:1});
   expect.soft(Math.min(...pendingPaint.map(frame=>frame.contrast)),
    'Sending remains readable from its first painted frame').toBeGreaterThanOrEqual(4.5);
   await page.keyboard.press('Enter');

   release();
   const accepted=table.locator('.editable-review-action[data-phase="sent"]');
   await expect(accepted).toBeVisible();
   await expect.soft(accepted).toHaveAccessibleName('Sent for review',{timeout:750});
   await expect(accepted).toBeFocused();
   await expect(accepted).toBeDisabled();
   expect(await accepted.boundingBox()).toEqual(before);
   expect(await accepted.evaluate((current,original)=>current===original,control)).toBe(true);
   await expect.soft(activeLabel).toHaveText('Sent for review',{timeout:750});
   expect.soft(await table.getByText('Sent for review',{exact:true}).filter({visible:true}).count()).toBe(1);
   expect.soft(await status.count()).toBe(1);
   const announced=status.filter({hasText:'1 change sent for review'});
   await expect(announced).toHaveText('1 change sent for review');
   expect(await announced.evaluate((current,original)=>current===original,announcement)).toBe(true);
   expect.soft(await announced.evaluate(node=>getComputedStyle(node).clip)).toBe('rect(0px, 0px, 0px, 0px)');
   const receiptCues=()=>page.evaluate(()=>(window as unknown as {receiptCues:unknown[]}).receiptCues);
   const expectedCue=motion==='off'?[]:[{duration:motion==='reduced'?80:160,opacity:['0.5','1']}];
   await expect.configure({soft:true}).poll(receiptCues,{timeout:1200}).toEqual(expectedCue);
   await expect.poll(()=>accepted.evaluate(node=>node.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length)).toBe(0);
   expect.soft(await paintedLabels()).toEqual(['Sent for review']);
   expect(await paint()).toMatchObject({...tokens.sent,opacity:1});
   await palette.dispose();
   await page.keyboard.press('Enter');
   expect(submitted()).toEqual(expected);

   await expect(quantity).toHaveValue('6');
   expect(await revert.evaluate((node,original)=>node===original,revertNode)).toBe(true);
   await revert.press('Enter');
   await expect(quantity).toBeFocused();
   await expect(quantity).toHaveValue('4');
   expect(await quantity.evaluate((node,original)=>node===original,quantityNode)).toBe(true);
   expect(await action.evaluate((node,original)=>node===original,control)).toBe(true);
   await expect(revert).toHaveCount(0);
   await expect(proposal).toHaveCount(0);
   expect(host.snapshot.data[0].value).toEqual(INTERACTION_REVIEW_DATA.EditableTable);
   expect(submitted()).toEqual(expected);
  }finally{release();}
 });
}

test('desktop saved delivery records keep full summaries for invalid and multiple edits',async({page})=>{
 const host=await serveTaskFixture(page,savedDeliveryRecordsFixture('light',{motion:'off'}));
 await page.goto('/');
 const table=page.locator('.editable-table'),proposal=table.getByRole('region',{name:'Proposed record changes',exact:true});
 const quantity=table.getByRole('spinbutton',{name:'Prints · Quantity',exact:true});
 const action=table.locator('.editable-review-action');
 const prints=proposal.getByRole('group',{name:'Prints',exact:true});
 await quantity.fill('99');
 await expect(prints).toContainText('Current: 4');
 await expect(prints).toContainText('Maximum 50');
 await action.press('Enter');
 await expect(table.getByRole('status').filter({hasText:'Prints · Quantity: Maximum 50'})).toBeVisible();
 await expect(quantity).toHaveAttribute('aria-invalid','true');
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);

 await quantity.fill('6');
 await expect(quantity).toHaveAccessibleDescription('Was 4');
 await expect(table.locator('.editable-record-proposal')).toHaveCount(0);
 await table.getByRole('spinbutton',{name:'Frames · Quantity',exact:true}).fill('3');
 const frames=proposal.getByRole('group',{name:'Frames',exact:true});
 await expect(prints).toContainText('Current: 4');
 await expect(prints).toContainText('Proposed: 6');
 await expect(frames).toContainText('Current: 2');
 await expect(frames).toContainText('Proposed: 3');
 await expect(prints.getByRole('button',{name:'Revert changes to Prints',exact:true})).toBeVisible();
 await expect(frames.getByRole('button',{name:'Revert changes to Frames',exact:true})).toBeVisible();
 await action.press('Enter');
 await expect(action).toHaveAccessibleName('Sent for review');
 await expect(table.getByRole('status')).toHaveText('2 changes sent for review');
 expect(host.commands.filter(command=>command.type==='action.submit').map(command=>command.payload.payload))
  .toEqual([{changes:[{rowId:'prints',columnId:'quantity',value:6},{rowId:'frames',columnId:'quantity',value:3}]}]);
});

test('desktop saved delivery records keep Revert across actual grid overflow and recovery',async({page})=>{
 const host=await serveTaskFixture(page,savedDeliveryRecordsFixture('dark',{motion:'off'}));
 await page.goto('/');
 const table=page.locator('.editable-table'),grid=table.locator('.editable-table-scroll');
 const quantity=table.getByRole('spinbutton',{name:'Prints · Quantity',exact:true});
 const revert=table.getByRole('button',{name:'Revert changes to Prints',exact:true});
 const action=table.locator('.editable-review-action');
 const proposal=table.locator('.editable-record-proposal');
 const clippedWidth=()=>grid.evaluate(node=>node.scrollWidth-node.clientWidth);
 const source=INTERACTION_REVIEW_DATA.EditableTable;
 await quantity.fill('6');
 await expect.poll(clippedWidth).toBeLessThanOrEqual(1);
 await expect(proposal).toHaveCount(0);
 await revert.focus();
 const revertNode=await revert.elementHandle(),actionNode=await action.elementHandle();

 const overflowLabel='Frames '.repeat(25).trim();
 host.setInput('records',{...source,rows:source.rows.map(row=>row.id==='frames'?{...row,label:overflowLabel}:row)});
 await host.publish();
 await expect(table.getByRole('rowheader',{name:overflowLabel,exact:true})).toHaveCount(1);
 await expect.poll(clippedWidth).toBeGreaterThan(40);
 const summary=proposal.getByRole('group',{name:'Prints',exact:true});
 await expect(summary).toBeVisible();
 await expect(summary).toContainText('Current: 4');
 await expect(summary).toContainText('Proposed: 6');
 await expect(revert).toHaveCount(1);
 await expect(revert).toBeFocused();
 expect(await revert.evaluate((node,original)=>node===original,revertNode)).toBe(true);
 expect(await action.evaluate((node,original)=>node===original,actionNode)).toBe(true);

 host.setInput('records',source);
 await host.publish();
 await expect.poll(clippedWidth).toBeLessThanOrEqual(1);
 await expect(proposal).toHaveCount(0);
 await expect(revert).toBeFocused();
 expect(await revert.evaluate((node,original)=>node===original,revertNode)).toBe(true);

 const columns=source.columns.map(column=>{
  if(column.id!=='quantity'||column.type!=='number')return column;
  const {max,step,...unboundedQuantity}=column;
  return unboundedQuantity;
 });
 host.setInput('records',{...source,columns});
 await host.publish();
 await expect(quantity).not.toHaveAttribute('aria-valuemax','50');
 const longQuantity='123456789012345680000';
 await quantity.fill(longQuantity);
 await expect(quantity).toHaveValue(longQuantity);
 await expect.poll(clippedWidth).toBeLessThanOrEqual(1);
 const clippedInput=()=>quantity.evaluate(node=>node.scrollWidth-node.clientWidth);
 await expect.poll(clippedInput).toBeGreaterThan(20);
 await expect(summary,'The unclipped summary should show the whole valid numeric draft').toBeVisible({timeout:1500});
 await expect(summary).toContainText(`Proposed: ${longQuantity}`);
 await expect(revert).toHaveCount(1);
 expect(await revert.evaluate((node,original)=>node===original,revertNode)).toBe(true);
 expect(await action.evaluate((node,original)=>node===original,actionNode)).toBe(true);

 await quantity.fill('6');
 await expect(proposal).toHaveCount(0);
 await expect(quantity).toHaveAccessibleDescription('Was 4');
 expect(await revert.evaluate((node,original)=>node===original,revertNode)).toBe(true);
 expect(await action.evaluate((node,original)=>node===original,actionNode)).toBe(true);
 await revert.press('Enter');
 await expect(quantity).toBeFocused();
 await expect(quantity).toHaveValue('4');
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});

test('desktop saved delivery records keep a draft when the source changes during its held review',async({page})=>{
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const host=await serveTaskFixture(page,savedDeliveryRecordsFixture('dark',{motion:'off'}),async()=>{await held;});
 const source=INTERACTION_REVIEW_DATA.EditableTable;
 const submitted=()=>host.commands.filter(command=>command.type==='action.submit')
  .map(command=>({actionId:command.payload.actionId,payload:command.payload.payload}));
 try{
  await page.goto('/');
  const table=page.locator('.editable-table');
  const quantity=table.getByRole('spinbutton',{name:'Prints · Quantity',exact:true});
  const action=table.locator('.editable-review-action');
  const actions=await action.elementHandle(),cells=await quantity.elementHandle();
  await quantity.fill('6');
  await expect(quantity).toHaveAccessibleDescription('Was 4');
  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Sending…');
  await expect(action).toBeFocused();
  const command={actionId:'submitRecords',payload:{changes:[{rowId:'prints',columnId:'quantity',value:6}]}};
  await expect.poll(submitted).toEqual([command]);

  host.setInput('records',{...source,rows:source.rows.map(row=>row.id==='prints'?{...row,values:{...row.values,quantity:5}}:row)});
  await host.publish();
  await expect(quantity).toHaveAccessibleDescription('Was 5');
  await expect(quantity).toHaveValue('6');
  await expect(action).toBeFocused();
  await expect(action).toHaveAccessibleName('Sending…');
  await action.press('Enter');
  await expect(table.locator('.editable-record-proposal')).toHaveCount(0);
  release();
  await expect(action).toHaveAccessibleName('Send changes for review');
  await expect(action).toBeEnabled();
  await expect(table.getByRole('status')).toBeEmpty();
  await expect(action).toBeFocused();
  expect(await action.evaluate((node,original)=>node===original,actions)).toBe(true);
  expect(await quantity.evaluate((node,original)=>node===original,cells)).toBe(true);
  expect(submitted()).toEqual([command]);
  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Sent for review');
  await expect(table.getByRole('status')).toHaveText('1 change sent for review');
  expect(submitted()).toEqual([command,command]);
  await table.getByRole('button',{name:'Revert changes to Prints',exact:true}).press('Enter');
  await expect(quantity).toBeFocused();
  await expect(quantity).toHaveValue('5');
 }finally{release();}
});

test('editable records without an action keep and revert a local draft',async({page})=>{
 await page.setViewportSize({width:1920,height:1080});
 const snapshot=taskFixture({root:'records',elements:{records:{type:'EditableTable',props:{dataBinding:'data',stateKey:'draft'}}}},{data:records});
 const host=await serveTaskFixture(page,snapshot);
 await page.goto('/');
 const table=page.locator('.editable-table'),hours=table.getByRole('spinbutton',{name:'Design · Hours',exact:true});
 const action=table.locator('.editable-review-toolbar').getByRole('button');
 const proposal=table.getByRole('region',{name:'Proposed record changes',exact:true});
 await expect(hours).toHaveValue('4');
 await expect(action).toHaveCount(0);
 await hours.fill('7');
 await expect.poll(()=>host.snapshot.userStates[0].values.draft).toMatchObject({edits:{design:{hours:'7'}}});
 await page.reload();
 await expect(hours).toHaveValue('7');
 await expect(proposal.getByRole('group',{name:'Design',exact:true})).toContainText('Current: 4');
 await expect(proposal.getByRole('group',{name:'Design',exact:true})).toContainText('Proposed: 7');
 await expect(action).toHaveCount(0);
 await expect(table.getByRole('status')).toHaveCount(0);
 await proposal.getByRole('button',{name:'Revert changes to Design',exact:true}).click();
 await expect(table.getByRole('textbox',{name:'Design · Task',exact:true})).toBeFocused();
 await expect(hours).toHaveValue('4');
 await expect(proposal).toHaveCount(0);
 expect(host.snapshot.data[0].value).toEqual(records);
 expect(host.commands.filter(command=>command.type==='action.submit')).toEqual([]);
});

test('editable records mapped to a request receive a submission acknowledgment',async({page})=>{
 await page.setViewportSize({width:1920,height:1080});
 const snapshot=taskFixture({root:'records',elements:{records:{type:'EditableTable',props:{dataBinding:'data',stateKey:'draft',actionId:'submitDraft'}}}},{data:records});
 const artifact=snapshot.artifacts[0];
 const request={id:'planning-request',threadId:artifact.threadId,artifactId:artifact.id,revision:2,title:'Planning hours response',prompt:'Supply the proposed hours.',responseSchema:{
  type:'object',required:['changes'],properties:{changes:{type:'array',items:{type:'object',required:['rowId','columnId','value'],properties:{rowId:{type:'string'},columnId:{type:'string'},value:{type:'number'}}}}},
 },basis:[{id:'input-data',revision:1}],status:'pending' as const};
 snapshot.requests=[request];
 artifact.actions.submitDraft={kind:'request',requestId:request.id,requestRevision:request.revision};
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const host=await serveTaskFixture(page,snapshot,async command=>{
  await held;
  const accepted={...request,revision:3,status:'accepted' as const,response:command.payload.payload};
  snapshot.requests=[accepted];
  return {request:accepted,inputId:'fixture-request-response'};
 });
 const submitted=()=>host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}));
 try{
  await page.goto('/');
  const table=page.locator('.editable-table'),hours=table.getByRole('spinbutton',{name:'Design · Hours',exact:true});
  const action=table.locator('.editable-review-action'),status=table.getByRole('status');
  await expect(action).toBeDisabled();
  await expect.soft(action).toHaveAccessibleName('Submit changes',{timeout:750});
  await hours.fill('7');
  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Sending…');
  await expect(action).toBeDisabled();
  await expect(status).toBeEmpty();
  const expected=[{actionId:'submitDraft',payload:{changes:[{rowId:'design',columnId:'hours',value:7}]}}];
  await expect.poll(submitted).toEqual(expected);
  release();
  await expect(action).toHaveAttribute('data-phase','sent');
  await expect.soft(action).toHaveAccessibleName('Changes submitted',{timeout:750});
  await expect.soft(status).toHaveText('1 change submitted',{timeout:750});
  await expect(hours).toHaveValue('7');
  await expect(table.locator('.editable-original')).toHaveText('Was 4');
  expect(host.snapshot.data[0].value).toEqual(records);
  expect(submitted()).toEqual(expected);
 }finally{release();}
});

test('narrow editable records retain accessible headers and readable row labels after editing',async({page})=>{
 await page.setViewportSize({width:390,height:844});await open(page,'EditableTable');await page.goto('/');const hours=page.getByRole('spinbutton',{name:'Design \u00b7 Hours',exact:true});await hours.fill('7');await expect(hours.locator('..').locator('.editable-original')).toHaveText('Was 4');await page.evaluate(()=>Promise.all(document.getAnimations().filter(animation=>animation.playState==='running').map(animation=>animation.finished.catch(()=>{}))));
 const geometry=await page.locator('.editable-table').evaluate(node=>{const table=node.querySelector('table')!,header=table.querySelector('thead')!,row=table.querySelector('tbody tr')!,label=row.querySelector('th')!;return{header:header.getBoundingClientRect().height,row:row.getBoundingClientRect().height,label:label.getBoundingClientRect().width};});expect(geometry.header).toBeLessThan(65);expect(geometry.row).toBeLessThan(300);expect(geometry.label).toBeGreaterThan(60);
});


test('delivery fixture keeps every narrow typed field visible without an inner scroll',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const delivery=INTERACTION_REVIEW_DATA.EditableTable;
 const snapshot=taskFixture({root:'records',elements:{records:{type:'EditableTable',props:{dataBinding:'delivery',stateKey:'draft',actionId:'ask'}}}},{delivery});
 const host=await serveTaskFixture(page,snapshot);await page.goto('/');const table=page.locator('.editable-table');await expect(table).toBeVisible();
 const assertVisible=async()=>{const geometry=await table.evaluate(node=>{const artifact=node.getBoundingClientRect(),scroll=node.querySelector('.editable-table-scroll')!;return{overflow:scroll.scrollWidth>scroll.clientWidth+1||scroll.scrollHeight>scroll.clientHeight+1,fields:[...node.querySelectorAll('input,button[role="combobox"]')].map(control=>{const box=control.getBoundingClientRect();return{label:control.getAttribute('aria-label'),visible:box.width>20&&box.height>=30&&box.left>=artifact.left&&box.right<=artifact.right&&box.left>=0&&box.right<=innerWidth&&box.top>=0&&box.bottom<=innerHeight};})};});expect(geometry.overflow).toBe(false);expect(geometry.fields).toHaveLength(6);expect(geometry.fields.filter(field=>!field.visible)).toEqual([]);};
 await expect(table.getByRole('columnheader')).toHaveCount(5);await assertVisible();const quantity=page.getByRole('spinbutton',{name:'Prints \u00b7 Quantity',exact:true});await quantity.fill('6');await chooseField(page,'Prints \u00b7 Priority','Urgent');await chooseField(page,'Prints \u00b7 Ready','Yes');await assertVisible();await page.reload();await expect(quantity).toHaveValue('6');await assertVisible();await page.getByRole('button',{name:'Send changes for review',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({changes:[{rowId:'prints',columnId:'quantity',value:6},{rowId:'prints',columnId:'priority',value:'urgent'},{rowId:'prints',columnId:'ready',value:true}]});await page.setViewportSize({width:1440,height:1000});await table.evaluate(node=>(node as HTMLElement).style.width='320px');await assertVisible();
});

test('review navigation moves only the arriving material and leaves unchanged snapshots and comment focus quiet',async({page})=>{
 await page.addInitScript(()=>{
  const animate=Element.prototype.animate;
  Object.assign(window,{materialMotionCount:0});
  Element.prototype.animate=function(frames,options){if(this.matches('.review-item-material'))(window as unknown as {materialMotionCount:number}).materialMotionCount++;return animate.call(this,frames,options);};
 });
 const {host}=await open(page,'ReviewQueue');await page.goto('/');
 const comment=page.getByRole('textbox',{name:'Review comment',exact:true});await comment.fill('Keep the existing callers compatible.');
 await comment.evaluate(node=>Object.assign(window,{reviewCommentNode:node}));
 expect(await page.evaluate(()=>(window as unknown as {materialMotionCount:number}).materialMotionCount)).toBe(0);
 await page.getByRole('button',{name:'Next item',exact:true}).evaluate(node=>(node as HTMLButtonElement).click());
 await expect(page.getByRole('article',{name:'Cover empty input',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>(window as unknown as {materialMotionCount:number}).materialMotionCount)).toBe(1);
 await expect(comment).toBeFocused();expect(await comment.evaluate(node=>node===(window as unknown as {reviewCommentNode:Node}).reviewCommentNode)).toBe(true);
 await host.publish();await page.evaluate(()=>document.documentElement.dataset.theme='light');
 expect(await page.evaluate(()=>(window as unknown as {materialMotionCount:number}).materialMotionCount)).toBe(1);
 await page.emulateMedia({reducedMotion:'reduce'});await expect.poll(()=>page.locator('.review-item-material').evaluate(node=>node.getAnimations().length)).toBe(0);
 await page.getByRole('button',{name:'Previous item',exact:true}).evaluate(node=>(node as HTMLButtonElement).click());
 await expect(page.getByRole('article',{name:'Keep the public API',exact:true})).toBeVisible();await expect(comment).toHaveValue('Keep the existing callers compatible.');
 expect(await page.evaluate(()=>(window as unknown as {materialMotionCount:number}).materialMotionCount)).toBe(1);
 await page.reload();await expect(page.getByRole('article',{name:'Keep the public API',exact:true})).toBeVisible();expect(await page.evaluate(()=>(window as unknown as {materialMotionCount:number}).materialMotionCount)).toBe(0);
});

test('resetting the final parameter returns focus to its control while the proposal collapses inertly',async({page})=>{
 await open(page,'ParameterControls');await page.goto('/');
 const quality=page.getByRole('slider',{name:'Quality',exact:true});await quality.focus();await quality.press('ArrowRight');
 const proposal=page.locator('.parameter-proposal'),region=page.locator('.parameter-proposal-region');await expect(proposal).toContainText('85');
 await expect.poll(()=>region.evaluate(node=>node.getBoundingClientRect().height)).toBeGreaterThan(70);
 await proposal.evaluate(node=>Object.assign(window,{parameterProposalNode:node}));
 await page.getByRole('button',{name:'Reset Quality',exact:true}).click();
 await expect(quality).toBeFocused();await expect(quality).toHaveValue('80');
 expect(await proposal.evaluate(node=>node===(window as unknown as {parameterProposalNode:Node}).parameterProposalNode)).toBe(true);
 await expect(region).toHaveAttribute('inert','');await expect(proposal).toContainText('85');
 await expect.poll(()=>region.evaluate(node=>node.getBoundingClientRect().height)).toBe(0);
 await page.emulateMedia({reducedMotion:'reduce'});await quality.press('ArrowRight');await expect(region).not.toHaveAttribute('inert','');
 await page.getByRole('button',{name:'Reset Quality',exact:true}).click();await expect(quality).toBeFocused();
 expect(await region.evaluate(node=>node.getBoundingClientRect().height)).toBe(0);
});

test('rapid review reversal continues from the displayed frame instead of restarting the entrance',async({page})=>{
 await open(page,'ReviewQueue');await page.goto('/');
 await page.getByRole('button',{name:'Next item',exact:true}).click();
 const material=page.locator('.review-item-material');await expect(material).toHaveAttribute('aria-label','Cover empty input');
 const before=await material.evaluate(node=>{const animation=node.getAnimations()[0];animation.pause();animation.currentTime=70;const style=getComputedStyle(node);return {opacity:style.opacity,transform:style.transform};});
 await page.getByRole('button',{name:'Previous item',exact:true}).evaluate(node=>(node as HTMLButtonElement).click());
 await expect(material).toHaveAttribute('aria-label','Keep the public API');
 const start=await material.evaluate(node=>(node.getAnimations()[0].effect as KeyframeEffect).getKeyframes()[0]);
 expect(Number(start.opacity)).toBeCloseTo(Number(before.opacity),4);expect(start.transform).toBe(before.transform);
 await expect.poll(()=>material.evaluate(node=>node.getAnimations().length)).toBe(0);
});

test('editable table acknowledges the exact review without resizing its button or clearing drafts',async({page})=>{
 const {host}=await open(page,'EditableTable');
 let release!:()=>void,started!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const sending=new Promise<void>(resolve=>{started=resolve;});
 await page.route('**/api/commands',async route=>{
  if(route.request().postDataJSON().type==='action.submit'){started();await held;}
  return route.fallback();
 });
 try{
  await page.goto('/');
  const table=page.locator('.editable-table'),hours=table.getByRole('spinbutton',{name:'Design · Hours'});
  const review=table.getByRole('button',{name:'Review changes',exact:true});
  await hours.fill('7');
  await expect(table.getByRole('region',{name:'Proposed record changes',exact:true})).toBeVisible();
  const node=await review.elementHandle(),before=(await review.boundingBox())!.width;
  await review.focus();
  await page.keyboard.press('Enter');
  await sending;
  const pending=table.getByRole('button',{name:'Sending…',exact:true});
  await expect(pending).toBeFocused();
  expect((await pending.boundingBox())!.width).toBeCloseTo(before,0);
  release();
  const accepted=table.getByRole('button',{name:'Sent for review',exact:true});
  await expect(accepted).toBeFocused();
  await expect(table.getByRole('status').filter({hasText:'1 change sent for review'})).toHaveCount(1);
  expect((await accepted.boundingBox())!.width).toBeCloseTo(before,0);
  expect(await accepted.evaluate((current,initial)=>current===initial,node)).toBe(true);
  await expect(hours).toHaveValue('7');
  await expect(table.locator('.editable-original').first()).toHaveText('Was 4');
  host.setInput('data',{...records,rows:[...records.rows].reverse()});
  await host.publish();
  await expect(table.getByRole('rowheader').first()).toHaveText('Verify');
  await expect(accepted).toBeFocused();
  await page.keyboard.press('Enter');
  expect(host.commands.filter(command=>command.type==='action.submit').map(command=>command.payload.payload))
   .toEqual([{changes:[{rowId:'design',columnId:'hours',value:7}]}]);
 }finally{release();}
});

test('an older editable review receipt does not acknowledge a newer draft',async({page})=>{
 const {host}=await open(page,'EditableTable');
 let release!:()=>void,started!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const sending=new Promise<void>(resolve=>{started=resolve;});
 await page.route('**/api/commands',async route=>{
  if(route.request().postDataJSON().type==='action.submit'){started();await held;}
  return route.fallback();
 });
 try{
  await page.goto('/');
  const table=page.locator('.editable-table'),hours=table.getByRole('spinbutton',{name:'Design · Hours'});
  await hours.fill('7');
  await table.getByRole('button',{name:'Review changes',exact:true}).click();
  await sending;
  await hours.fill('8');
  release();
  await expect(table.getByRole('button',{name:'Review changes',exact:true})).toBeEnabled();
  await expect(table.getByRole('button',{name:'Sent for review',exact:true})).toHaveCount(0);
  await expect(hours).toHaveValue('8');
  await expect(hours).toBeFocused();
  await expect(table.getByRole('region',{name:'Proposed record changes',exact:true})).toBeVisible();
  expect(host.commands.filter(command=>command.type==='action.submit').map(command=>command.payload.payload))
   .toEqual([{changes:[{rowId:'design',columnId:'hours',value:7}]}]);
 }finally{release();}
});

test('editable review rejection leaves the latest typed draft and an actionable error',async({page})=>{
 await open(page,'EditableTable');
 let release!:()=>void,started!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const sending=new Promise<void>(resolve=>{started=resolve;});
 let submitted:unknown;
 await page.route('**/api/commands',async route=>{
  const command=route.request().postDataJSON();
  if(command.type!=='action.submit')return route.fallback();
  submitted=command.payload.payload;
  started();
  await held;
  return route.fulfill({status:409,json:{error:{code:'REVIEW_REJECTED',message:'The review could not be sent. Try again.'}}});
 });
 try{
  await page.goto('/');
  const table=page.locator('.editable-table'),hours=table.getByRole('spinbutton',{name:'Design · Hours'});
  await hours.fill('7');
  await table.getByRole('button',{name:'Review changes',exact:true}).click();
  await sending;
  await hours.fill('8');
  release();
  await expect(table.getByRole('status').filter({hasText:'The review could not be sent. Try again.'})).toBeVisible();
  await expect(table.getByRole('button',{name:'Review changes',exact:true})).toBeEnabled();
  await expect(table.getByRole('button',{name:'Sent for review',exact:true})).toHaveCount(0);
  await expect(hours).toHaveValue('8');
  await expect(hours).toBeFocused();
  expect(submitted).toEqual({changes:[{rowId:'design',columnId:'hours',value:7}]});
 }finally{release();}
});
