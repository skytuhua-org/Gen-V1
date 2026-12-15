import {test,expect,type Page} from '@playwright/test';
import {serveTaskFixture,taskFixture,growingQaSpec} from './task-interface-fixture';
import {expectArtifactGeometry,holdArtifactJournal,releaseArtifactJournal,serveArtifactSettleFixture} from './artifact-settle-host';

async function mount(page:Page,kind:'markdown'|'artifact'|'reveal',props:Record<string,unknown>){
 await serveTaskFixture(page,taskFixture({root:'retained',elements:{retained:{type:'Text',props:{text:'Retained history.'}}}}));await page.goto('/');await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();await expect(page.locator('html')).toHaveAttribute('data-motion','system');
 const motionSource=await(await page.request.get('/src/task-motion.tsx')).text(),mainSource=await(await page.request.get('/src/main.tsx')).text();
 const modules={react:motionSource.match(/["']([^"']*\/react\.js[^"']*)["']/)![1],dom:mainSource.match(/["']([^"']*\/react-dom_client\.js[^"']*)["']/)![1]};
 await page.evaluate(async({kind,props,modules})=>{
  const reactModule=await import(modules.react),domModule=await import(modules.dom),React=reactModule.default??reactModule,DOM=domModule.default??domModule;
  const motionPath='/src/task-motion.tsx',markdownPath='/src/Markdown.tsx',revealPath='/src/SentenceReveal.tsx';const motion=await import(motionPath),markdown=await import(markdownPath),reveal=await import(revealPath);
  const target=document.createElement('section');target.className='micro-motion-fixture';target.setAttribute('aria-label','Micro motion fixture');target.style.cssText='position:fixed;inset:0;padding:40px;background:var(--surface);z-index:10000;overflow:auto';document.body.append(target);
  function ArtifactProbe({value}:{value:Record<string,unknown>}){
   const ref=React.useRef(null),body=React.useRef(null);motion.useArtifactEntrance(ref,value.enter===true,body);
   return React.createElement('section',{ref,className:'artifact micro-motion-artifact',style:{width:600,maxWidth:'100%',margin:0,padding:0,border:'1px solid #777',boxSizing:'border-box'}},
    React.createElement('header',{style:{height:36,minHeight:36,padding:0}},'A newly published task'),
    React.createElement('div',{ref:body,className:'artifact-body',style:{height:Number(value.bodyHeight),padding:12,boxSizing:'border-box'}},
     React.createElement(markdown.Markdown,{text:String(value.text??'Live task description.'),animate:true}),
     React.createElement('input',{'aria-label':'Live task draft',defaultValue:'Keep my draft'})));
  }
  function RevealProbe({value}:{value:Record<string,unknown>}){
   const text=String(value.text),formatted=value.child==='formatted';
   const content=React.createElement(formatted?'em':'span',{className:'reveal-content','data-child':formatted?'formatted':'plain'},formatted?React.createElement('strong',null,text):text);
   return React.createElement('div',{className:'render-revision-probe'},React.createElement('span',{className:'retained-sibling'},'Retained sibling'),React.createElement(reveal.SentenceReveal,{text,animate:true,initialReveal:false,renderRevision:String(value.renderRevision??'')},content));
  }
  let current={...props};const root=DOM.createRoot(target);
  const render=()=>root.render(kind==='artifact'?React.createElement(ArtifactProbe,{value:current}):kind==='reveal'?React.createElement(RevealProbe,{value:current}):React.createElement(markdown.Markdown,{text:current.text,animate:true,initialReveal:false}));
  render();Object.assign(window,{microMotionFixture:{update:(next:Record<string,unknown>)=>{current={...current,...next};render();},unmount:()=>root.unmount()}});
 },{kind,props,modules});
 await expect(page.getByRole('region',{name:'Micro motion fixture',exact:true})).toBeVisible();
}
const update=(page:Page,value:Record<string,unknown>)=>page.evaluate(value=>(window as unknown as{microMotionFixture:{update:(value:Record<string,unknown>)=>void}}).microMotionFixture.update(value),value);
const selectPhrase=(page:Page,phrase:string)=>page.evaluate(phrase=>{
 const root=document.querySelector('.render-revision-probe .sentence-reveal');if(!root)return '';
 const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node=walker.nextNode();
 while(node){
  const at=(node.textContent??'').indexOf(phrase);if(at>=0){getSelection()!.setBaseAndExtent(node,at,node,at+phrase.length);break;}
  node=walker.nextNode();
 }
 return getSelection()!.toString();
},phrase);
const revisionCount=(page:Page)=>page.evaluate(()=>(window as unknown as{renderRevisionAnimations:number}).renderRevisionAnimations);

test('same-text render revisions retire masks without replay and preserve a stable selection',async({page})=>{
 await page.addInitScript(()=>{const animate=Element.prototype.animate;Object.assign(window,{renderRevisionAnimations:0});Element.prototype.animate=function(...args){if(this.closest('.render-revision-probe'))(window as unknown as{renderRevisionAnimations:number}).renderRevisionAnimations++;return animate.apply(this,args);};});
 const base='A stable selected phrase remains.',full=base+' New prose arrives.';await mount(page,'reveal',{text:base,renderRevision:'provisional',child:'plain'});
 await update(page,{text:full});await expect(page.locator('.render-revision-probe .sentence-reveal-veil').first()).toBeAttached();
 expect(await selectPhrase(page,'selected phrase')).toBe('selected phrase');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const before=await revisionCount(page),oldContent=await page.locator('.render-revision-probe .reveal-content').elementHandle(),oldSibling=await page.locator('.render-revision-probe .retained-sibling').elementHandle();
 await update(page,{renderRevision:'static',child:'formatted'});await expect(page.locator('.render-revision-probe strong')).toHaveText(full);
 expect(await revisionCount(page)).toBe(before);expect(await page.locator('.render-revision-probe .sentence-reveal-layer>*').count()).toBe(0);
 expect(await page.locator('.render-revision-probe .reveal-content').evaluate((node,old)=>node!==old,oldContent)).toBe(true);
 expect(await page.locator('.render-revision-probe .retained-sibling').evaluate((node,old)=>node===old,oldSibling)).toBe(true);
 expect(await page.evaluate(()=>getSelection()!.toString())).toBe('selected phrase');
 for(const mode of ['full','reduced','off','system']){
  await page.evaluate(mode=>{document.documentElement.dataset.motion=mode;},mode);
  const count=await revisionCount(page),child=mode==='full'||mode==='off'?'plain':'formatted';
  await update(page,{renderRevision:'static-'+mode,child});await expect(page.locator('.render-revision-probe .reveal-content')).toHaveAttribute('data-child',child);
  expect(await revisionCount(page)).toBe(count);expect(await page.locator('.render-revision-probe .sentence-reveal-layer>*').count()).toBe(0);
 }
});

test('simultaneous canonical text and revision changes keep reveal policy and invalidate intersecting selection',async({page})=>{
 await page.addInitScript(()=>{const animate=Element.prototype.animate;Object.assign(window,{renderRevisionAnimations:0});Element.prototype.animate=function(...args){if(this.closest('.render-revision-probe'))(window as unknown as{renderRevisionAnimations:number}).renderRevisionAnimations++;return animate.apply(this,args);};});
 await mount(page,'reveal',{text:'A stable selected phrase remains.',renderRevision:'provisional',child:'plain'});
 expect(await selectPhrase(page,'selected phrase')).toBe('selected phrase');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const before=await revisionCount(page);await update(page,{text:'A stable replacement remains.',renderRevision:'static',child:'formatted'});
 await expect(page.locator('.render-revision-probe strong')).toHaveText('A stable replacement remains.');await expect.poll(()=>revisionCount(page)).toBeGreaterThan(before);
 expect(await page.evaluate(()=>getSelection()!.toString())).not.toBe('selected phrase');
});

test('new prose has a moving soft edge while prior text and code stay fully readable',async({page})=>{
 const before='Keep this sentence.\n\n```ts\nconst stable = true;\n```';await mount(page,'markdown',{text:before});
 await update(page,{text:before+'\n\nThe new explanation arrives as a readable sentence, without replacing earlier work.'});
 const root=page.locator('.micro-motion-fixture .markdown'),cover=root.locator('.sentence-reveal-veil').first();await expect(cover).toBeAttached();
 const paint=await cover.evaluate(node=>{const animation=node.getAnimations()[0];animation.pause();const timing=animation.effect!.getTiming();animation.currentTime=Number(timing.delay)+Number(timing.duration)*.5;return{clip:getComputedStyle(node).clipPath,opacity:Number(getComputedStyle(node).opacity)};});
 expect(paint.opacity).toBe(1);await expect(root.locator('.sentence-reveal-edge').first()).toBeAttached();
 await expect(root).toContainText('Keep this sentence.');await expect(root.locator('pre')).toHaveText('const stable = true;\n');await expect(root.locator('pre .sentence-reveal-veil')).toHaveCount(0);
 expect(await root.evaluate(node=>getComputedStyle(node).opacity)).toBe('1');
});

test('a theme change clears the old-color reveal without replaying the text',async({page})=>{
 await mount(page,'markdown',{text:'The retained result.'});await update(page,{text:'The retained result. A new detail is arriving.'});const covers=page.locator('.micro-motion-fixture .sentence-reveal-veil');await expect(covers.first()).toBeAttached();
 await covers.evaluateAll(nodes=>nodes.forEach(node=>node.getAnimations().forEach(animation=>animation.pause())));
 const retained=await page.evaluate(async()=>{document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark';await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return document.querySelectorAll('.micro-motion-fixture .sentence-reveal-veil').length;});expect(retained).toBe(0);
 await expect(page.locator('.micro-motion-fixture .markdown')).toHaveText('The retained result. A new detail is arriving.');
});

test('a new artifact has its final geometry from first paint after a delayed journal read',async({page})=>{
 await holdArtifactJournal(page);await serveArtifactSettleFixture(page);
 await page.getByRole('button',{name:'Publish artifact',exact:true}).click();
 await expect(page.locator('.artifact-restoring').getByRole('status',{includeHidden:true})).toHaveText('Restoring Task surface…');
 await releaseArtifactJournal(page);
 const note=page.getByRole('textbox',{name:'Artifact note',exact:true});await expect(note).toHaveValue('Keep this saved note');
 const identity=await note.elementHandle(),initial=await expectArtifactGeometry(page);
 expect(initial.paints.some(paint=>paint.restoring&&paint.height!==null)).toBe(true);
 await page.getByRole('button',{name:'Publish snapshot',exact:true}).click();
 const updated=await expectArtifactGeometry(page);expect(updated.final).toEqual(initial.final);
 expect(await note.evaluate((node,previous)=>node===previous,identity)).toBe(true);await expect(note).toHaveValue('Keep this saved note');
});

test('newly published structured prose reveals once while restored prose remains quiet',async({page})=>{
 const snapshot=taskFixture({root:'fact',elements:{fact:{type:'Text',props:{text:'The new task keeps its actual source material and its editing controls together.'}}}}),artifact=snapshot.artifacts[0];snapshot.artifacts=[];
 await page.addInitScript(()=>{const animate=Element.prototype.animate;Object.assign(window,{structuredReveals:0});Element.prototype.animate=function(...args){if(this.closest('.artifact')&&(this as HTMLElement).dataset.revealStart!==undefined)(window as unknown as{structuredReveals:number}).structuredReveals++;return animate.apply(this,args);};});
 const host=await serveTaskFixture(page,snapshot);await page.goto('/');await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();await expect(page.locator('html')).toHaveAttribute('data-motion','system');snapshot.artifacts=[artifact];await host.publish();
 await expect.poll(()=>page.evaluate(()=>(window as unknown as{structuredReveals:number}).structuredReveals)).toBeGreaterThan(0);
 await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.playState==='running').map(a=>a.finished.catch(()=>{}))));const count=await page.evaluate(()=>(window as unknown as{structuredReveals:number}).structuredReveals);await host.publish();expect(await page.evaluate(()=>(window as unknown as{structuredReveals:number}).structuredReveals)).toBe(count);
 await page.reload();await expect(page.locator('.artifact .surface-text')).toBeVisible();expect(await page.evaluate(()=>(window as unknown as{structuredReveals:number}).structuredReveals)).toBe(0);
});

test('a first fetched answer gets its own text reveal after the real pending phase',async({page})=>{
 const snapshot=taskFixture(growingQaSpec,{answer:{status:'pending'}},{deliveryOpen:true});
 await page.addInitScript(()=>{const animate=Element.prototype.animate;Object.assign(window,{firstAnswerReveals:0});Element.prototype.animate=function(...args){if(this.classList.contains('task-answer-reveal'))(window as unknown as{firstAnswerReveals:number}).firstAnswerReveals++;return animate.apply(this,args);};});
 const host=await serveTaskFixture(page,snapshot);await page.goto('/');await expect(page.locator('.disclosure-pending')).toBeVisible();host.setInput('answer',{status:'ready',answer:'Choose a destination for each package. Both addresses remain available for review.'});await host.publish();
 await expect(page.getByText('Choose a destination for each package. Both addresses remain available for review.',{exact:true})).toBeVisible();await expect.poll(()=>page.evaluate(()=>(window as unknown as{firstAnswerReveals:number}).firstAnswerReveals)).toBeGreaterThan(0);
});

test('actual pending follows the prose tail and disappears when the answer settles',async({page})=>{
 const snapshot=taskFixture(growingQaSpec,{answer:{status:'pending',answer:'Choose a destination for each package.'}},{deliveryOpen:true});const host=await serveTaskFixture(page,snapshot);await page.goto('/');
 const answer=page.locator('.task-incoming-answer').first();await expect(answer).toHaveAttribute('data-answer-pending','true');await expect(answer).toHaveAttribute('data-answer-visible','true');
 const mark=await answer.locator('.markdown>p').last().evaluate(node=>({content:getComputedStyle(node,'::after').content,display:getComputedStyle(node,'::after').display,width:parseFloat(getComputedStyle(node,'::after').width),state:getComputedStyle(node,'::after').animationPlayState}));expect(mark.content).not.toBe('none');expect(mark.display).toBe('inline-block');expect(mark.width).toBe(7);expect(mark.state).toBe('running');
 await expect(answer.locator('.task-answer-tail-fallback')).not.toBeVisible();host.setInput('answer',{status:'ready',answer:'Choose a destination for each package.'});await host.publish();await expect(answer).toHaveAttribute('data-answer-pending','false');await expect(answer.locator('.task-answer-tail-fallback')).toHaveCount(0);await expect(answer).toHaveText('Choose a destination for each package.');
});

test('code remains unmodified and the pending mark stays outside its source block',async({page})=>{
 const source='```ts\nconst ready = true;\n```';await serveTaskFixture(page,taskFixture(growingQaSpec,{answer:{status:'pending',answer:source}},{deliveryOpen:true}));await page.goto('/');
 const answer=page.locator('.task-incoming-answer').first();await expect(answer).toHaveAttribute('data-answer-pending','true');await expect(answer.locator('.task-answer-tail-fallback')).toBeVisible();await expect(answer.locator('pre')).toHaveText('const ready = true;\n');expect(await answer.locator('pre').evaluate(node=>getComputedStyle(node,'::after').content)).toBe('none');
});

test('the waiting mark is static under reduced motion and pauses after its branch closes',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});await serveTaskFixture(page,taskFixture(growingQaSpec,{answer:{status:'pending',answer:'The supplied answer is still arriving.'}},{deliveryOpen:true}));await page.goto('/');const answer=page.locator('.task-incoming-answer').first();await expect(answer).toHaveAttribute('data-answer-visible','true');expect(await answer.locator('.markdown>p').last().evaluate(node=>getComputedStyle(node,'::after').animationName)).toBe('none');
 await page.getByRole('button',{name:'Can delivery be split?',exact:true}).click();await expect(answer).toHaveAttribute('data-answer-visible','false');
});

