import {test,expect} from '@playwright/test';
const fixtureRoot=encodeURI('/@fs/'+process.cwd().replaceAll('\\','/'));
test('canvas pin targets its panel without changing a native window or stopping a task',async({page})=>{
 await page.getByRole('button',{name:'Pin Granted files',exact:true}).click();
 await expect(page.locator('[data-panel-id="source-panel"]')).toHaveAttribute('data-pinned','true');
 await expect.poll(()=>page.evaluate(()=>(window as any).__workspaceCalls)).toContainEqual(['workspace.panel.update',{panelId:'source-panel',patch:{alwaysOnTop:true}}]);
 expect(await page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>String(value[0]).startsWith('native.')))).toBe(false);
 expect(await page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>String(value[0]).includes('stop')))).toBe(false);
});
const harness=`${fixtureRoot}/tests/e2e/workspace-components-fixture.tsx`;
test.beforeEach(async({page})=>{await page.route('**/workspace-component-check',route=>route.fulfill({contentType:'text/html',body:`<html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${harness}');</script></body></html>`}));await page.goto('/workspace-component-check');await expect(page.getByRole('region',{name:'Fixture canvas canvas',exact:true})).toBeVisible();});
test('canvas shortcuts affect only canvas zoom and keyboard layout uses snapped coordinates',async({page})=>{await page.getByRole('textbox',{name:'Outside composer'}).focus();await page.keyboard.press('Control+-');expect(await page.evaluate(()=>(window as any).__workspaceCalls)).toEqual([]);await page.getByLabel('Canvas panels; drag empty space to pan').focus();await page.keyboard.press('Control+=');await expect(page.getByRole('button',{name:'Reset canvas zoom'})).toHaveText('110%');await page.keyboard.press('Control+0');await expect(page.getByRole('button',{name:'Reset canvas zoom'})).toHaveText('100%');const handle=page.getByRole('button',{name:'Move Granted files',exact:true});await handle.focus();await page.keyboard.press('ArrowRight');await expect.poll(()=>page.locator('[data-panel-id="source-panel"]').evaluate(node=>parseFloat((node as HTMLElement).style.left))).toBe(32);await page.keyboard.press('Shift+ArrowRight');await expect.poll(()=>page.locator('[data-panel-id="source-panel"]').evaluate(node=>parseFloat((node as HTMLElement).style.width))).toBe(488);});
test('automatic context-plan expansion preserves composer focus and reduced motion',async({page})=>{await page.emulateMedia({reducedMotion:'reduce'});const input=page.getByRole('textbox',{name:'Outside composer'});await input.fill('Keep composing');await page.evaluate(()=>(window as any).__planOpen());await expect(page.getByRole('region',{name:'Task plan: Validated fixture plan',exact:true})).toBeVisible();await expect(input).toBeFocused();await expect(input).toHaveValue('Keep composing');expect(await page.locator('.project-plan-expansion').evaluate(node=>Number.parseFloat(getComputedStyle(node).transitionDuration))).toBeLessThanOrEqual(.001);await expect(page.getByText(/progress/i)).toHaveCount(0);});
test('failed native profile restoration restores the prior host layout',async({page})=>{await page.getByRole('textbox',{name:'Outside composer'}).fill('Retain draft after rollback');await page.getByRole('button',{name:'Layouts',exact:true}).click();await page.evaluate(()=>(window as any).__failApply=true);await page.getByRole('button',{name:'Recover Fixture recovery',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Synthetic native readiness failure');await expect.poll(()=>page.evaluate(()=>(window as any).__workspaceCalls.map((value:any)=>value[0]))).toContain('workspace.profile.restore');await expect(page.getByRole('region',{name:'Fixture canvas canvas'})).toBeVisible();await expect(page.getByRole('textbox',{name:'Outside composer'})).toHaveValue('Retain draft after rollback');await expect(page.locator('[data-panel-id="source-panel"]')).toBeVisible();});
test('a refused draft flush prevents profile mutation and hiding does not stop tasks',async({page})=>{await page.getByRole('button',{name:'Layouts',exact:true}).click();await page.evaluate(()=>(window as any).__failPrepare=true);await page.getByRole('button',{name:'Recover Fixture recovery',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Synthetic draft flush refused');expect(await page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>value[0]==='workspace.profile.apply'))).toBe(false);await page.evaluate(()=>(window as any).__failPrepare=false);await page.getByRole('button',{name:'Panels',exact:false}).click();await expect(page.getByRole('button',{name:'Hide main window',exact:true})).toHaveCount(0);await page.getByRole('menuitemcheckbox',{name:'Hide Granted files',exact:true}).click();await expect(page.locator('[data-panel-id="source-panel"]')).toHaveCount(0);expect(await page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>String(value[0]).includes('stop')))).toBe(false);});

test('header detach shows pending state then stores native placement and focuses its owner',async({page})=>{
 const detach=page.getByRole('button',{name:'Detach Granted files to a window',exact:true});
 await expect(detach).toBeVisible();await expect(detach).toBeEnabled();
 await page.evaluate(()=>{(window as any).__holdDetach=true;});
 await detach.click();
 await expect(page.getByText('Opening window…',{exact:true})).toBeVisible();await expect(detach).toBeDisabled();
 expect(await page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>value[0]==='native.detach'))).toBe(true);
 expect(await page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>value[0]==='workspace.panel.update'))).toBe(false);
 await page.evaluate(()=>{(window as any).__releaseDetach?.();});
 await expect.poll(()=>page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>value[0]==='workspace.panel.update'&&(value[1] as any).patch?.placement==='native'))).toBe(true);
 await expect(page.getByText('This view is open in another window.',{exact:true})).toBeVisible();
 const order=await page.evaluate(()=>(window as any).__workspaceCalls.map((value:any)=>value[0]));
 expect(order.indexOf('native.detach')).toBeGreaterThanOrEqual(0);expect(order.indexOf('native.detach')).toBeLessThan(order.indexOf('workspace.panel.update'));
 await page.getByRole('button',{name:'Focus window',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>value[0]==='native.focus'))).toBe(true);
});

test('failed placement write surfaces retry copy and re-enables detach',async({page})=>{
 const detach=page.getByRole('button',{name:'Detach Granted files to a window',exact:true});
 await page.evaluate(()=>{(window as any).__failPanelUpdate=true;});
 await detach.click();
 await expect(page.getByText('The window opened, but its panel placement could not be saved. Focus the open window or retry Detach to save its placement.',{exact:true})).toBeVisible();
 await expect(detach).toBeEnabled();
 expect(await page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>value[0]==='workspace.panel.update'))).toBe(false);
 await expect(page.getByText('This view is open in another window.',{exact:true})).toBeVisible();
});

