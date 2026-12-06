import {test,expect,type Page} from '@playwright/test';
import {shellInit,shellRoute,shellSnapshot} from '../../scripts/capture-ui/shell-api';
import {serveTaskSplitLayout} from './task-interface-fixture';
import type {Message} from '../../packages/contracts';

test.use({locale:'en-US',timezoneId:'America/Los_Angeles'});

const message=(id:string,role:Message['role'],content:string,createdAt:string):Message=>({id,threadId:'one',role,content,createdAt,runId:null});
const day={one:'2026-11-19T19:00:00Z',two:'2026-11-20T19:00:00Z',three:'2026-11-21T17:00:00Z'};

function fixture(){
 const snapshot=shellSnapshot();
 snapshot.messages=[
  message('m1','user','First day question',day.one),
  message('m2','assistant','Second day answer',day.two),
  message('m3','activity','Work activity update',new Date(new Date(day.two).getTime()+7200000).toISOString()),
  message('m4','user','Missing send time',''),
  message('m5','assistant','Third day answer',day.three),
 ];
 return snapshot;
}
async function open(page:Page,snapshot=fixture(),readyText='Third day answer'){
 await page.clock.install({time:new Date('2026-11-21T20:00:00Z')});
 await page.addInitScript(shellInit);
 await page.route('**/api/**',route=>shellRoute(route,snapshot,false));
 await serveTaskSplitLayout(page,snapshot);
 await page.goto('/fixture');
 await expect(page.getByText(readyText,{exact:true})).toBeVisible();
}

test('renders day headers in local-day order while invalid and activity rows join their group',async({page})=>{
 await open(page);
 const headers=page.locator('[role="separator"][data-day]');
 await expect(headers).toHaveCount(3);
 await expect(headers.nth(0)).toHaveAttribute('data-day','2026-11-19');
 await expect(headers.nth(0)).toHaveText('Thursday');
 await expect(headers.nth(1)).toHaveAttribute('data-day','2026-11-20');
 await expect(headers.nth(1)).toHaveText('Yesterday');
 await expect(headers.nth(2)).toHaveAttribute('data-day','2026-11-21');
 await expect(headers.nth(2)).toHaveText('Today');
 await expect(headers.nth(1)).toHaveAccessibleName('Friday, November 20, 2026');
 const order=await page.locator('.conversation').evaluate(el=>[...el.querySelectorAll('[data-day],[data-message-id]')].map(node=>node.getAttribute('data-day')??node.getAttribute('data-message-id')));
 expect(order.slice(0,7)).toEqual(['2026-11-19','m1','2026-11-20','m2','m3','m4','2026-11-21']);
});

test('renders no day header for a single-day transcript',async({page})=>{
 const snapshot=fixture();
 snapshot.messages=[message('single-1','user','Morning question',day.one),message('single-2','assistant','Evening answer','2026-11-20T06:00:00Z')];
 await open(page,snapshot,'Evening answer');
 await expect(page.getByText('Evening answer',{exact:true})).toBeVisible();
 await expect(page.locator('[role="separator"][data-day]')).toHaveCount(0);
});

test('loading earlier messages adds only the newly visible day header',async({page})=>{
 const snapshot=fixture();
 snapshot.messagesTruncated={one:50};
 await open(page,snapshot);
 await page.route('**/api/threads/one/messages**',route=>route.fulfill({json:{messages:[message('older','user','Earlier day question','2026-11-18T19:00:00Z')],truncated:0}}));
 await page.getByRole('button',{name:'Load earlier messages',exact:true}).click();
 await expect(page.getByText('Earlier day question',{exact:true})).toBeVisible();
 await expect(page.locator('[role="separator"][data-day]')).toHaveCount(4);
 for(const key of ['2026-11-18','2026-11-19','2026-11-20','2026-11-21'])await expect(page.locator(`[data-day="${key}"]`)).toHaveCount(1);
});

test('day labels roll over at local midnight',async({page})=>{
 await page.clock.install({time:new Date('2026-11-22T07:59:50Z')});
 const snapshot=fixture();
 await page.addInitScript(shellInit);
 await page.route('**/api/**',route=>shellRoute(route,snapshot,false));
 await serveTaskSplitLayout(page,snapshot);
 await page.goto('/fixture');
 const headers=page.locator('[role="separator"][data-day]');
 await expect(headers.nth(2)).toHaveText('Today');
 await page.clock.runFor(20000);
 await expect(headers.nth(2)).toHaveText('Yesterday');
 await expect(headers.nth(1)).toHaveText('Friday');
});