test('reduced motion keeps real content and immediate focus without spatial reveal effects',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});await mount(page,'artifact',{enter:true,bodyHeight:180,text:'The new task remains immediately usable.'});
 const input=page.getByRole('textbox',{name:'Live task draft',exact:true});await input.focus();await expect(input).toBeFocused();await input.fill('Preserved edit');
 const state=await page.locator('.micro-motion-artifact').evaluate(node=>({height:(node as HTMLElement).style.height,frames:node.getAnimations().flatMap(animation=>(animation.effect as KeyframeEffect).getKeyframes())}));expect(state.height).toBe('');expect(state.frames.every(frame=>frame.transform===undefined&&frame.filter===undefined)).toBe(true);await expect(input).toHaveValue('Preserved edit');
});


test('new prose advances in whole Unicode graphemes with a bounded discrete edge',async({page})=>{
 await mount(page,'markdown',{text:'Retained prose.'});
 await update(page,{text:'Retained prose. '+('A\u{1F469}\u{1F3FD}\u200D\u{1F4BB} e\u0301 arrives with its complete family \u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}. ').repeat(12)});
 const layer=page.locator('.micro-motion-fixture .sentence-reveal-layer');
 await expect(layer.locator('[data-reveal-progress]').first()).toBeAttached();
 const states=await page.evaluate(async()=>{const samples:{progress:number,edge:number,whole:boolean}[]=[];const prose=document.querySelector('.micro-motion-fixture .markdown')!.textContent!;const boundaries=new Set([...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(prose)].map(segment=>segment.index));for(let i=0;i<8;i++){const cover=document.querySelector<HTMLElement>('.micro-motion-fixture [data-reveal-progress]');if(cover)samples.push({progress:Number(cover.dataset.revealProgress),whole:boundaries.has(Number(cover.dataset.revealProgress)),edge:document.querySelectorAll('.micro-motion-fixture .sentence-reveal-edge').length});await new Promise(resolve=>setTimeout(resolve,25));}return samples;});
 expect(states.every(state=>state.whole)).toBe(true);expect(new Set(states.map(state=>state.progress)).size).toBeGreaterThan(2);expect(states.some(state=>state.edge>0)).toBe(true);
 await expect(layer.locator('*')).toHaveCount(0);
});

