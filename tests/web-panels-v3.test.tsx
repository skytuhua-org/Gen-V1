import {afterEach, describe, expect, it, vi} from 'vitest';
import {basename} from 'node:path';
import {expect as browserExpect, type Page} from '@playwright/test';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';
import {createElement, type RefObject} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {useTableControls} from '../apps/web/src/TaskTableControls';
import {columnWidth, cycleSort, keyboardWidth, moveColumn, reconcileOrder, tableCellText, tableView, type TableColumn} from '../apps/web/src/task-table-model';

afterEach(() => vi.unstubAllGlobals());

const columns: TableColumn[] = [
  {key: 'name', label: 'Name'},
  {key: 'tokens', label: 'Tokens', type: 'number'},
];
const rows = [{name: 'beta', tokens: 30}, {name: 'alpha', tokens: 5}];

function Probe({selectable}: {selectable?: boolean}) {
  const scroll = {current: null} as RefObject<HTMLDivElement | null>;
  const controls = useTableControls(columns, rows, scroll, () => {}, selectable ?? false);
  return <><div data-testid="filter">{controls.filter}</div><table><thead><tr>{controls.headers}</tr></thead></table><span data-testid="view-size">{controls.view.length}</span></>;
}

describe('TaskTableControls static contract', () => {
  it('renders every column label with sort, move and resize controls and announces row count', () => {
    const html = renderToStaticMarkup(createElement(Probe));
    for (const label of ['Name', 'Tokens']) {
      expect(html).toContain(`aria-label="Sort ${label}"`);
      expect(html).toContain(`aria-label="Move ${label} column"`);
      expect(html).toContain(`aria-label="Resize ${label} column"`);
    }
    expect(html).toContain('aria-label="Filter rows"');
    expect(html).toContain('aria-valuemax="420"');
    expect(html).toContain('Drag or use Alt+Left/Right to move');
    expect(html).toContain('data-testid="view-size"');
  });
});

