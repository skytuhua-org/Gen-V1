import {test,expect} from '@playwright/test';
import {taskFixture,serveTaskFixture} from './task-interface-fixture';
const spec={root:'text',elements:{text:{type:'Text',props:{text:'Checkout review'}}}};
test('Resume explicitly resets a saved nondefault effort when Default is chosen',async({page})=>{const snapshot=taskFixture(spec);snapshot.threads[0].status='stopped';snapshot.threads[0].thinkingLevel='high';const host=await serveTaskFixture(page,snapshot);await page.route('**/api/models*',route=>route.fulfill({json:{models:[{id:'test/model',name:'Fixture',provider:'test',thinkingLevels:['low','high']}]}}));await page.goto('/');const trigger=page.getByRole('combobox',{name:'Model',exact:true});await expect(trigger).toContainText('High',{timeout:15000});await trigger.click();const picker=page.getByRole('dialog',{name:'Model and reasoning',exact:true});await expect(picker.getByRole('radio',{name:'High',exact:true})).toHaveAttribute('aria-checked','true');await picker.getByRole('radio',{name:'Default',exact:true}).click();await trigger.click();await page.getByRole('button',{name:'Resume',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='run.resume')?.payload).toMatchObject({thinkingLevel:null});});
test('Resume uses the visible effort choice for a stopped task',async({page})=>{const snapshot=taskFixture(spec);snapshot.threads[0].status='stopped';snapshot.threads[0].thinkingLevel='low';const host=await serveTaskFixture(page,snapshot);await page.route('**/api/models*',route=>route.fulfill({json:{models:[{id:'test/model',name:'Fixture',provider:'test',thinkingLevels:['low','high']}]}}));await page.goto('/');const trigger=page.getByRole('combobox',{name:'Model',exact:true});await expect(trigger).toContainText('Low');await trigger.click();const picker=page.getByRole('dialog',{name:'Model and reasoning',exact:true});await expect(picker.getByRole('radio',{name:'Low',exact:true})).toHaveAttribute('aria-checked','true');await picker.getByRole('radio',{name:'High',exact:true}).click();await trigger.click();await page.getByRole('button',{name:'Resume',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='run.resume')?.payload).toMatchObject({thinkingLevel:'high',modelId:'test/model'});});
test('a RESUME_REQUIRED send failure offers Resume in the error banner and recovers the thread',async({page})=>{
 const snapshot=taskFixture(spec);snapshot.threads[0].status='stopped';
 const host=await serveTaskFixture(page,snapshot);
 await page.route('**/api/models*',route=>route.fulfill({json:{models:[{id:'test/model',name:'Fixture',provider:'test',thinkingLevels:['low','high']}]}}));
 await page.route('**/api/commands',async route=>{
  const command=route.request().postDataJSON() as {type:string};
  if(command.type==='message.send')return route.fulfill({status:409,json:{error:{code:'RESUME_REQUIRED',message:'Resume this thread before sending more work'}}});
  if(command.type==='run.resume'){snapshot.threads[0].status='working';snapshot.threads[0].runId='resumed-run';}
  return route.fallback();
 });
 await page.goto('/');
 await page.getByRole('textbox',{name:'Message',exact:true}).fill('Continue the repair');
 await page.getByRole('button',{name:'Send message',exact:true}).click();
 const banner=page.locator('.composer-error',{hasText:'Resume this thread before sending more work'});
 await expect(banner).toBeVisible();
 await banner.getByRole('button',{name:'Resume thread',exact:true}).click();
 await expect.poll(()=>host.commands.some(command=>command.type==='run.resume')).toBe(true);
 await expect(banner).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Resume',exact:true})).toHaveCount(0);
 await expect(page.locator('.working-status.run-strip')).toContainText('Working…');
});
test('the resume strip stays reachable above the composer while reading earlier messages',async({page})=>{
 const snapshot=taskFixture(spec);snapshot.threads[0].status='stopped';
 for(let index=0;index<80;index++)snapshot.messages.push({id:`history-${index}`,threadId:'task-thread',role:index%2?'assistant':'user',content:`Earlier exchange ${index}.`,runId:null,createdAt:new Date(Date.UTC(2026,9,29,23,0,index)).toISOString()});
 await serveTaskFixture(page,snapshot);
 await page.route('**/api/models*',route=>route.fulfill({json:{models:[{id:'test/model',name:'Fixture',provider:'test',thinkingLevels:['low','high']}]}}));
 await page.goto('/');
 const resume=page.getByRole('button',{name:'Resume',exact:true});
 await expect(resume).toBeVisible();
 await page.getByLabel('Conversation',{exact:true}).evaluate(node=>{node.scrollTop=0;});
 await expect(resume).toBeInViewport();
});
test('integrated composer preserves a PR draft and displays only recorded diff counts',async({page})=>{
 const snapshot=taskFixture(spec);snapshot.threads[0].projectId='project';snapshot.data.push({id:'diff',threadId:'task-thread',revision:1,createdAt:new Date().toISOString(),provenance:'resource fixture; git diff; exact source',value:{stdout:'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1,2 @@\n-old\n+new\n+next\n'}});
 const host=await serveTaskFixture(page,snapshot);await page.route('**/api/projects/project/publish/draft*',route=>route.fulfill({status:403,json:{error:{code:'CAPABILITY_DENIED',message:'Workspace publishing is disabled.'}}}));await page.route('**/api/projects/project/context*',route=>route.fulfill({json:{project:{id:'project',name:'Fixture project',authority:{kind:'local'},createdAt:'2026-11-04T00:00:00Z'},threadId:'task-thread',machineName:'Fixture',editor:{available:false,label:'Editor'},branch:null,head:null,changes:{added:2,removed:1,files:1},lineage:[],scripts:[],capabilities:{git:true,terminal:false,pullRequests:true}}}));await page.goto('/');const draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Keep my context');
 await expect(page.getByRole('button',{name:'Inspect changes',exact:true})).toContainText('+2');await page.getByRole('button',{name:'Create PR',exact:true}).click();await expect(draft).toHaveValue('Create a pull request for the current changes.\n\nKeep my context');expect(host.commands.filter(command=>command.type==='message.send')).toHaveLength(0);
 await page.reload();await expect(draft).toHaveValue('Create a pull request for the current changes.\n\nKeep my context');await page.getByRole('button',{name:'Inspect changes',exact:true}).click();await expect(page.getByRole('tab',{name:'Diff',exact:true})).toHaveAttribute('aria-selected','true');
});
test('integrated voice appends to the latest draft and thinking selection reaches the message command',async({page})=>{
 await page.addInitScript(()=>{class Recognition{onstart:(()=>void)|null=null;onend:(()=>void)|null=null;onresult:((event:unknown)=>void)|null=null;constructor(){Object.assign(window,{testRecognition:this});}start(){this.onstart?.();}stop(){this.onend?.();}abort(){this.onend?.();}}Object.assign(window,{SpeechRecognition:Recognition});});
 const host=await serveTaskFixture(page,taskFixture(spec));await page.route('**/api/models*',route=>route.fulfill({json:{models:[{id:'test/model',name:'Fixture',provider:'test',thinkingLevels:['low','high']}]}}));await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Original');await page.getByRole('button',{name:'Start voice input',exact:true}).click();await draft.fill('Newer draft');await page.evaluate(()=>(window as unknown as {testRecognition:{onresult:(event:unknown)=>void}}).testRecognition.onresult({resultIndex:0,results:[{isFinal:true,length:1,0:{transcript:'with dictated text'}}]}));await expect(draft).toHaveValue('Newer draft with dictated text');expect(host.commands.some(command=>command.type==='message.send')).toBe(false);
 await page.getByRole('combobox',{name:'Model',exact:true}).click();await page.getByRole('dialog',{name:'Model and reasoning',exact:true}).getByRole('radio',{name:'High',exact:true}).click();await page.getByRole('combobox',{name:'Model',exact:true}).click();await page.reload();await expect(page.locator('.model-picker-trigger-effort')).toHaveText('High');await page.getByRole('button',{name:'Send message',exact:true}).click();await expect.poll(()=>host.commands.find(command=>command.type==='message.send')?.payload).toMatchObject({content:'Newer draft with dictated text',thinkingLevel:'high',modelId:'test/model'});
});
test('fresh assistant messages reveal, while restored history and unchanged snapshots remain quiet',async({page})=>{
 await page.addInitScript(()=>{const animate=Element.prototype.animate;Object.assign(window,{sentenceStarts:0});Element.prototype.animate=function(...args){if((this as HTMLElement).dataset.revealStart!==undefined)(window as unknown as {sentenceStarts:number}).sentenceStarts++;return animate.apply(this,args);};});
 const snapshot=taskFixture(spec),host=await serveTaskFixture(page,snapshot);await page.goto('/');await expect(page.getByText(snapshot.messages[0].content,{exact:true})).toBeVisible();expect(await page.evaluate(()=>(window as unknown as {sentenceStarts:number}).sentenceStarts)).toBe(0);
 snapshot.messages.push({id:'new-answer',threadId:'task-thread',runId:null,role:'assistant',content:'The checkout failure comes from the quantity calculation. The public API can stay unchanged.',createdAt:new Date().toISOString()});await host.publish();await expect(page.getByText(snapshot.messages[1].content,{exact:true})).toBeVisible();await expect.poll(()=>page.evaluate(()=>(window as unknown as {sentenceStarts:number}).sentenceStarts)).toBeGreaterThan(0);const count=await page.evaluate(()=>(window as unknown as {sentenceStarts:number}).sentenceStarts);await host.publish();expect(await page.evaluate(()=>(window as unknown as {sentenceStarts:number}).sentenceStarts)).toBe(count);await page.reload();await expect(page.getByText(snapshot.messages[1].content,{exact:true})).toBeVisible();expect(await page.evaluate(()=>(window as unknown as {sentenceStarts:number}).sentenceStarts)).toBe(0);
});