test('interaction and reduced motion immediately settle arriving prose',async({page})=>{
 await mount(page,'markdown',{text:'Retained prose.'});await update(page,{text:'Retained prose. '+('A newly arriving sentence. ').repeat(30)});
 await expect(page.locator('.micro-motion-fixture .sentence-reveal-veil').first()).toBeAttached();
 await page.locator('.micro-motion-fixture .markdown').dispatchEvent('pointerdown');expect(await page.locator('.micro-motion-fixture .sentence-reveal-layer>*').count()).toBe(0);
 await update(page,{text:'Retained prose. '+('Focus cancellation sentence. ').repeat(30)});await expect(page.locator('.micro-motion-fixture .sentence-reveal-veil').first()).toBeAttached();
 await page.locator('.micro-motion-fixture .markdown').dispatchEvent('focusin');expect(await page.locator('.micro-motion-fixture .sentence-reveal-layer>*').count()).toBe(0);
 await update(page,{text:'Retained prose. '+('Keyboard cancellation sentence. ').repeat(30)});await expect(page.locator('.micro-motion-fixture .sentence-reveal-veil').first()).toBeAttached();
 await page.locator('.micro-motion-fixture .markdown').dispatchEvent('keydown');expect(await page.locator('.micro-motion-fixture .sentence-reveal-layer>*').count()).toBe(0);
 await page.emulateMedia({reducedMotion:'reduce'});await update(page,{text:'Retained prose. A reduced motion result.'});await expect(page.locator('.micro-motion-fixture .sentence-reveal-layer>*')).toHaveCount(0);
});