describe('task-table-model decisions', () => {
  it('cycleSort rotates ascending -> descending -> none per column', () => {
    expect(cycleSort(null, 'name')).toEqual({key: 'name', direction: 'ascending'});
    expect(cycleSort({key: 'name', direction: 'ascending'}, 'name')).toEqual({key: 'name', direction: 'descending'});
    expect(cycleSort({key: 'name', direction: 'descending'}, 'name')).toBeNull();
    expect(cycleSort({key: 'name', direction: 'descending'}, 'tokens')).toEqual({key: 'tokens', direction: 'ascending'});
  });
  it('tableView filters on settled query and sorts numbers numerically', () => {
    expect(tableView(rows, columns, '', {key: 'tokens', direction: 'descending'}).map(row => row.item.name)).toEqual(['beta', 'alpha']);
    expect(tableView(rows, columns, 'alp', null).map(row => row.item)).toEqual([{name: 'alpha', tokens: 5}]);
    expect(tableView(rows, columns, 'missing', null)).toEqual([]);
  });
  it('moveColumn and reconcileOrder keep the header order consistent', () => {
    expect(moveColumn(['a', 'b', 'c'], 'a', 2)).toEqual(['b', 'c', 'a']);
    expect(reconcileOrder(['c', 'gone', 'a'], ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
  });
  it('width helpers clamp to the 90..420 contract', () => {
    expect(columnWidth(10)).toBe(90);
    expect(columnWidth(10_000)).toBe(420);
    expect(keyboardWidth(200, 'ArrowLeft')).toBe(180);
    expect(keyboardWidth(200, 'Home')).toBe(90);
    expect(keyboardWidth(90, 'End')).toBe(420);
  });
  it('tableCellText formats number columns without exponent drift', () => {
    expect(tableCellText(1e21, {type: 'number'})).not.toContain('e+');
    expect(tableCellText(null, {})).toBe('NULL');
  });
});

describe('agent work API requests used by AgentWorkPanel', () => {
  const api = async () => await import('../apps/web/src/agent-work-api.ts');
  const calls: {url: string, init?: RequestInit}[] = [];
  function stub() {
    calls.length = 0;
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({url, init});
      if (url === '/api/bootstrap') return Response.json({csrfToken: 'csrf'});
      if (url === '/api/commands') return Response.json({commandId: 'cmd-1', eventSeq: 1, result: {}});
      return Response.json(url.includes('messages') ? {messages: []} : url.includes('inputs') ? {inputs: []} : url.includes('plan') ? {extension: false, planId: 'p'} : {enabled: true, works: [], budget: {reservedTokens: 0, reservedMs: 0, spentTokens: 0, spentMs: 0, admitted: 0, completed: 0, failed: 0, cancelled: 0, interrupted: 0, limits: {tokens: 1000, ms: 1000}}, roles: {}, resources: []});
    }));
  }

  it('reads work, plan and messages for the owning task', async () => {
    stub();
    const mod = await api();
    await mod.getAgentWork('task-9');
    await mod.getAgentWorkPlan('task-9');
    await mod.getAgentWorkInputs('task-9', 'thread-2');
    expect(calls.map(call => call.url)).toEqual([
      '/api/bootstrap', '/api/agent-work?taskId=task-9', '/api/agent-work/plan?taskId=task-9',
      '/api/agent-work/inputs?taskId=task-9&targetThreadId=thread-2',
    ]);
    expect(calls.every(call => call.init?.credentials === 'same-origin')).toBe(true);
  });

  it('sends the exact commands the panel buttons trigger', async () => {
    stub();
    const mod = await api();
    await mod.stopAgentWork('task-9', 'w-1');
    await mod.resumeAgentWork('task-9', 'w-2');
    await mod.sendAgentInput('task-9', {workId: 'w-3', kind: 'STEER', text: 'focus the build', inputId: 'i-1', dedupeKey: 'd-1'});
    await mod.cancelAgentInput('task-9', 'thread-4', 'i-9');
    await mod.postAgentMessage('task-9', {recipientThreadId: 'thread-5', topic: 't', text: 'body', messageId: 'm-1'});
    await mod.createAgentWork('task-9', {role: 'PLAN_READ', prompt: 'Inspect the current evidence', grantSubset: ['grant-1'], budget: {tokens: 500, ms: 60_000}, workId: 'work-1', childThreadId: 'child-1'}, 'command-1');
    const commands = calls.filter(call => call.url === '/api/commands').map(call => JSON.parse(String(call.init!.body)) as {id: string, type: string, payload: Record<string, unknown>, threadId: string});
    expect(commands.map(command => command.type)).toEqual(['agentWork.stop', 'agentWork.resume', 'agentWork.input', 'agentWork.input.cancel', 'agentWork.message', 'agentWork.admit']);
    expect(commands[0]).toMatchObject({payload: {workId: 'w-1'}, threadId: 'task-9'});
    expect(commands[2]).toMatchObject({payload: {workId: 'w-3', kind: 'STEER', text: 'focus the build', inputId: 'i-1', dedupeKey: 'd-1'}});
    expect(commands[3]).toMatchObject({payload: {targetThreadId: 'thread-4', inputId: 'i-9'}});
    expect(commands[4]).toMatchObject({payload: {recipientThreadId: 'thread-5', topic: 't', text: 'body', messageId: 'm-1'}});
    expect(commands[5]).toMatchObject({id: 'command-1', threadId: 'task-9', payload: {commandId: 'command-1', role: 'PLAN_READ', prompt: 'Inspect the current evidence', grantSubset: ['grant-1'], budget: {tokens: 500, ms: 60_000}, workId: 'work-1', childThreadId: 'child-1', expectedOutputSchema: {type: 'object'}}});
    const posts = calls.filter(call => call.url === '/api/commands');
    expect(posts.every(call => (call.init!.headers as Record<string, string>)['x-harness-csrf'] === 'csrf')).toBe(true);
  });
});


