import {test,expect} from '@playwright/test';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';

const fixture=()=>{const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Review the current changes.'}}}});snapshot.settings.theme='dark';snapshot.threads[0].projectName='Workspace';return snapshot;};

test('sidebar shelf folding hides its rows at once, keeps the open chat in sight and comes back after a reload',async({page})=>{
 const snapshot=fixture();snapshot.threads[0].presentation={pinned:true};snapshot.threads.push({...structuredClone(snapshot.threads[0]),id:'other-thread',title:'Another pinned chat'});const host=await serveTaskFixture(page,snapshot);await page.goto('/');
 const group=page.locator('[data-shelf="pinned"]'),toggle=group.locator('h2 button'),row=group.locator('[data-thread-id="other-thread"]');await expect(row).toBeVisible();
 // The open chat stays in sight, outside the folded part.
 const openChat=group.locator(':scope > [data-thread-id="task-thread"]');await toggle.click();await expect(row).toHaveCount(0);await expect(openChat).toBeVisible();
 await toggle.click();await expect(toggle).toHaveAttribute('aria-expanded','true');await expect(row).toBeVisible();await expect(openChat).toHaveCount(0);
 const region=group.locator('.task-motion-region');await expect(region).toHaveAttribute('data-open','true');await host.publish();await expect(region).toHaveAttribute('data-open','true');
 await toggle.click();await expect(region).toHaveAttribute('data-open','false');await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('harness:shell-layout:v1')??'null')?.folded?.pinned)).toBe(true);await page.reload();await expect(toggle).toHaveAttribute('aria-expanded','false');await expect(row).toBeHidden();
});

for(const preference of ['reduced','disabled'] as const)test(`sidebar shelves settle immediately with ${preference} shell motion`,async({page})=>{
 const snapshot=fixture();snapshot.threads[0].presentation={pinned:true};if(preference==='reduced')await page.emulateMedia({reducedMotion:'reduce'});else snapshot.settings.preferences={panelAnimations:false};await serveTaskFixture(page,snapshot);await page.goto('/');const group=page.locator('[data-shelf="pinned"]');await group.locator('h2 button').click();const region=group.locator('.task-motion-region');await expect(region).toHaveAttribute('data-open','false');expect(await region.evaluate(node=>node.getBoundingClientRect().height)).toBe(0);
});