test('operation tab status slots keep labels and mounted drafts fixed through completion',async({page})=>{
 const snapshot=taskFixture({root:'tabs',elements:{tabs:{type:'Tabs',props:{labels:['users','projects'],stateKey:'table',statusBinding:'operation'},children:['users','projects']},users:{type:'Input',props:{label:'User draft',stateKey:'userDraft'}},projects:{type:'Input',props:{label:'Project draft',stateKey:'projectDraft'}}}},{operation:{status:'pending',items:[{label:'users',status:'neutral'},{label:'projects',status:'neutral'}]}},{table:'users'});
 const host=await serveTaskFixture(page,snapshot);await page.goto('/');const users=page.getByRole('tab',{name:'users',exact:true}),draft=page.getByRole('textbox',{name:'User draft',exact:true});await draft.fill('Keep this local edit');const identity=await draft.elementHandle();
 const left=await users.locator('.task-tab-label').evaluate(node=>node.getBoundingClientRect().left);
 host.setInput('operation',{status:'running',items:[{label:'users',status:'running'},{label:'projects',status:'neutral'}]});await host.publish();await expect(users.locator('.spinning')).toHaveCount(1);expect(await users.locator('.task-tab-label').evaluate(node=>node.getBoundingClientRect().left)).toBeCloseTo(left,1);
 host.setInput('operation',{status:'success',items:[{label:'users',status:'success'},{label:'projects',status:'success'}]});await host.publish();await expect(page.locator('.task-tabs-operation .spinning')).toHaveCount(0);expect(await users.locator('.task-tab-label').evaluate(node=>node.getBoundingClientRect().left)).toBeCloseTo(left,1);await expect(users).toHaveAttribute('aria-selected','true');await expect(draft).toHaveValue('Keep this local edit');expect(await draft.evaluate((node,old)=>node===old,identity)).toBe(true);
 await page.getByRole('tab',{name:'projects',exact:true}).click();await users.click();expect(await draft.evaluate((node,old)=>node===old,identity)).toBe(true);
});

