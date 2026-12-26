import {test,expect} from '@playwright/test';
import {serveTaskFixture,taskFixture,type TaskSpec} from './task-interface-fixture';
import {WORK_OBJECT_REVIEW_DATA} from '../../scripts/work-object-review-data';

const one=(type:string):TaskSpec=>({root:'object',elements:{object:{type,props:{dataBinding:'source',stateKey:'choice'}}}});
for(const theme of ['light','dark']as const)test(`${theme} architecture is legible before selecting a node`,async({page})=>{
 const snapshot=taskFixture(one('ArchitectureCanvas'),{source:WORK_OBJECT_REVIEW_DATA.architecture});snapshot.settings.theme=theme;await serveTaskFixture(page,snapshot);await page.goto('/');
 const node=page.locator('.architecture-node strong').first();await expect(node).toBeVisible();expect(await node.evaluate(node=>parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(12);
 const edge=page.locator('.architecture-edge').first();expect(await edge.evaluate(node=>Number(getComputedStyle(node).opacity))).toBe(1);
 await page.getByRole('button',{name:'client Document preview',exact:true}).click();await expect(page.getByRole('button',{name:'client Document preview',exact:true})).toHaveAttribute('aria-pressed','true');await page.reload();await expect(page.getByRole('button',{name:'client Document preview',exact:true})).toHaveAttribute('aria-pressed','true');
});

test('save feedback reserves its checkmark for acknowledged saves',async({page})=>{
 const snapshot=taskFixture({root:'name',elements:{name:{type:'Input',props:{stateKey:'name',label:'Name'}}}},{},{name:'Alex'});
 await serveTaskFixture(page,snapshot);let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/commands',async route=>{if(route.request().postDataJSON().type==='state.save')await gate;return route.fallback();});
 await page.goto('/');const status=page.locator('.artifact .save-state');await expect(status).toHaveText('Saved');await page.getByRole('textbox',{name:'Name',exact:true}).fill('Jordan');
 await expect(status).toHaveAttribute('data-save-state','pending');await expect(status.locator('.lucide-check')).toHaveCount(0);
 await expect(status).toHaveAttribute('data-save-state','saving');await expect(status.locator('.lucide-check')).toHaveCount(0);release();await expect(status).toHaveAttribute('data-save-state','saved');await expect(status.locator('.lucide-check')).toBeVisible();
});