test('the composer textarea is focused on a new conversation and on an empty thread',async({page})=>{
 const empty=taskFixture(spec);empty.threads=[];empty.activeThreadId=null;empty.messages=[];empty.artifacts=[];empty.userStates=[];
 await serveTaskFixture(page,empty);
 await page.goto('/');
 await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeFocused({timeout:15000});
 const blank=taskFixture(spec);blank.messages=[];blank.artifacts=[];blank.userStates=[];
 await serveTaskFixture(page,blank);
 await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 await expect(draft).toBeFocused({timeout:15000});
 await draft.pressSequentially('hello');
 await expect(draft).toHaveValue('hello');
});
test('the composer does not steal focus on a conversation with history',async({page})=>{
 const snapshot=taskFixture(spec);
 await serveTaskFixture(page,snapshot);
 await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 await expect(draft).toBeVisible();
 await page.waitForTimeout(300);
 expect(await page.evaluate(()=>document.activeElement instanceof HTMLElement?document.activeElement.getAttribute('aria-label'):null)).not.toBe('Message');
});

test('an open dialog at mount suppresses composer autofocus',async({page})=>{
 const empty=taskFixture(spec);empty.messages=[];
 await serveTaskFixture(page,empty);
 await page.route(url=>url.pathname==='/'||url.pathname==='/index.html',async route=>{
  const response=await route.fetch();const html=await response.text();
  await route.fulfill({response,body:html.replace('</body>','<div role="dialog" aria-modal="true" id="fixture-modal"></div></body>')});
 });
 await page.goto('/');
 const textarea=page.getByRole('textbox',{name:'Message',exact:true});await textarea.waitFor();
 await expect(textarea).toBeEnabled();
 expect(await page.evaluate(()=>document.activeElement?.tagName)).not.toBe('TEXTAREA');
});

