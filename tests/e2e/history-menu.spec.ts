import {test,expect} from '@playwright/test';
import {taskFixture,serveTaskFixture} from './task-interface-fixture';
const spec={root:'text',elements:{text:{type:'Text',props:{text:'Checkout review'}}}};
const overview=(nativeFork:string)=>({enabled:{branch:true,import:true},capabilities:{inspect:'SUPPORTED',quote:'SUPPORTED',nativeFork,adapters:[]},captures:[],branch:null,children:[],imports:[]});

test('the History menu omits Fork when the engine can never support it',async({page})=>{
 const snapshot=taskFixture(spec);
 await serveTaskFixture(page,snapshot);
 await page.route('**/api/session-branches/*',route=>route.fulfill({json:overview('UNPROVEN')}));
 await page.goto('/');
 const menu=page.getByRole('button',{name:'History',exact:true});
 await expect(menu).toBeVisible({timeout:15000});
 await menu.click();
 const list=page.getByRole('menu');
 await expect(list.getByRole('menuitem',{name:'Inspect point'})).toBeVisible();
 await expect(list.getByRole('menuitem',{name:/Start new task with quoted context/})).toBeVisible();
 await expect(list.getByRole('menuitem',{name:/Import ArchiveV1 JSON/})).toBeVisible();
 await expect(list.getByRole('menuitem',{name:/Fork conversation/})).toHaveCount(0);
});

test('the History menu shows an enabled Fork when the engine supports it',async({page})=>{
 const snapshot=taskFixture(spec);
 await serveTaskFixture(page,snapshot);
 await page.route('**/api/session-branches/*',route=>route.fulfill({json:overview('SUPPORTED')}));
 await page.goto('/');
 await page.getByRole('button',{name:'History',exact:true}).click();
 const fork=page.getByRole('menu').getByRole('menuitem',{name:'Fork conversation',exact:true});
 await expect(fork).toBeVisible();
 await expect(fork).toBeEnabled();
});

test('the History menu connects Restore files separately only when checkpoint restore is available',async({page})=>{
 const snapshot=taskFixture(spec);
 snapshot.threads[0]!.projectId='project-1';
 await serveTaskFixture(page,snapshot);
 await page.route('**/api/session-branches/*',route=>route.fulfill({json:overview('UNSUPPORTED')}));
 await page.route(/\/api\/projects\/project-1\/checkpoints\/capability/,route=>route.fulfill({json:{available:true,restore:true,owner:{projectId:'project-1',threadId:'task-thread',workingCopyId:null,binding:'a'.repeat(64)}}}));
 await page.goto('/');
 await page.getByRole('button',{name:'History',exact:true}).click();
 const restore=page.getByRole('menu').getByRole('menuitem',{name:'Restore files separately…',exact:true});
 await expect(restore).toBeVisible();
 await expect(restore.locator('.ui-control-description')).toHaveText('Open checkpoint review. Restoring files is a separate approval and never rewinds this conversation.');
 await restore.click();
 await expect(page.getByRole('tab',{name:'History',exact:true})).toBeVisible({timeout:15000});
});

test('the History menu omits Restore files when checkpoint restore is unavailable',async({page})=>{
 const snapshot=taskFixture(spec);
 snapshot.threads[0]!.projectId='project-1';
 await serveTaskFixture(page,snapshot);
 await page.route('**/api/session-branches/*',route=>route.fulfill({json:overview('UNSUPPORTED')}));
 await page.route(/\/api\/projects\/project-1\/checkpoints\/capability/,route=>route.fulfill({json:{available:true,restore:false}}));
 await page.goto('/');
 await page.getByRole('button',{name:'History',exact:true}).click();
 await expect(page.getByRole('menu').getByRole('menuitem',{name:/Restore files/})).toHaveCount(0);
});

test('the History menu keeps full entries legible and restores trigger focus',async({page})=>{
 await page.setViewportSize({width:1280,height:800});
 const snapshot=taskFixture(spec);
 await serveTaskFixture(page,snapshot);
 await page.route('**/api/session-branches/*',route=>route.fulfill({json:overview('UNPROVEN')}));
 await page.goto('/');
 const trigger=page.getByRole('button',{name:'History',exact:true});
 await trigger.click();
 const list=page.getByRole('menu',{name:'History',exact:true});
 const quote=list.getByRole('menuitem',{name:'Start new task with quoted context',exact:true});
 await expect(quote).toBeVisible();
 await expect(quote.locator('.ui-control-description')).toHaveText("A new task quoting selected messages without replaying them. Files don't change.");
 await expect(list.getByRole('menuitem',{name:/Import ArchiveV1 JSON/}).locator('.ui-control-description')).toBeVisible();
 expect(await quote.getAttribute('title')).toBeNull();
 expect(await quote.getAttribute('aria-describedby')).toBeTruthy();
 const labelClip=await quote.locator('.ui-control-label').evaluate(node=>node.scrollHeight-node.clientHeight);
 expect(labelClip).toBeLessThanOrEqual(1);
 await list.evaluate(async node=>{await Promise.all(node.getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})));});
 const geometry=await list.evaluate(node=>({width:node.getBoundingClientRect().width,scrollHeight:node.scrollHeight,clientHeight:node.clientHeight}));
 expect(geometry.width).toBeGreaterThanOrEqual(320);
 expect(geometry.width).toBeLessThanOrEqual(360);
 expect(geometry.scrollHeight).toBeLessThanOrEqual(geometry.clientHeight+1);
 await page.keyboard.press('Escape');
 await expect(trigger).toBeFocused();
 await page.setViewportSize({width:480,height:800});
 await trigger.click();
 await list.evaluate(async node=>{await Promise.all(node.getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})));});
 const narrowBox=await list.boundingBox();
 expect(narrowBox?.width).toBeGreaterThanOrEqual(318);
 expect(narrowBox?.x).toBeGreaterThanOrEqual(0);
 expect((narrowBox?.x??0)+(narrowBox?.width??0)).toBeLessThanOrEqual(480);
 await expect(quote.locator('.ui-control-description')).toBeVisible();
});