test('compact artifact glass is confined to structured inline chrome',async({page})=>{
 const snapshot=taskFixture({root:'note',elements:{note:{type:'Text',props:{text:'Only the task toolbar uses glass.'}}}});
 await serveTaskFixture(page,snapshot);
 await page.goto('/');
 const artifact=page.locator('.artifact');
 await expect(artifact.locator('.surface-text')).toBeVisible();
 const chrome=()=>artifact.evaluate(node=>{
  const header=node.querySelector('.artifact-header')!,body=node.querySelector('.artifact-body')!;
  return {headerHeight:header.getBoundingClientRect().height,headerFilter:getComputedStyle(header).backdropFilter,
   bodyFilter:getComputedStyle(body).backdropFilter,bodyFill:getComputedStyle(body).backgroundColor,bodyPadding:getComputedStyle(body).padding};
 });
 const standard=await chrome();
 expect(standard.headerHeight).toBeLessThan(40);
 expect(standard.headerFilter).toContain('blur(');
 expect(standard.bodyFilter).toBe('none');
 expect(standard.bodyFill).not.toBe('rgba(0, 0, 0, 0)');
 expect(standard.bodyPadding).toBe('12px');
 await page.emulateMedia({forcedColors:'active'});
 await expect.poll(async()=>(await chrome()).headerFilter).toBe('none');
});

