import {test,expect} from '@playwright/test';
import {taskFixture,serveTaskFixture} from './task-interface-fixture';
import {createWorkspaceCanvas} from '../../packages/core/workspace-layout';
import type {HostCommand} from '../../packages/contracts';

test('failed handoffs have one dismissible shell presenter and keep drafts and commands guarded',async({page})=>{
 const message='The plug-in could not confirm saved state.';
 const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic handoff ownership'}}}});snapshot.artifacts=[];snapshot.userStates=[];snapshot.messages=[];snapshot.data=[];
 const fixture=await serveTaskFixture(page,snapshot),envelope={state:{version:1,revision:0,activeCanvasId:'main',canvases:[createWorkspaceCanvas('workspace','Workspace','main')],profiles:[],disabledKinds:[],integrations:{}},projects:[]};
 const workspaceCommands:HostCommand[]=[];
 await page.route('**/api/workspace',route=>route.fulfill({json:envelope}));
 await page.route('**/api/workspace/commands',route=>{const command=route.request().postDataJSON();workspaceCommands.push(command);return route.fulfill({json:{commandId:command.id,eventSeq:1,result:envelope}});});
 await page.goto('/');const draft=page.getByRole('textbox',{name:'Message',exact:true});await expect(draft).toBeEnabled();await draft.fill('Keep this draft after a failed handoff');
 await page.evaluate(async message=>{const path='/src/editor-handoff.ts',module=await import(/* @vite-ignore */ path);(window as Window & {releaseSyntheticGuard?:()=>void}).releaseSyntheticGuard=module.registerEditorHandoff('synthetic-unsaved',async()=>{throw Error(message);});},message);
 await page.getByRole('button',{name:'New thread',exact:true}).click();const alerts=page.getByRole('alert').filter({hasText:message});await expect(alerts).toHaveCount(1);
 const agents=page.getByRole('button',{name:'All Agents',exact:true});await agents.click();await expect(agents).toBeEnabled();await expect(alerts).toHaveCount(1);
 await expect(alerts.getByRole('button',{name:/^Retry /})).toHaveCount(0);await alerts.getByRole('button',{name:`Dismiss ${message}`,exact:true}).click();await expect(alerts).toHaveCount(0);
 await agents.click();await expect(agents).toBeEnabled();await expect(alerts).toHaveCount(1);await expect(draft).toHaveValue('Keep this draft after a failed handoff');
 expect(workspaceCommands).toHaveLength(0);expect(fixture.commands.filter(command=>command.type==='thread.create')).toHaveLength(0);
});

test('a render crash stays inside its artifact boundary with bounded shell diagnostics',async({page})=>{
 const spec={root:'broken',elements:{broken:null}} as unknown as Parameters<typeof taskFixture>[0];
 const snapshot=taskFixture(spec);await serveTaskFixture(page,snapshot);const consoleMessages:string[]=[];page.on('console',message=>consoleMessages.push(message.text()));
 await page.goto('/');const draft=page.getByRole('textbox',{name:'Message',exact:true});await expect(draft).toBeEnabled();
 await expect(page.locator('.notice').filter({hasText:'This artifact could not be shown.'})).toBeVisible();
 await expect(page.getByText('Surface error',{exact:true})).toBeVisible();
 await draft.fill('Composer state survives artifact crashes');await expect(draft).toHaveValue('Composer state survives artifact crashes');
 const diagnostic=consoleMessages.find(message=>message.startsWith('[surface-boundary]'));
 expect(diagnostic).toBeDefined();expect(diagnostic!.length).toBeLessThan(1600);expect(diagnostic).toContain('Component stack:');
});
