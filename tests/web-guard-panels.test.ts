import { describe, expect, it } from "vitest";
import { basename } from "node:path";
import { expect as browserExpect, type Page } from "@playwright/test";
import { bundledBrowserFixture } from "./fixtures/bundled-browser.ts";

// Exercises the real components in a browser DOM; only the two API boundary
// modules are substituted (same convention as credential-entry-ime and
// files-read-commit-owner fixtures).
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ControlConsentPanel} from './apps/web/src/ControlConsentPanel';
import {OperationProjectTrust} from './apps/web/src/OperationProjectTrust';
window.commands=[];window.decisions=[];window.revocations=[];window.fetchUrls=[];window.readiness=null;
window.fetch = async (url)=>{window.fetchUrls.push(String(url));return {ok:true,status:200,json:async()=>window.controlResponse};};
function App(){return <>
 <OperationProjectTrust operation={window.operation} owner={window.owner} ownerKey="k1" onReady={v=>{window.readiness=v;}}/>
 <ControlConsentPanel threadId="t1"/>
</>;}
createRoot(document.getElementById('root')).render(<App/>);
`;

const apiStub = `
export function authenticated(fn){return fn();}
export const csrfToken='synthetic';
export async function read(response){return response.json();}
export async function command(type,payload,threadId){window.commands.push({type,payload,threadId});return {result:{control:window.controlModel}};}
export function getJson(url,signal){return authenticated(()=>fetch(url,{credentials:'same-origin',cache:'no-store',...(signal?{signal}:{})})).then(read);}
export function postJson(url,body={},signal){return authenticated(()=>fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(body),...(signal?{signal}:{})})).then(read);}
export function mutateJson(method,url,body={},signal){return authenticated(()=>fetch(url,{method,credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(body),...(signal?{signal}:{})})).then(read);}
export class ApiError extends Error{constructor(code,message){super(message);this.code=code;}}
`;
const trustApiStub = `
export const getOperationProjectTrust=async()=>window.trustView;
export const getOperationProjectTrustStatus=async()=>window.trustStatus;
export const decideOperationProjectTrust=async(args)=>{window.decisions.push(args);return {};};
export const revokeOperationProjectTrust=async(args)=>{window.revocations.push(args);return {};};
`;

const controlOwner = { threadId: "t1", runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null };
const controlTarget = { kind: "BROWSER_TAB", creationIdentity: "tab-1", sessionIdentity: "nav-1", origin: "https://example.test" };
const controlModel = (overrides: Record<string, unknown> = {}) => ({
	state: "unavailable", liveControlActive: false,
	modes: [
		{ mode: "FRESH_VERIFICATION_BROWSER", available: false, reason: "No driver" },
		{ mode: "CONSENTED_EXISTING_TAB", available: false, reason: "No driver" },
	],
	permissions: { observe: false, interact: false }, expiryMs: null, activeGrant: null, pendingConsent: null,
	stopAvailable: false, reason: "No approved driver", ...overrides,
});
const pendingConsent = {
	consentId: "consent-1", owner: controlOwner, mode: "CONSENTED_EXISTING_TAB", requestedObserve: true,
	requestedOperations: ["CLICK", "TYPE"], allowedOrigins: ["https://example.test"], state: "PENDING", reason: null,
	createdAtMs: 1, resolvedAtMs: null,
};
const activeGrant = {
	grantId: "grant-1", owner: controlOwner, deviceIdentity: { deviceId: "device-1", sessionId: "session-1" },
	mode: "FRESH_VERIFICATION_BROWSER", target: controlTarget, capturePermission: true,
	permittedOperations: ["CLICK"], allowedOrigins: ["https://example.test"], issuedAtMs: 1, expiresAtMs: 600001,
	revocationGeneration: 0,
};
const unavailableMode = controlModel();
const consentModel = controlModel({ state: "consent", pendingConsent, reason: null });
const activeModel = controlModel({ state: "active", liveControlActive: true, expiryMs: 45_000, activeGrant, stopAvailable: true, reason: null });
const trustView = (decision: string, enabled = true) => ({
	enabled, reviewId: "rv-1", expiresAt: "2100-01-01T00:00:00.000Z",
	current: { trustId: "trust-1", revision: 5, decision },
	owner: { threadId: "t1", runId: "run-1", epoch: 1, accountBinding: null, projectId: null, workspaceId: null },
	root: { canonicalPath: "/project", identity: { dev: 1, ino: 2 } },
	execution: { label: "Unrestricted host", executable: { path: "/bin/tool", sha256: "a".repeat(64) }, cwd: "/project", argv: ["tool"] },
	approvedDigests: [{ kind: "config", path: "/project/tool.json", sha256: "b".repeat(64) }],
	requestedScope: { read: true, write: true, network: "none" },
});

describe("web guard panels", () => {
	const browserFixture = bundledBrowserFixture(fixture, {
		plugins: [{
			name: "stub-api-boundaries",
			setup(plugin) {
				plugin.onResolve({ filter: /^\.\/api$/ }, (args) =>
					basename(args.importer) === "ControlConsentPanel.tsx" ? { path: "api", namespace: "stub" } : undefined);
				plugin.onResolve({ filter: /^\.\/operation-project-trust-api$/ }, (args) =>
					basename(args.importer) === "OperationProjectTrust.tsx" ? { path: "trust-api", namespace: "stub" } : undefined);
				plugin.onLoad({ filter: /^api$/, namespace: "stub" }, () => ({ loader: "ts", contents: apiStub }));
				plugin.onLoad({ filter: /^trust-api$/, namespace: "stub" }, () => ({ loader: "ts", contents: trustApiStub }));
			},
		}],
	});
	const render = async (seed: Record<string, unknown>): Promise<Page> => {
		const page = await browserFixture.open({
			beforeScript: page => page.evaluate(
				(values) => Object.assign(window, {
					operation: { threadId: "t1", id: "op-1", revision: 3, status: "running" },
					owner: undefined,
				}, values),
				seed,
			),
		});
		return page;
	};

	it("consent: stays silent while control is unavailable without pending consent", async () => {
		const page = await render({ controlResponse: { seq: 1, control: { ...unavailableMode, pendingConsent: null } }, controlModel: null, trustView: trustView("required", false) });
		await expect.poll(() => page.evaluate(() => (window as any).fetchUrls.length)).toBeGreaterThan(0);
		await browserExpect(page.locator(".control-consent-panel")).toHaveCount(0);
	});
	it("consent: unavailable with pending consent lists per-mode reasons and disables Stop", async () => {
		const page = await render({ controlResponse: { seq: 1, control: { ...unavailableMode, pendingConsent: consentModel.pendingConsent } }, controlModel: null, trustView: trustView("required", false) });
		const panel = page.locator(".control-consent-panel");
		await browserExpect(panel).toContainText("Unavailable");
		await browserExpect(panel).toContainText("A new, empty browser: not available (No driver)");
		await browserExpect(panel.getByRole("button", { name: "Stop" })).toBeDisabled();
	});
	it("consent: pending consent names mode, observe/interact and origins; nothing to stop yet", async () => {
		const page = await render({ controlResponse: { seq: 1, control: consentModel }, controlModel: null, trustView: trustView("required", false) });
		const panel = page.locator(".control-consent-panel");
		await browserExpect(panel).toContainText("Needs you");
		await browserExpect(panel).toContainText("a tab you have open");
		await browserExpect(panel).toContainText("It may: see the screen, click, type");
		await browserExpect(panel).toContainText("Where: https://example.test");
		// Consent state has no active control, so there is nothing to stop: the
		// surface offers Approve (disabled until an explicit target is chosen,
		// S02) and Decline instead of a Stop button.
		expect(await panel.getByRole("button", { name: "Stop" }).count()).toBe(0);
		await browserExpect(panel.getByRole("button", { name: "Approve" })).toBeDisabled();
		await browserExpect(panel.getByRole("button", { name: "Decline" })).toBeEnabled();
	});
	it.each([
		["a request without a list of sites", { ...consentModel, pendingConsent: { ...pendingConsent, allowedOrigins: [] } }, "Where: any website"],
		["a grant without a list of sites", { ...activeModel, activeGrant: { ...activeGrant, allowedOrigins: [] } }, "Where: any website"],
		["a request for a desktop app", { ...consentModel, pendingConsent: { ...pendingConsent, mode: "SELECTED_DESKTOP_APPLICATION", allowedOrigins: [] } }, "Where: only what you choose here"],
	])("consent: %s never claims a limit that is not there", async (_name, control, where) => {
		const page = await render({ controlResponse: { seq: 1, control }, controlModel: null, trustView: trustView("required", false) });
		await browserExpect(page.locator(".control-consent-panel")).toContainText(where);
	});
	it("consent: an active grant shows the controlled target and Stop sends control.stop", async () => {
		const page = await render({ controlResponse: { seq: 1, control: activeModel }, controlModel: activeModel, trustView: trustView("required", false) });
		const panel = page.locator(".control-consent-panel");
		await browserExpect(panel).toContainText("The agent can use a new, empty browser");
		await browserExpect(panel).toContainText("It may: see the screen, click");
		await panel.getByRole("button", { name: "Stop" }).click();
		await expect.poll(() => page.evaluate(() => (window as any).commands)).toEqual([{ type: "control.stop", payload: {}, threadId: "t1" }]);
	});

	it("project trust: a disabled review renders nothing", async () => {
		const page = await render({ controlResponse: { seq: 1, control: { ...unavailableMode, pendingConsent: null } }, trustView: trustView("required", false) });
		await expect.poll(() => page.evaluate(() => (window as any).readiness?.key)).toBe("k1");
		await browserExpect(page.locator(".project-trust-summary")).toHaveCount(0);
	});
	it("project trust: a required review shows the label and enables approval only after the host checkbox", async () => {
		const page = await render({ controlResponse: { seq: 1, control: { ...unavailableMode, pendingConsent: null } }, trustView: trustView("required") });
		const panel = page.locator(".project-trust-summary");
		await browserExpect(panel).toContainText("Your trust is needed");
		await browserExpect(page.getByRole("button", { name: "Take trust back" })).toHaveCount(0);
		await panel.getByRole("button", { name: "Check files" }).click();
		const dialog = page.locator(".project-trust-dialog");
		const trust = dialog.getByRole("button", { name: "Trust these files" });
		await browserExpect(trust).toBeDisabled();
		await dialog.getByRole("checkbox").check();
		await browserExpect(trust).toBeEnabled();
		await trust.click();
		await expect.poll(() => page.evaluate(() => (window as any).decisions)).toEqual([{
			threadId: "t1", operationId: "op-1", operationRevision: 3,
			reviewId: "rv-1", expectedTrustRevision: 5, decision: "trusted", executionMode: "TRUSTED_HOST",
		}]);
	});
	it("project trust: a trusted decision offers revoke with the recorded trust identity", async () => {
		const page = await render({ controlResponse: { seq: 1, control: { ...unavailableMode, pendingConsent: null } }, trustView: trustView("trusted") });
		const panel = page.locator(".project-trust-summary");
		await browserExpect(panel).toContainText("You trust these files");
		await expect.poll(() => page.evaluate(() => (window as any).readiness)).toEqual({ key: "k1", allowed: true });
		await panel.getByRole("button", { name: "Take trust back" }).click();
		await expect.poll(() => page.evaluate(() => (window as any).revocations)).toEqual([{
			threadId: "t1", operationId: "op-1", operationRevision: 3,
			trustId: "trust-1", expectedTrustRevision: 5,
		}]);
	});
});