test('enter send restores focus to the migrated thread composer',async({page})=>{
 const empty=taskFixture(spec);empty.threads=[];empty.activeThreadId=null;empty.messages=[];empty.artifacts=[];empty.userStates=[];
 const host=await serveTaskFixture(page,empty);
 await page.route('**/api/commands',async route=>{
  const command=route.request().postDataJSON() as {type:string;id:string;payload:Record<string,unknown>};
  if(command.type==='thread.create'){
   empty.threads.push({id:'created-thread',title:'New task',projectName:'Fixture project',status:'ready',epoch:0,runId:null,modelId:'test/model',sessionPath:'fixture',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
   empty.activeThreadId='created-thread';empty.seq++;
   return route.fulfill({json:{commandId:command.id,seq:empty.seq,result:{id:'created-thread'}}});
  }
  if(command.type==='message.send'){
   const created=empty.threads.find(thread=>thread.id==='created-thread');
   if(created){created.status='working';created.runId='created-run';empty.messages.push({id:'created-reply',threadId:'created-thread',role:'assistant',content:'Fixture reply',runId:'created-run',createdAt:new Date().toISOString()});}
  }
  return route.fallback();
 });
 await page.goto('/');
 await page.setViewportSize({width:430,height:760});
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 await expect(draft).toBeFocused({timeout:15000});
 await draft.fill('focus probe');
 await draft.press('Enter');
 await expect.poll(()=>host.commands.some(command=>command.type==='message.send')).toBe(true);
 await expect(draft).toHaveValue('');
 await expect(draft).toBeFocused();
 expect(await draft.evaluate(node=>[(node as HTMLTextAreaElement).selectionStart,(node as HTMLTextAreaElement).selectionEnd])).toEqual([0,0]);
});

test('pointer send restores focus and failed send restores the original caret',async({page})=>{
 const snapshot=taskFixture(spec);
 const host=await serveTaskFixture(page,snapshot);
 await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 await draft.fill('focus probe');
 await page.getByRole('button',{name:'Send message',exact:true}).click();
 await expect.poll(()=>host.commands.some(command=>command.type==='message.send')).toBe(true);
 await expect(draft).toHaveValue('');
 await expect(draft).toBeFocused();
 expect(await draft.evaluate(node=>[(node as HTMLTextAreaElement).selectionStart,(node as HTMLTextAreaElement).selectionEnd])).toEqual([0,0]);

 await draft.fill('retained draft');
 await draft.evaluate(node=>(node as HTMLTextAreaElement).setSelectionRange(3,3));
 await page.route('**/api/commands',async route=>{
  const command=route.request().postDataJSON() as {type:string};
  if(command.type==='message.send')return route.fulfill({status:500,json:{error:{code:'SEND_FAILED',message:'Send failed'}}});
  return route.fallback();
 });
 await page.getByRole('button',{name:'Send message',exact:true}).click();
 await expect(page.locator('.composer-error')).toBeVisible();
 await expect(draft).toHaveValue('retained draft');
 await expect(draft).toBeFocused();
 expect(await draft.evaluate(node=>[(node as HTMLTextAreaElement).selectionStart,(node as HTMLTextAreaElement).selectionEnd])).toEqual([3,3]);
});

test('composer focus restoration does not steal outside focus chosen during send',async({page})=>{
 const snapshot=taskFixture(spec);
 const host=await serveTaskFixture(page,snapshot);
 await page.route('**/api/commands',async route=>{
  const command=route.request().postDataJSON() as {type:string};
  if(command.type==='message.send')await new Promise(resolve=>setTimeout(resolve,250));
  return route.fallback();
 });
 await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 await draft.fill('focus probe');
 await draft.press('Enter');
 await expect.poll(()=>host.commands.some(command=>command.type==='message.send')).toBe(true);
 const search=page.getByRole('textbox',{name:'Search threads',exact:true});
 await search.click();
 await expect(draft).toHaveValue('');
 await expect(search).toBeFocused();
});

test('composer focus restoration preserves a dialog opened during send',async({page})=>{
 const snapshot=taskFixture(spec);
 const host=await serveTaskFixture(page,snapshot);
 let sendSeen=false,releaseSend=()=>{};
 const sendGate=new Promise<void>(resolve=>{releaseSend=resolve;});
 await page.route('**/api/commands',async route=>{
  const command=route.request().postDataJSON() as {type:string};
  if(command.type==='message.send'){sendSeen=true;await sendGate;}
  return route.fallback();
 });
 await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 await draft.fill('focus probe');
 await draft.press('Enter');
 await expect.poll(()=>sendSeen).toBe(true);
 await page.getByRole('button',{name:'App controls',exact:true}).click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click();
 const settings=page.getByRole('dialog',{name:'Settings',exact:true});
 await expect(settings).toBeVisible();
 releaseSend();
 await expect.poll(()=>host.commands.some(command=>command.type==='message.send')).toBe(true);
 await expect(draft).toHaveValue('');
 await expect(settings).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>document.activeElement instanceof HTMLElement&&document.activeElement.closest('dialog,[role="dialog"]')!==null)).toBe(true);
});

