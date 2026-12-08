import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {type Browser,type ConsoleMessage} from '@playwright/test';
import {createBundledBrowser,openBundledPage} from './fixtures/bundled-browser.ts';

const fixture=`import React from 'react';import {createRoot} from 'react-dom/client';import {SurfaceBoundary} from './apps/web/src/SurfaceBoundary';import {WorkspaceNotificationContext} from './apps/web/src/WorkspaceNotifications';import {createWorkspaceNotifications} from './apps/web/src/workspace-notifications';const store=createWorkspaceNotifications();window.notificationStore=store;(window as unknown as {shellClicks:number}).shellClicks=0;function Broken(){throw Error('synthetic boundary failure '+ 'x'.repeat(900));}createRoot(document.getElementById('root')).render(<WorkspaceNotificationContext.Provider value={store}><main><button onClick={()=>(window as unknown as {shellClicks:number}).shellClicks++}>Shell control</button><SurfaceBoundary resetKey="fixture" label="test surface"><Broken/></SurfaceBoundary></main></WorkspaceNotificationContext.Provider>);`;

describe('surface boundary isolation and diagnostics',()=>{
 let browser:Browser,script:string;
 beforeAll(async()=>{({browser,script}=await createBundledBrowser(fixture));});
 afterAll(async()=>{await browser?.close();});
 it('keeps the shell usable and reports bounded diagnostics without raw error content',async()=>{
  const consoleMessages:ConsoleMessage[]=[];
  const page=await openBundledPage(browser,script,{beforeScript:page=>{page.on('console',message=>consoleMessages.push(message));}});
  try{
   await expect.poll(()=>page.getByText('This test surface could not be displayed.',{exact:false}).isVisible()).toBe(true);
   await page.getByRole('button',{name:'Shell control'}).click();expect(await page.evaluate(()=>(window as unknown as {shellClicks:number}).shellClicks)).toBe(1);
   const notifications=await page.evaluate(()=>(window as unknown as {notificationStore:{getSnapshot():{message:string;title?:string;key:string}[]}}).notificationStore.getSnapshot().map((entry:{message:string;title?:string;key:string})=>({message:entry.message,title:entry.title,key:entry.key})));
   expect(notifications).toEqual([{message:'This test surface could not be displayed. Retry rendering or reload the workspace.',title:'Surface error',key:'surface-boundary:test surface:fixture'}]);
   expect(notifications[0].message).not.toContain('synthetic boundary failure');
   await page.getByText('Error details',{exact:true}).click();const detail=await page.locator('details').textContent();
   expect(detail!.length).toBeLessThan(560);
   const diagnostic=consoleMessages.find(message=>message.text().startsWith('[surface-boundary]'));
   expect(diagnostic).toBeDefined();expect(diagnostic!.text().length).toBeLessThan(1600);expect(diagnostic!.text()).toContain('Component stack:');expect(diagnostic!.text()).toContain('…');
  }finally{await page.close();}
 });
});
