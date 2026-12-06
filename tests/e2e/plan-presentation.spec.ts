import {test,expect} from '@playwright/test';
import {PLANNING_PROVENANCE,planDataId} from '../../packages/contracts/planning';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';
const planValue={version:1,title:'Repair checkout failures',steps:[{id:'find',title:'Find the failing boundary',status:'working',requirements:[{id:'reproduce',label:'Reproduce quantity assertion',completed:true}]},{id:'tests',title:'Run checkout tests',status:'pending',requirements:[]}],agents:[]};
const row=()=>({id:planDataId('task-thread'),threadId:'task-thread',revision:1,provenance:PLANNING_PROVENANCE,createdAt:'2026-11-01T00:00:00Z',value:structuredClone(planValue)});
const fixture=()=>taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Checkout investigation.'}}}});

test('same-thread plan publication opens the overview without stealing the composer and collapse survives progress',async({page})=>{
 const snapshot=fixture();snapshot.threads[0].runId='run-a';snapshot.threads[0].epoch=1;
 const host=await serveTaskFixture(page,snapshot);await page.goto('/');const message=page.getByRole('textbox',{name:'Message',exact:true});await expect(message).toBeEnabled();await message.fill('Keep typing here.');await message.focus();
 const expand=page.getByRole('button',{name:'Expand Project overview',exact:true}),collapse=page.getByRole('button',{name:'Collapse Project overview',exact:true}),hiddenPlans=page.locator('.workspace-control-wrap [data-plan-revision]');
 await expect(expand).toHaveAttribute('aria-expanded','false');
 snapshot.data.push({...row(),threadId:'other'});await host.publish();await expect(hiddenPlans).toHaveCount(0);
 snapshot.data.push({...row(),value:{version:1,title:'Not a plan',steps:'invalid',agents:[]} });await host.publish();await expect(hiddenPlans).toHaveCount(0);
 snapshot.data[snapshot.data.length-1]=row();await host.publish();
 await expect(collapse).toHaveAttribute('aria-expanded','true');const overview=page.getByRole('region',{name:'Project overview window',exact:true});await expect(overview.getByRole('region',{name:'Plan summary',exact:true})).toHaveAttribute('data-plan-revision','1');await expect(message).toBeFocused();await expect(message).toHaveValue('Keep typing here.');
 await collapse.click();await expect(expand).toHaveAttribute('aria-expanded','false');await expect(hiddenPlans).toHaveAttribute('data-plan-revision','1');
 snapshot.data[snapshot.data.length-1].revision++;await host.publish();await expect(expand).toHaveAttribute('aria-expanded','false');await expect(hiddenPlans).toHaveAttribute('data-plan-revision','2');
 await page.reload();await expect(message).toBeEnabled();await expect(expand).toHaveAttribute('aria-expanded','false');
 snapshot.threads[0].runId='run-b';snapshot.threads[0].epoch++;snapshot.data[snapshot.data.length-1].revision++;await host.publish();
 await expect(collapse).toHaveAttribute('aria-expanded','true');await expect(page.getByRole('region',{name:'Project overview window',exact:true}).getByRole('region',{name:'Plan summary',exact:true})).toHaveAttribute('data-plan-revision','3');await expect(message).toHaveValue('Keep typing here.');
});

test('attachment chips belong to the compact composer header utility group',async({page})=>{
 const snapshot=fixture();snapshot.threads[0].projectId='project';snapshot.resources.push({id:'attachment',threadId:'task-thread',kind:'file',path:'C:/fixture/checkout.txt',label:'checkout.txt',writable:false,version:'fixture',createdAt:'2026-11-01T00:00:00Z'} as typeof snapshot.resources[number]);await serveTaskFixture(page,snapshot);await page.goto('/');
 const attachments=page.locator('form.composer').getByRole('group',{name:'Attachments',exact:true}),chip=attachments.locator('.resource-chip',{hasText:'checkout.txt'});await expect(attachments).toBeVisible();await expect(chip).toBeVisible();await expect(chip).toHaveAttribute('title','C:/fixture/checkout.txt · Read only: the agent can view this file but cannot change it');await expect(page.locator('form.composer').getByRole('group',{name:'Task actions',exact:true})).toBeVisible();await expect(page.locator('.composer-dock > .resource-strip')).toHaveCount(0);
});

test('switching threads shows each plan in the shared overview and collapse persists',async({page})=>{
 const snapshot=fixture();snapshot.threads[0].title='First task';snapshot.data.push(row());const second={...snapshot.threads[0],id:'second',title:'Second task'};snapshot.threads.push(second,{...second,id:'empty',title:'Empty task'});snapshot.data.push({...row(),id:planDataId('second'),threadId:'second',revision:2});
 await serveTaskFixture(page,snapshot);await page.goto('/');const overview=page.getByRole('region',{name:'Project overview window',exact:true}),summary=overview.getByRole('region',{name:'Plan summary',exact:true}),expand=page.getByRole('button',{name:'Expand Project overview',exact:true}),collapse=page.getByRole('button',{name:'Collapse Project overview',exact:true});
 await expect(collapse).toHaveAttribute('aria-expanded','true');await expect(summary).toBeVisible();await expect(summary).toHaveAttribute('data-plan-revision','1');
 await page.locator('.sidebar').getByText('Second task',{exact:true}).click();await expect(page.getByRole('tab',{name:'Second task',exact:true})).toHaveAttribute('aria-selected','true');await expect(summary).toHaveAttribute('data-plan-revision','2');
 await collapse.click();await expect(expand).toHaveAttribute('aria-expanded','false');
 await page.locator('.sidebar').getByText('First task',{exact:true}).click();await expect(page.getByRole('tab',{name:'First task',exact:true})).toHaveAttribute('aria-selected','true');await expect(expand).toHaveAttribute('aria-expanded','false');
 await page.locator('.sidebar').getByText('Empty task',{exact:true}).click();await expect(page.getByRole('tab',{name:'Empty task',exact:true})).toHaveAttribute('aria-selected','true');await expect(expand).toHaveAttribute('aria-expanded','false');await expect(page.locator('.workspace-control-wrap [data-plan-revision]')).toHaveCount(0);
});