test('reduced motion does not change composer focus restoration or add animation',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 const snapshot=taskFixture(spec);
 const host=await serveTaskFixture(page,snapshot);
 await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 await draft.fill('focus probe');
 await draft.press('Enter');
 await expect.poll(()=>host.commands.some(command=>command.type==='message.send')).toBe(true);
 await expect(draft).toHaveValue('');
 await expect(draft).toBeFocused();
 expect(await draft.evaluate(node=>[(node as HTMLTextAreaElement).selectionStart,(node as HTMLTextAreaElement).selectionEnd])).toEqual([0,0]);
 expect(await draft.evaluate(node=>node.getAnimations().filter(animation=>animation.playState==='running').length)).toBe(0);
});

test('composition started during a pending send keeps the composition owner',async({page})=>{
 const snapshot=taskFixture(spec);
 const host=await serveTaskFixture(page,snapshot);
 let sendSeen=false,releaseSend=()=>{};
 const sendGate=new Promise<void>(resolve=>{releaseSend=resolve;});
 await page.route('**/api/commands',async route=>{
  const command=route.request().postDataJSON() as {type:string};
  if(command.type==='message.send'){sendSeen=true;await sendGate;}
  return route.fallback();
 });
 await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 await draft.fill('focus probe');
 await draft.press('Enter');
 await expect.poll(()=>sendSeen).toBe(true);
 const search=page.getByRole('textbox',{name:'Search threads',exact:true});
 await search.click();
 await search.dispatchEvent('compositionstart');
 releaseSend();
 await expect.poll(()=>host.commands.some(command=>command.type==='message.send')).toBe(true);
 await expect(draft).toHaveValue('');
 await expect(search).toBeFocused();
 await search.dispatchEvent('compositionend');
});