for(const motion of ['full','reduced'] as const)test('a compact artifact title only decodes on a new publication with '+motion+' motion',async({page})=>{
 if(motion==='reduced')await page.emulateMedia({reducedMotion:'reduce'});
 await page.addInitScript(()=>{
  const target=window as unknown as {decodedTitles: Set<string>;decodeStopsOutsideInline?:boolean};
  target.decodedTitles=new Set();
  new MutationObserver(()=>{
   for(const node of document.querySelectorAll('.artifact-title [data-decoding=true]')){
    target.decodedTitles.add(node.querySelector('.decode-text-real')?.textContent??'');
    const header=node.closest('.artifact-header[data-compact-card=true]'),overlay=node.querySelector('.decode-text-overlay');
    if(header&&overlay&&getComputedStyle(overlay).visibility==='visible'){
     header.removeAttribute('data-compact-card');
     target.decodeStopsOutsideInline=getComputedStyle(overlay).visibility==='hidden';
     header.setAttribute('data-compact-card','true');
    }
   }
  }).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['data-decoding']});
 });
 const snapshot=taskFixture({root:'fact',elements:{fact:{type:'Text',props:{text:'Source evidence remains visible.'}}}}),artifact=snapshot.artifacts[0];
 artifact.title='Review supplied sources';
 snapshot.artifacts=[];
 const host=await serveTaskFixture(page,snapshot);
 await page.goto('/');
 await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();
 snapshot.artifacts=[artifact];
 await host.publish();
 const title=page.locator('.artifact-title');
 await expect(title).toHaveText('Review supplied sources');
 const decoded=()=>page.evaluate(()=>Array.from((window as unknown as {decodedTitles:Set<string>}).decodedTitles));
 if(motion==='full'){
  await expect.poll(decoded).toEqual(['Review supplied sources']);
  expect(await page.evaluate(()=>(window as unknown as {decodeStopsOutsideInline?:boolean}).decodeStopsOutsideInline)).toBe(true);
 }
 else expect(await decoded()).toEqual([]);
 await expect(title.locator('[data-decoding=true]')).toHaveCount(0);
 artifact.title='Revised source title';
 artifact.revision++;
 await host.publish();
 await expect(title).toHaveText('Revised source title');
 expect(await decoded()).not.toContain('Revised source title');
 await page.reload();
 await expect(title).toHaveText('Revised source title');
 expect(await decoded()).toEqual([]);
});

