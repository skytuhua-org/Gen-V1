import {expect,it} from 'vitest';
import {useBundledBrowserServer} from './fixtures/bundled-browser-server.ts';
import {sidebarFixtureSource} from './fixtures/sidebar-fixture-source.ts';

const browserFixture=useBundledBrowserServer(sidebarFixtureSource(`
  const initial=[
   {id:'alpha',title:'Alpha',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z',presentation:{order:1}},
   {id:'beta',title:'Beta',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:01:00Z',updatedAt:'2026-11-04T10:01:00Z',presentation:{order:2}},
   {id:'gamma',title:'Gamma',projectId:'p',projectName:'P',status:'ready',runId:null,createdAt:'2026-11-04T10:02:00Z',updatedAt:'2026-11-04T10:02:00Z',presentation:{order:3}},
  ];
 `,`
  const [search,setSearch]=useState(''),[rows,setRows]=useState(initial);
  const layout={sidebarCollapsed:false,sidebarWidth:248,rightPanelOpen:false,rightPanelWidth:520,activeTab:'artifact',openTabs:['artifact'],activeArtifactId:null,folded:{}};
  const matching=rows.filter(row=>row.title.toLowerCase().includes(search.trim().toLowerCase()));
  const presentation=async(item,patch)=>{
   setRows(current=>current.map(row=>row.id===item.id?{...row,presentation:{...row.presentation,...patch}}:row)
    .sort((a,b)=>(a.presentation?.order??0)-(b.presentation?.order??0)));
   return true;
  };
 `,`layout={layout} preferences={{...DEFAULT_PREFERENCES,showWorkingSection:false,projectGrouping:false,projectOrder:'manual',panelAnimations:false}} matching={matching} selectedId="alpha" loaded creating={false} search={search} setSearch={setSearch} close={()=>{}} toggleCollapsed={()=>{}} setFolded={()=>{}} select={()=>{}} create={()=>{}} settings={()=>{}} presentation={presentation} rename={()=>{}} archive={()=>{}}`));

const rowOrder=async(page:import('@playwright/test').Page)=>page.locator('.sidebar-thread-row').evaluateAll(nodes=>nodes.map(node=>(node as HTMLElement).dataset.threadId));

it('moves rows from the options menu with boundary and search disabled states',async()=>{
 const page=await browserFixture.newPage();
  await page.goto(`${browserFixture.origin}/`);
  await expect.poll(()=>rowOrder(page)).toEqual(['alpha','beta','gamma']);

  await page.getByRole('button',{name:'Options for Alpha'}).click();
  const alphaMoveUp=page.getByRole('menuitem',{name:'Move up'});
  expect(await alphaMoveUp.getAttribute('aria-disabled')).toBe('true');
  expect(await alphaMoveUp.getAttribute('title')).toBeNull();
  expect(await alphaMoveUp.innerText()).toContain('Alt+↑');
  expect(await page.getByRole('menuitem',{name:'Move down'}).getAttribute('aria-disabled')).toBeNull();
  await page.keyboard.press('Escape');

  await page.getByRole('button',{name:'Options for Beta'}).click();
  await page.getByRole('menuitem',{name:'Move up'}).click();
  await expect.poll(()=>rowOrder(page)).toEqual(['beta','alpha','gamma']);
  await expect.poll(()=>page.locator('.sr-only[role="status"]').innerText()).toBe('Moved “Beta” to position 1 of 3');

  await page.getByRole('button',{name:'Options for Gamma'}).click();
  const gammaMoveDown=page.getByRole('menuitem',{name:'Move down'});
  expect(await gammaMoveDown.getAttribute('aria-disabled')).toBe('true');
  expect(await gammaMoveDown.getAttribute('title')).toBeNull();
  await page.keyboard.press('Escape');

  await page.locator('input[aria-label="Search threads"]').fill('a');
  await page.getByRole('button',{name:'Options for Beta'}).click();
  for(const label of ['Move up','Move down']){
   const item=page.getByRole('menuitem',{name:label});
   expect(await item.getAttribute('aria-disabled')).toBe('true');
   expect(await item.getAttribute('title')).toBe('Reordering is paused while searching');
  }
},30000);