test('composer focus restoration does not target an inactive split pane',async({page})=>{
 await page.setViewportSize({width:1280,height:800});
 const snapshot=taskFixture(spec);
 const host=await serveTaskFixture(page,snapshot);
 let sendSeen=false,releaseSend=()=>{};
 const sendGate=new Promise<void>(resolve=>{releaseSend=resolve;});
 await page.route('**/api/commands',async route=>{
  const command=route.request().postDataJSON() as {type:string};
  if(command.type==='message.send'){sendSeen=true;await sendGate;}
  return route.fallback();
 });
 await page.goto('/');
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 await expect(draft).toBeEnabled({timeout:15000});
 await draft.fill('focus probe');
 await draft.press('Enter');
 await expect.poll(()=>sendSeen).toBe(true);
 await page.getByRole('button',{name:'Area actions',exact:true}).click();
 await page.getByRole('menuitem',{name:'Split left / right',exact:true}).click();
 await expect(page.getByText('Empty area',{exact:true})).toBeVisible();
 await page.setViewportSize({width:620,height:800});
 await expect(draft).toBeHidden();
 releaseSend();
 await expect.poll(()=>host.commands.some(command=>command.type==='message.send')).toBe(true);
 await expect(page.locator('textarea[aria-label="Message"]')).toHaveValue('');
 expect(await page.evaluate(()=>document.activeElement instanceof HTMLTextAreaElement&&document.activeElement.getAttribute('aria-label')==='Message')).toBe(false);
});

test('disabled composer controls expose their reasons through aria-describedby',async({page})=>{
 const snapshot=taskFixture(spec);
 await serveTaskFixture(page,snapshot);
 await page.route('**/api/models*',route=>route.fulfill({json:{models:[]}}));
 await page.goto('/');
 // Unavailable bound-model state: the picker keeps a recovery path while the send button exposes its disabled reason.
 const model=page.getByRole('combobox',{name:'Model, test/model, unavailable',exact:true});
 await expect(model).toBeEnabled({timeout:15000});
 await expect(model).toHaveAttribute('data-unavailable','true');
 await model.click();
 await expect(page.getByRole('heading',{name:'No models available',exact:true})).toBeVisible();
 await expect(page.getByText('Connect the original account to use this conversation.',{exact:true})).toBeVisible();
 await page.getByRole('searchbox',{name:'Search models',exact:true}).press('Escape');
 const send=page.getByRole('button',{name:'Send message',exact:true});
 await expect(send).toBeDisabled();
 const sendDesc=await send.getAttribute('aria-describedby');
 expect(sendDesc).toBeTruthy();
 await expect(page.locator('[id="'+sendDesc+'"]')).toHaveText('Connect an available model in Settings to send.');
 await page.getByRole('textbox',{name:'Message',exact:true}).fill('Keep this draft visible');
 await expect(page.locator('.composer-caption')).toContainText('The model used by this conversation is unavailable.');
 await expect(page.locator('.composer-caption')).not.toContainText('Enhance is unavailable for this model.');
});
test('the disabled new-conversation saved-drafts trigger exposes its reason through aria-describedby',async({page})=>{
 const snapshot=taskFixture(spec);snapshot.threads=[];snapshot.activeThreadId=null;snapshot.messages=[];
 await serveTaskFixture(page,snapshot);
 await page.goto('/');
 const drafts=page.getByRole('button',{name:'Saved drafts',exact:true});
 await expect(drafts).toBeDisabled({timeout:15000});
 expect(await drafts.getAttribute('title')).toBe('Start a conversation to save named drafts.');
 const draftsDesc=await drafts.getAttribute('aria-describedby');
 expect(draftsDesc).toBeTruthy();
 await expect(page.locator('[id="'+draftsDesc+'"]')).toHaveText('Start a conversation to save named drafts.');
});

