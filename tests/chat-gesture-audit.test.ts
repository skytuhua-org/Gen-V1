import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {type Browser} from '@playwright/test';
import {createBundledBrowser,openBundledPage} from './fixtures/bundled-browser.ts';
const fixture=`import React from 'react';import {createRoot} from 'react-dom/client';import {ChatView} from './packages/ui-shell/ChatView';createRoot(document.getElementById('root')).render(<ChatView header="Conversation"><textarea aria-label="Message"/></ChatView>);`;
describe('chat gesture lifecycle',()=>{
 let browser:Browser,script:string;
 beforeAll(async()=>{({browser,script}=await createBundledBrowser(fixture));});
 afterAll(async()=>{await browser?.close();});
 it('cancels an active drag on window blur',async()=>{const page=await openBundledPage(browser,script,{newPage:{viewport:{width:1440,height:900},reducedMotion:'reduce'},html:'<div id="root" style="width:1000px;height:700px"></div>'});try{await page.getByRole('button',{name:'Detach chat'}).click();const handle=page.getByRole('button',{name:'Move chat panel'});const box=(await handle.boundingBox())!;await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await expect.poll(()=>page.getByRole('main',{name:'Chat'}).getAttribute('data-tracking')).toBe('true');await page.evaluate(()=>window.dispatchEvent(new Event('blur')));await expect.poll(()=>page.getByRole('main',{name:'Chat'}).getAttribute('data-tracking')).toBe('false');await page.mouse.up();}finally{await page.close();}});
});