// Consolidated browser regression coverage for #3779 T03. Only network/API
// boundaries are stubbed; the real panel components and React state ownership
// logic run in the browser.
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ControlConsentPanel} from './apps/web/src/ControlConsentPanel';
import {PairedDevicesPanel} from './apps/web/src/PairedDevicesPanel';
import {AgentFileProtection} from './apps/web/src/AgentFileProtection';
window.commands=[];window.posts=[];window.postRequests=[];window.controlRequests=[];window.commandRequests=[];window.targetRequests=[];window.deviceRequests=[];window.policyRequests=[];window.controlFetches=0;
window.jsonResponse=value=>({ok:true,status:200,json:async()=>value});
window.fetch=(url,init={})=>{
 const text=String(url),method=init.method||'GET';
 if(text.includes('/control-targets')){
  if(window.holdTargets)return new Promise(resolve=>window.targetRequests.push({url:text,resolve,signal:init.signal}));
  return Promise.resolve(window.jsonResponse({seq:1,candidates:window.targetCandidates||[],control:window.controlModel}));
 }
 if(text.includes('/control')){
  window.controlFetches+=1;
  if(window.holdControl)return new Promise(resolve=>window.controlRequests.push({url:text,resolve,signal:init.signal}));
  return Promise.resolve(window.jsonResponse({seq:1,control:window.controlModel}));
 }
 if(text==='/api/devices'&&method==='GET'){
  if(window.holdDevices)return new Promise(resolve=>window.deviceRequests.push({url:text,resolve,signal:init.signal}));
  return Promise.resolve(window.jsonResponse(window.surface));
 }
 if(text==='/api/device-pairing/challenges'){
  window.posts.push({url:text,method,body:init.body?JSON.parse(init.body):undefined});
  return Promise.resolve(window.jsonResponse({pairingId:'pair-new',challenge:'abcdef0123456789'.repeat(4),expiresAt:'2100-01-01T00:00:00.000Z'}));
 }
 if(text.startsWith('/api/device-pairing/')||text.startsWith('/api/devices/')){
  const body=init.body?JSON.parse(init.body):undefined;
  if(window.holdPosts)return new Promise(resolve=>window.postRequests.push({url:text,method,body,resolve,signal:init.signal}));
  window.posts.push({url:text,method,body});
  return Promise.resolve(window.jsonResponse({}));
 }
 if(text.startsWith('/api/agent-file-policy')){
  if(method==='PUT'){window.posts.push({url:text,method,body:JSON.parse(init.body)});if(window.policyPutFailure)return Promise.resolve({ok:false,status:400,json:async()=>window.policyPutFailure});return Promise.resolve(window.jsonResponse({scope:'global',revision:2}));}
  if(window.holdPolicies)return new Promise(resolve=>window.policyRequests.push({url:text,resolve,signal:init.signal}));
  if(window.failPolicyGet)return Promise.reject(new Error('policy load failed'));
  const scope=new URL(text,'https://fixture.local').searchParams.get('scope')||'global';
  return Promise.resolve(window.jsonResponse(window.policies[scope]||{revision:0,rules:[],explicit:false}));
 }
 return Promise.resolve(window.jsonResponse({}));
};
const root=createRoot(document.getElementById('root'));
window.setThread=id=>root.render(<ControlConsentPanel threadId={id}/>);
window.unmountPanel=()=>root.unmount();
if(window.panel==='control')root.render(<ControlConsentPanel threadId="t1"/>);
if(window.panel==='paired')root.render(<PairedDevicesPanel/>);
if(window.panel==='policy')root.render(<AgentFileProtection projects={[{id:'project:alpha',label:'Alpha project'}]} busy={false}/>);
`;

const apiStub = `
export function authenticated(fn){return fn();}
export const csrfToken='synthetic';
export function getJson(url,signal){return authenticated(()=>fetch(url,{credentials:'same-origin',cache:'no-store',...(signal?{signal}:{})})).then(read);}
export function postJson(url,body={},signal){return authenticated(()=>fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(body),...(signal?{signal}:{})})).then(read);}
export function mutateJson(method,url,body={},signal){return authenticated(()=>fetch(url,{method,credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(body),...(signal?{signal}:{})})).then(read);}
export async function read(response){return response.json();}
export async function command(type,payload,threadId,commandId,isCurrent,signal){const record={type,payload,threadId,signal};window.commands.push(record);if(window.holdCommands)return new Promise(resolve=>window.commandRequests.push({...record,resolve}));if(window.failControlStop&&type==='control.stop')throw new Error('stop failed');return {result:{control:window.commandControlModel??window.controlModel}};}
export class ApiError extends Error{constructor(code,message){super(message);this.code=code;}}
`;

const owner = { threadId: "t1", runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null };
const target = { kind: "BROWSER_TAB", creationIdentity: "tab-1", sessionIdentity: "nav-1", origin: "https://example.test" };
const controlModel = (operations: string[]) => ({
	state: "active", liveControlActive: true,
	modes: [{ mode: "FRESH_VERIFICATION_BROWSER", available: true, reason: null }],
	permissions: { observe: true, interact: operations.length > 0 }, expiryMs: 45_000,
	activeGrant: {
		grantId: "grant-1", owner, deviceIdentity: { deviceId: "device-1", sessionId: "session-1" },
		mode: "FRESH_VERIFICATION_BROWSER", target, capturePermission: false,
		permittedOperations: operations, allowedOrigins: [], issuedAtMs: 1, expiresAtMs: 600001, revocationGeneration: 0,
	},
	pendingConsent: null, stopAvailable: true, reason: null,
});
const pendingEvidence = (pairingId: string, label: string) => ({
	pairingId, deviceIdentity: { deviceId: pairingId, label, fingerprint: `fp-${pairingId}` },
	requestedScopes: ["VIEW_TASKS", "VIEW_EVIDENCE"], requestedProjects: ["personal"], claimedAt: null, expiresAt: "2100-01-01T00:00:00.000Z",
});
const consentModel = (consentId = "consent-1") => ({
	state: "consent", liveControlActive: false,
	modes: [{ mode: "CONSENTED_EXISTING_TAB", available: true, reason: null }],
	permissions: { observe: false, interact: false }, expiryMs: null, activeGrant: null,
	pendingConsent: {
		consentId, owner, mode: "CONSENTED_EXISTING_TAB", requestedObserve: true,
		requestedOperations: ["CLICK"], allowedOrigins: ["https://example.test"], state: "PENDING", reason: null,
		createdAtMs: 1, resolvedAtMs: null,
	},
	stopAvailable: false, reason: null,
});

describe("web panel async ownership and consent", () => {
	const browserFixture = bundledBrowserFixture(fixture, {
		plugins: [{
			name: "stub-api-boundary",
			setup(plugin) {
				plugin.onResolve({ filter: /^\.\/api$/ }, (args) =>
					["ControlConsentPanel.tsx", "PairedDevicesPanel.tsx", "AgentFileProtection.tsx"].includes(basename(args.importer)) ? { path: "api", namespace: "stub" } : undefined);
				plugin.onLoad({ filter: /^api$/, namespace: "stub" }, () => ({ loader: "ts", contents: apiStub }));
			},
		}],
	});
	const open = async (seed: Record<string, unknown>): Promise<Page> => browserFixture.open({
		beforeScript: page => page.evaluate(values => Object.assign(window, {
			panel: undefined, surface: { devices: [], pending: [], readOnly: true, submitInputAvailable: false },
			policies: { global: { revision: 1, rules: [".env"], explicit: true }, "project:alpha": { revision: 3, rules: ["alpha/**"], explicit: true } },
		}, values), seed),
	});
	const resolveRequest = (page: Page, kind: "controlRequests" | "targetRequests" | "policyRequests", index: number, value: unknown) => page.evaluate(({ kind, index, value }) => {
		const requests = (window as any)[kind] as { resolve: (value: unknown) => void }[];
		requests[index]?.resolve((window as any).jsonResponse(value));
	}, { kind, index, value });

	it("fences stale control surface responses to the thread generation that requested them", async () => {
		const page = await open({ panel: "control", holdControl: true });
		await expect.poll(() => page.evaluate(() => (window as any).controlRequests.length)).toBe(1);
		await page.evaluate(() => (window as any).setThread("t2"));
		await expect.poll(() => page.evaluate(() => (window as any).controlRequests.length)).toBe(2);
		await resolveRequest(page, "controlRequests", 1, { seq: 2, control: controlModel(["CLICK"]) });
		await browserExpect(page.locator(".control-consent-panel")).toContainText("Interact CLICK");
		expect(await page.evaluate(() => (window as any).controlRequests[0]?.signal.aborted)).toBe(true);
		await resolveRequest(page, "controlRequests", 0, { seq: 1, control: controlModel(["TYPE"]) });
		await page.waitForTimeout(100);
		await browserExpect(page.locator(".control-consent-panel")).toContainText("Interact CLICK");
		await browserExpect(page.locator(".control-consent-panel")).not.toContainText("Interact TYPE");
	});

	it("shows control stop failures as alerts and refreshes the owning surface", async () => {
		const page = await open({ panel: "control", controlModel: controlModel(["CLICK"]), failControlStop: true });
		const panel = page.locator(".control-consent-panel");
		await browserExpect(panel).toContainText("Controlled");
		const before = await page.evaluate(() => (window as any).controlFetches);
		await panel.getByRole("button", { name: "Stop" }).click();
		await browserExpect(panel.getByRole("alert")).toContainText("stop failed");
		await expect.poll(() => page.evaluate(() => (window as any).controlFetches)).toBeGreaterThan(before);
		await browserExpect(panel.getByRole("button", { name: "Stop" })).toBeEnabled();
	});

	it("keeps control stop independent from polling surface ownership", async () => {
		const page = await open({ panel: "control", controlModel: controlModel(["CLICK"]) });
		const panel = page.locator(".control-consent-panel");
		await browserExpect(panel).toContainText("Controlled");
		await page.evaluate(() => { (window as any).holdControl = true; (window as any).holdCommands = true; });
		await expect.poll(() => page.evaluate(() => (window as any).controlRequests.length), { timeout: 6500 }).toBe(1);
		await panel.getByRole("button", { name: "Stop" }).click();
		await expect.poll(() => page.evaluate(() => (window as any).commandRequests.length)).toBe(1);
		expect(await page.evaluate(() => (window as any).controlRequests[0]?.signal.aborted)).toBe(true);
		expect(await page.evaluate(() => (window as any).commandRequests[0]?.signal.aborted)).toBe(false);
		await resolveRequest(page, "controlRequests", 0, { seq: 2, control: controlModel(["CLICK"]) });
		await expect.poll(() => page.evaluate(() => (window as any).controlRequests.length), { timeout: 6500 }).toBe(2);
		expect(await page.evaluate(() => (window as any).commandRequests[0]?.signal.aborted)).toBe(false);
		await page.evaluate(() => (window as any).commandRequests[0].resolve({ result: { control: (window as any).controlModel } }));
		await expect.poll(() => page.evaluate(() => (window as any).controlRequests[1]?.signal.aborted)).toBe(true);
		expect(await page.evaluate(() => (window as any).commandRequests[0]?.signal.aborted)).toBe(false);
	});

	it("shows consent decline failures as alerts without losing the pending consent", async () => {
		const page = await open({ panel: "control", controlModel: consentModel(), failControlStop: true });
		const panel = page.locator(".control-consent-panel");
		await browserExpect(panel).toContainText("Needs permission");
		const before = await page.evaluate(() => (window as any).controlFetches);
		await panel.getByRole("button", { name: "Decline" }).click();
		await browserExpect(panel.getByRole("alert")).toContainText("stop failed");
		await expect.poll(() => page.evaluate(() => (window as any).controlFetches)).toBeGreaterThan(before);
		await browserExpect(panel.getByRole("button", { name: "Decline" })).toBeEnabled();
	});

	it("keys evidence consent to the exact pairing request", async () => {
		const first = pendingEvidence("pair-1", "Phone"), second = pendingEvidence("pair-2", "Tablet");
		const page = await open({ panel: "paired", surface: { devices: [], pending: [first, second], readOnly: true, submitInputAvailable: false } });
		const rows = page.locator("[data-pairing-id]");
		await browserExpect(rows).toHaveCount(2);
		const firstApprove = rows.nth(0).getByRole("button", { name: "Approve read-only access" });
		const secondApprove = rows.nth(1).getByRole("button", { name: "Approve read-only access" });
		await rows.nth(0).getByLabel("Explicitly consent to evidence read access").check();
		await browserExpect(firstApprove).toBeEnabled();
		await browserExpect(secondApprove).toBeDisabled();
		await firstApprove.click();
		await expect.poll(() => page.evaluate(() => (window as any).posts)).toContainEqual(expect.objectContaining({
			url: "/api/device-pairing/pair-1/confirm", method: "POST",
			body: { scopes: ["VIEW_TASKS", "VIEW_EVIDENCE"], projects: ["personal"], evidenceConsent: true },
		}));
		expect(await page.evaluate(() => (window as any).posts.some((post: any) => post.url === "/api/device-pairing/pair-2/confirm"))).toBe(false);
	});

	it("aborts a superseded paired-device surface fetch when action ownership changes", async () => {
		const page = await open({ panel: "paired", holdDevices: true });
		await expect.poll(() => page.evaluate(() => (window as any).deviceRequests.length)).toBe(1);
		await page.getByRole("button", { name: "Pair a device" }).click();
		expect(await page.evaluate(() => (window as any).deviceRequests[0]?.signal.aborted)).toBe(true);
		await expect.poll(() => page.evaluate(() => (window as any).posts)).toContainEqual(expect.objectContaining({
			url: "/api/device-pairing/challenges", method: "POST",
		}));
		await browserExpect(page.getByText("Pairing code")).toBeVisible();
	});

	it("keeps pairing mutations independent from polling surface ownership", async () => {
		const pending = pendingEvidence("pair-long", "Laptop");
		const page = await open({ panel: "paired", surface: { devices: [], pending: [pending], readOnly: true, submitInputAvailable: false } });
		const row = page.locator("[data-pairing-id=pair-long]");
		await row.getByLabel("Explicitly consent to evidence read access").check();
		await page.evaluate(() => { (window as any).holdDevices = true; (window as any).holdPosts = true; });
		await row.getByRole("button", { name: "Approve read-only access" }).click();
		await expect.poll(() => page.evaluate(() => (window as any).postRequests.length)).toBe(1);
		await expect.poll(() => page.evaluate(() => (window as any).deviceRequests.length), { timeout: 6500 }).toBe(1);
		expect(await page.evaluate(() => (window as any).postRequests[0]?.signal.aborted)).toBe(false);
		await page.evaluate(() => (window as any).postRequests[0].resolve((window as any).jsonResponse({})));
		await expect.poll(() => page.evaluate(() => (window as any).deviceRequests[0]?.signal.aborted)).toBe(true);
		expect(await page.evaluate(() => (window as any).postRequests[0]?.signal.aborted)).toBe(false);
	});

	it("ignores a stale global policy response after a newer project scope load", async () => {
		const page = await open({ panel: "policy", holdPolicies: true });
		await expect.poll(() => page.evaluate(() => (window as any).policyRequests.length)).toBe(1);
		await page.getByLabel("Rules scope").click();
		await page.getByRole("option", { name: "Alpha project" }).click();
		await expect.poll(() => page.evaluate(() => (window as any).policyRequests.length)).toBe(2);
		await resolveRequest(page, "policyRequests", 1, { revision: 3, rules: ["alpha/**"], explicit: true });
		await browserExpect(page.locator(".afp-editor textarea")).toHaveValue("alpha/**");
		await resolveRequest(page, "policyRequests", 0, { revision: 1, rules: [".env"], explicit: true });
		await page.waitForTimeout(100);
		await browserExpect(page.locator(".afp-editor textarea")).toHaveValue("alpha/**");
	});

	it("reports a policy reload failure instead of silently keeping stale rules", async () => {
		const page = await open({ panel: "policy", policyPutFailure: { error: { code: "AGENT_FILE_POLICY_CHANGED", message: "changed" } } });
		await browserExpect(page.locator(".afp-editor textarea")).toHaveValue(".env");
		await page.locator(".afp-editor textarea").fill("new/**");
		await page.getByRole("button", { name: "Save rules" }).click();
		await browserExpect(page.getByRole("button", { name: "Reload" })).toBeVisible();
		await page.evaluate(() => { (window as any).failPolicyGet = true; });
		await page.getByRole("button", { name: "Reload" }).click();
		await browserExpect(page.locator(".afp-status")).toContainText("policy load failed");
	});

	it("retires target evidence when the pending consent identity changes", async () => {
		const candidate = { target, title: "Example tab" };
		const page = await open({ panel: "control", controlModel: consentModel("consent-1"), holdTargets: true, targetCandidates: [candidate] });
		const panel = page.locator(".control-consent-panel");
		await browserExpect(panel).toContainText("Needs permission");
		await panel.getByRole("button", { name: "List targets" }).click();
		await expect.poll(() => page.evaluate(() => (window as any).targetRequests.length)).toBe(1);
		await page.evaluate(() => {
			const model = (window as any).controlModel;
			(window as any).controlModel = { ...model, pendingConsent: { ...model.pendingConsent, consentId: "consent-2" } };
		});
		await expect.poll(() => page.evaluate(() => (window as any).targetRequests[0]?.signal.aborted), { timeout: 6500 }).toBe(true);
		await resolveRequest(page, "targetRequests", 0, { seq: 2, candidates: [candidate], control: consentModel("consent-2") });
		await page.waitForTimeout(100);
		await browserExpect(panel.locator("input[name=control-target]")).toHaveCount(0);
		await browserExpect(panel.getByRole("button", { name: "Approve" })).toBeDisabled();

		await panel.getByRole("button", { name: "List targets" }).click();
		await expect.poll(() => page.evaluate(() => (window as any).targetRequests.length)).toBe(2);
		await resolveRequest(page, "targetRequests", 1, { seq: 3, candidates: [candidate], control: consentModel("consent-2") });
		await panel.locator("input[name=control-target]").check();
		await panel.getByRole("button", { name: "Approve" }).click();
		await expect.poll(() => page.evaluate(() => (window as any).commands)).toContainEqual(expect.objectContaining({
			type: "control.grant", threadId: "t1",
			payload: { consentId: "consent-2", target },
		}));
	});

	it("invalidates and aborts policy requests when the panel unmounts", async () => {
		const page = await open({ panel: "policy", holdPolicies: true });
		await expect.poll(() => page.evaluate(() => (window as any).policyRequests.length)).toBe(1);
		await page.evaluate(() => (window as any).unmountPanel());
		expect(await page.evaluate(() => (window as any).policyRequests[0]?.signal.aborted)).toBe(true);
		await resolveRequest(page, "policyRequests", 0, { revision: 1, rules: [".env"], explicit: true });
		await page.waitForTimeout(100);
		await browserExpect(page.locator(".afp")).toHaveCount(0);
	});

	it("saves a valid modal draft before switching policy scope", async () => {
		const page = await open({ panel: "policy" });
		await browserExpect(page.locator(".afp-editor textarea")).toHaveValue(".env");
		await page.locator(".afp-editor textarea").fill("new/**");
		await page.getByLabel("Rules scope").click();
		await page.getByRole("option", { name: "Alpha project" }).click();
		await browserExpect(page.getByText("Unsaved rule changes")).toBeVisible();
		await page.locator(".dialog-actions").getByRole("button", { name: "Save rules" }).click();
		await expect.poll(() => page.evaluate(() => (window as any).posts.filter((post: any) => post.method === "PUT"))).toContainEqual(expect.objectContaining({
			url: "/api/agent-file-policy", method: "PUT",
			body: { scope: "global", baseRevision: 1, rulesText: "new/**" },
		}));
		await browserExpect(page.locator(".afp-editor textarea")).toHaveValue("alpha/**");
		expect(await page.evaluate(() => (window as any).posts.filter((post: any) => post.method === "PUT"))).toHaveLength(1);
	});

	it("keeps invalid modal drafts from saving or switching scope", async () => {
		const page = await open({ panel: "policy" });
		await browserExpect(page.locator(".afp-editor textarea")).toHaveValue(".env");
		await page.locator(".afp-editor textarea").fill("..");
		await page.getByLabel("Rules scope").click();
		await page.getByRole("option", { name: "Alpha project" }).click();
		await browserExpect(page.getByText("Unsaved rule changes")).toBeVisible();
		await page.locator(".dialog-actions").getByRole("button", { name: "Save rules" }).click();
		await browserExpect(page.getByText("Unsaved rule changes")).toBeVisible();
		await browserExpect(page.locator(".afp-errors li").first()).toContainText("Line 1");
		expect(await page.evaluate(() => (window as any).posts.filter((post: any) => post.method === "PUT"))).toEqual([]);
		await browserExpect(page.locator(".afp-editor textarea")).toHaveValue("..");
	});
});
