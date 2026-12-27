import {test,expect,type Page} from '@playwright/test';
import {taskFixture,serveTaskFixture} from './task-interface-fixture';

const choices={title:'Choose hosting',criteria:[{id:'price',label:'Monthly price',unit:'credits'},{id:'capacity',label:'Project slots'},{id:'region',label:'Region'}],options:[{id:'small',label:'Starter',summary:'For one active project.',values:{price:12,capacity:1,region:'EU'}},{id:'large',label:'Team',summary:'Room for the shared workspace.',values:{price:28,capacity:6,region:'EU'}},{id:'unknown',label:'Custom',values:{price:null,capacity:null,region:'EU'}}],source:'Synthetic supplied plan comparison; no purchase is performed.'};
async function open(page:Page,data:unknown,handler?:()=>Promise<unknown>){const snapshot=taskFixture({root:'view',elements:{view:{type:'Comparison',props:{dataBinding:'data',stateKey:'selected',actionId:'ask',actionLabel:'Review selected plan'}}}},{data});return {snapshot,host:await serveTaskFixture(page,snapshot,handler)};}

test('comparison keeps all options visible, filters only equal criteria and submits only a selected identity',async({page})=>{
 // The filter appears once the table is long enough to need it.
 const {host}=await open(page,{...choices,criteria:[...choices.criteria,{id:'support',label:'Support'},{id:'backups',label:'Backups'}]});await page.goto('/');
 const table=page.getByRole('table',{name:'Compare options',exact:true});await expect(table).toContainText('Starter');await expect(table).toContainText('Team');await expect(table).toContainText('Unavailable');
 await expect(page.locator('.everyday-column-details')).toHaveCount(0);
 await page.getByRole('radio',{name:/^Team/}).click();await page.getByRole('checkbox',{name:'Differences only',exact:true}).check();await expect(table.getByRole('rowheader',{name:'Region',exact:true})).toHaveCount(0);await expect(table.getByRole('rowheader',{name:/Monthly price/})).toBeVisible();
 await expect.poll(()=>host.snapshot.userStates[0].values.selected).toMatchObject({selectedId:'large',differencesOnly:true});await page.reload();await expect(page.getByRole('radio',{name:/^Team/})).toHaveAttribute('aria-checked','true');await expect(page.getByRole('checkbox',{name:'Differences only',exact:true})).toBeChecked();
 await page.getByRole('button',{name:'Review selected plan',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({optionId:'large',label:'Team'});
});

test('comparison radios follow keyboard selection',async({page})=>{
 await open(page,choices);await page.goto('/');
 const group=page.getByRole('radiogroup',{name:'Options'}),starter=group.getByRole('radio',{name:/^Starter/}),team=group.getByRole('radio',{name:/^Team/});
 await starter.focus();await page.keyboard.press('ArrowRight');
 await expect(team).toBeFocused();await expect(team).toBeChecked();
 await team.focus();await page.keyboard.press('Home');await expect(starter).toBeFocused();await expect(starter).toBeChecked();
});

test('narrow six-option comparison keeps keyboard focus visible',async({page})=>{
 await page.setViewportSize({width:390,height:450});
 const options=Array.from({length:6},(_,i)=>({...choices.options[0],id:`plan-${i+1}`,label:`Plan ${i+1}`,summary:'Includes priority support for the whole team.'}));
 await open(page,{...choices,options});await page.goto('/');
 const comparison=page.locator('.everyday-comparison');
 const first=comparison.getByRole('radio',{name:/^Plan 1/}),last=comparison.getByRole('radio',{name:/^Plan 6/});
 await first.focus();
 await expect(last).not.toBeInViewport();
 await first.press('End');
 await expect(last).toBeFocused();await expect(last).toBeChecked();await expect(last).toBeInViewport({ratio:1});
 await last.press('Home');await expect(first).toBeFocused();await expect(first).toBeInViewport({ratio:1});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});

test('comparison retains complete decision facts at desktop and narrow widths',async({page})=>{
 const fact='Only if product accepts pending acknowledgement: durable handoff, idempotency, deduplication, status reconciliation and bounded Retry-After-aware retries.';
 await open(page,{...choices,options:choices.options.map(option=>({...option,values:{...option.values,region:fact}}))});
 await page.goto('/');
 const cell=page.getByRole('table',{name:'Compare options',exact:true}).getByRole('cell',{name:fact,exact:true}).first();
 for(const width of [1440,390]){
  await page.setViewportSize({width,height:1000});await expect(cell).toBeVisible();
  const reading=await cell.evaluate(node=>({whiteSpace:getComputedStyle(node).whiteSpace,clipped:node.scrollHeight>node.clientHeight+1||node.scrollWidth>node.clientWidth+1}));
  expect(reading.whiteSpace).toBe('normal');expect(reading.clipped).toBe(false);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }
});

test('Comparison supports narrow keyboard selection and rejects oversized sources',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});const {host}=await open(page,choices);await page.goto('/');
 await page.getByRole('radio',{name:/^Team/}).focus();await page.keyboard.press('Enter');await expect(page.getByRole('radio',{name:/^Team/})).toHaveAttribute('aria-checked','true');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);host.setInput('data',{options:new Array(7),criteria:[]});await host.publish();await expect(page.locator('.everyday-unavailable')).toBeVisible();await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();
});

test('a late preference acknowledgment cannot confirm another option',async({page})=>{
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 const {host}=await open(page,choices,async()=>{await held;return {ok:true};});
 await page.goto('/');
 const action=page.locator('.everyday-comparison-footer .primary');
 const widths=[await action.evaluate(node=>node.getBoundingClientRect().width)];
 await action.click();await expect(action).toHaveText(/Submitting…/);
 widths.push(await action.evaluate(node=>node.getBoundingClientRect().width));
 await page.getByRole('radio',{name:/^Team/}).click();
 release();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
 await expect(page.getByRole('button',{name:'Preference submitted',exact:true})).toHaveCount(0);
 await action.click();await expect(page.getByRole('button',{name:'Preference submitted',exact:true})).toBeVisible();
 widths.push(await action.evaluate(node=>node.getBoundingClientRect().width));
 expect(Math.max(...widths)-Math.min(...widths)).toBeLessThanOrEqual(1);
});