test('panels menu exposes detach for canvas placement and focus for native placement',async({page})=>{
 await page.getByRole('button',{name:'Panels',exact:false}).click();
 await expect(page.getByRole('menuitem',{name:'Detach Granted files',exact:true})).toBeVisible();
 await expect(page.getByRole('menuitem',{name:'Focus Granted files',exact:true})).toHaveCount(0);
 await page.getByRole('menuitem',{name:'Detach Granted files',exact:true}).click();
 await expect(page.getByText('This view is open in another window.',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Panels',exact:false}).click();
 await expect(page.getByRole('menuitem',{name:'Focus Granted files',exact:true})).toBeVisible();
 await expect(page.getByRole('menuitem',{name:'Detach Granted files',exact:true})).toHaveCount(0);
 await page.getByRole('menuitem',{name:'Focus Granted files',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>value[0]==='native.focus'))).toBe(true);
});

test('ghost header hide controls the owning native window before hiding the tile',async({page})=>{
 await page.getByRole('button',{name:'Detach Granted files to a window',exact:true}).click();
 await expect(page.getByText('This view is open in another window.',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Hide Granted files',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>value[0]==='native.control'&&(value[1] as any).type==='visibility'&&(value[1] as any).visible===false))).toBe(true);
 await expect.poll(()=>page.evaluate(()=>(window as any).__workspaceCalls.some((value:any)=>value[0]==='workspace.panel.update'&&(value[1] as any).patch?.visible===false))).toBe(true);
 await expect(page.locator('[data-panel-id="source-panel"]')).toHaveCount(0);
 const order=await page.evaluate(()=>{const calls=(window as any).__workspaceCalls;return {control:calls.findIndex((value:any)=>value[0]==='native.control'&&(value[1] as any).visible===false),update:calls.findIndex((value:any)=>value[0]==='workspace.panel.update'&&(value[1] as any).patch?.visible===false)};});
 expect(order.control).toBeGreaterThanOrEqual(0);expect(order.update).toBeGreaterThan(order.control);
});

test('package.json suggestions load lazily and Add keeps the panel open with focus moved',async({page})=>{
 await page.getByText('Project tools',{exact:true}).click();
 const toggle=page.locator('button.project-context-row',{hasText:'Add script'});
 await expect(page.locator('.pkg-suggestion-row')).toHaveCount(0);
 await toggle.click();
 await expect(page.locator('.pkg-suggestion-row')).toHaveCount(3);
 await expect(page.locator('.pkg-runner')).toHaveText('pnpm');
 await expect(page.getByText('2 scripts skipped.',{exact:true})).toBeVisible();
 await page.locator('.pkg-suggestion').filter({hasText:'build'}).getByRole('button',{name:/^Add script /}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__workspaceCalls)).toContainEqual(['project.add-script',{name:'build',command:'pnpm run build'}]);
 await expect(page.getByRole('status')).toHaveText('Added build');
 await expect(page.locator('.pkg-suggestion-row')).toHaveCount(2);
 await expect(page.locator('.pkg-add').first()).toBeFocused();
 await expect(toggle).toHaveAttribute('aria-expanded','true');
 await page.locator('.pkg-suggestion').filter({hasText:'test'}).getByRole('button',{name:/^Add script /}).click();
 await page.locator('.pkg-suggestion').filter({hasText:'lint'}).getByRole('button',{name:/^Add script /}).click();
 await expect(page.locator('.pkg-suggestion-row')).toHaveCount(0);
 await expect(toggle).toBeFocused();
});
test('package.json suggestion error and missing states',async({page})=>{
 await page.evaluate(()=>{(window as any).__suggestions=new Error('read failed');});
 await page.getByText('Project tools',{exact:true}).click();
 await page.locator('button.project-context-row',{hasText:'Add script'}).click();
 await expect(page.getByRole('alert')).toContainText('Suggestions are unavailable.');
 await page.evaluate(()=>{(window as any).__suggestions={status:'missing',runner:'npm',runnerSource:'default',multipleLockfiles:false,suggestions:[],skipped:0};});
 await page.getByRole('button',{name:'Retry',exact:true}).click();
 await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.pkg-suggestion-row')).toHaveCount(0);
 await expect(page.locator('.pkg-suggestion-group')).toHaveCount(0);
});

test('collapsed and offscreen artifact bodies preserve mounted edits with active=false',async({page})=>{
 await page.route('**/workspace-artifact-shell-check',route=>route.fulfill({contentType:'text/html',body:`<html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${fixtureRoot}/tests/e2e/workspace-artifact-shell-fixture.tsx');</script></body></html>`}));await page.goto('/workspace-artifact-shell-check');
 const edit=page.getByRole('textbox',{name:'Artifact edit',exact:true});await edit.fill('Retain this mounted edit');
 await page.getByRole('button',{name:'Collapse Artifact fixture',exact:true}).click();await expect(page.locator('[data-artifact-active]')).toHaveAttribute('data-artifact-active','false');
 await page.getByRole('button',{name:'Expand Artifact fixture',exact:true}).click();await expect(edit).toHaveValue('Retain this mounted edit');
 await page.evaluate(()=>(window as any).__moveArtifactOffscreen(true));await expect(page.locator('[data-artifact-active]')).toHaveAttribute('data-artifact-active','false');
 await page.evaluate(()=>(window as any).__moveArtifactOffscreen(false));await expect(edit).toHaveValue('Retain this mounted edit');expect(await page.evaluate(()=>(window as any).__artifactMounts)).toBe(1);
});