test('project-dependent composer task actions appear only with project context',async({page})=>{
 const empty=taskFixture(spec);empty.threads=[];empty.activeThreadId=null;empty.messages=[];empty.artifacts=[];empty.userStates=[];
 await serveTaskFixture(page,empty);await page.goto('/');
 await expect(page.getByRole('button',{name:'Inspect changes',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Create PR',exact:true})).toHaveCount(0);
 await expect(page.locator('.composer-secondary-actions')).toHaveCount(0);
 await page.getByRole('button',{name:'Attach files',exact:true}).focus();await page.keyboard.press('Tab');
 await expect(page.getByRole('button',{name:'Select project',exact:true})).toBeFocused();
 await page.setViewportSize({width:390,height:760});
 await page.getByRole('button',{name:'More composer actions',exact:true}).click();
 const compactMenu=page.getByRole('menu',{name:'More composer actions',exact:true});
 await expect(compactMenu).toBeVisible();
 await expect(compactMenu.getByRole('menuitem',{name:'Inspect changes',exact:true})).toHaveCount(0);
 await expect(compactMenu.getByRole('menuitem',{name:'Create PR',exact:true})).toHaveCount(0);

 const browserContext=page.context();await page.close();const connectedPage=await browserContext.newPage();
 const projectless=taskFixture(spec);projectless.threads[0].projectName=null;
 const host=await serveTaskFixture(connectedPage,projectless);
 await connectedPage.route('**/api/projects/project/context*',route=>route.fulfill({json:{project:{id:'project',name:'Fixture project',authority:{kind:'local'},createdAt:'2026-11-04T00:00:00Z'},threadId:'task-thread',machineName:'Fixture',editor:{available:false,label:'Editor'},branch:null,head:null,changes:{added:0,removed:0,files:0},lineage:[],scripts:[],capabilities:{git:true,terminal:false,pullRequests:true}}}));
 await connectedPage.goto('/');
 await expect(connectedPage.getByRole('button',{name:'Inspect changes',exact:true})).toHaveCount(0);
 await expect(connectedPage.getByRole('button',{name:'Create PR',exact:true})).toHaveCount(0);
 const draft=connectedPage.getByRole('textbox',{name:'Message',exact:true});
 await draft.fill('draft must stay');await draft.evaluate(node=>(node as HTMLTextAreaElement).setSelectionRange(5,5));
 projectless.threads[0].projectId='project';projectless.threads[0].projectName='Fixture project';await host.publish();
 const changes=connectedPage.getByRole('button',{name:'Inspect changes',exact:true}),createPR=connectedPage.getByRole('button',{name:'Create PR',exact:true});
 await expect(changes).toBeVisible();await expect(createPR).toBeVisible();await expect(changes).toBeEnabled();await expect(createPR).toBeEnabled();
 await expect(draft).toHaveValue('draft must stay');await expect(draft).toBeFocused();
 expect(await draft.evaluate(node=>[(node as HTMLTextAreaElement).selectionStart,(node as HTMLTextAreaElement).selectionEnd])).toEqual([5,5]);
 await createPR.focus();await expect(createPR).toBeFocused();
 delete projectless.threads[0].projectId;projectless.threads[0].projectName=null;await host.publish();
 await expect(changes).toHaveCount(0);await expect(createPR).toHaveCount(0);await expect(connectedPage.locator('.composer-secondary-actions')).toHaveCount(0);
 await expect(connectedPage.getByRole('button',{name:'Select project',exact:true})).toBeFocused();
 await expect(draft).toHaveValue('draft must stay');
});