test('the empty conversation and composer fit short viewports while messages remain scrollable',async({page})=>{
 const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic short chat fixture'}}}});
 snapshot.messages=[];snapshot.artifacts=[];
 const host=await serveTaskFixture(page,snapshot);
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await page.setViewportSize({width:400,height:500});
 await page.goto('/');
 const hero=page.getByRole('heading',{name:'What are we working on?',exact:true});
 const composer=page.getByRole('textbox',{name:'Message',exact:true});
 const scroll=page.locator('.conversation-scroll:visible');
 for(const viewport of [{width:400,height:500},{width:360,height:360},{width:640,height:700},{width:1024,height:768}]){
  await page.setViewportSize(viewport);
  await expect(composer).toBeVisible();
  await expect(hero,JSON.stringify(viewport)).toBeInViewport({ratio:1});
  await expect(page.getByText('Start with a question, file, or project.',{exact:true})).toBeInViewport({ratio:1});
  await expect(composer).toBeInViewport({ratio:1});
  await expect(page.getByRole('button',{name:'Send message',exact:true})).toBeInViewport({ratio:1});
  await expect.poll(()=>scroll.evaluate(element=>element.scrollHeight-element.clientHeight),{message:JSON.stringify(viewport)}).toBeLessThanOrEqual(1);
 }
 await page.setViewportSize({width:360,height:360});
 const dock=page.locator('.composer-dock:visible');
 const before=(await dock.boundingBox())!.y;
 snapshot.messages=Array.from({length:16},(_,index)=>({id:'short-chat-'+index,threadId:'task-thread',role:'assistant',content:'Short layout history '+index+' '+('Meaningful conversation content. '.repeat(9)),createdAt:'2026-11-01T20:00:00.000Z',runId:null}));
 await host.publish();
 await expect(hero).toHaveCount(0);
 expect(Math.abs((await dock.boundingBox())!.y-before)).toBeLessThan(1);
 await expect.poll(()=>scroll.evaluate(element=>element.scrollHeight-element.clientHeight)).toBeGreaterThan(150);
 await scroll.evaluate(element=>{element.scrollTop=40;});
 await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBe(40);
 await expect(composer).toBeInViewport({ratio:1});
});

test('an empty short chat with no models keeps its setup action within reach',async({page})=>{
 const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic setup fixture'}}}});
 snapshot.messages=[];snapshot.artifacts=[];
 await serveTaskFixture(page,snapshot);
 await page.route(url=>url.pathname==='/api/models',route=>route.fulfill({json:{models:[]}}));
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await page.setViewportSize({width:400,height:500});
 await page.goto('/');
 const setup=page.locator('.empty-workspace-setup li').filter({hasText:'Connect a model'}).getByRole('button',{name:'Connect',exact:true});
 await expect(setup).toBeInViewport({ratio:1});
 await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeInViewport({ratio:1});
 await setup.focus();await expect(setup).toBeFocused();
});
