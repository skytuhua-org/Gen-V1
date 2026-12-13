import { describe, expect, it } from "vitest";
import { basename } from "node:path";
import { expect as browserExpect, type Page } from "@playwright/test";
import { bundledBrowserFixture } from "./fixtures/bundled-browser.ts";

// Renders the real PairedDevicesPanel in a browser DOM with only the ./api
// boundary stubbed — same convention as web-guard-panels.test.ts (#1360).
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {PairedDevicesPanel} from './apps/web/src/PairedDevicesPanel';
window.posts=[];window.fetches=[];
window.fetch = async (url,init)=>{const record={url:String(url),method:(init&&init.method)||'GET',body:init&&init.body?JSON.parse(init.body):undefined};(record.method==='GET'?window.fetches:window.posts).push(record);return {ok:true,status:200,json:async()=>String(url)==='/api/devices'?window.surface:(window.postResponse??{})};};
createRoot(document.getElementById('root')).render(<PairedDevicesPanel/>);
`;
const apiStub = `
export function authenticated(fn){return fn();}
export const csrfToken='synthetic';
export async function read(response){return response.json();}
export function getJson(url,signal){return authenticated(()=>fetch(url,{credentials:'same-origin',cache:'no-store',...(signal?{signal}:{})})).then(read);}
export function postJson(url,body={},signal){return authenticated(()=>fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(body),...(signal?{signal}:{})})).then(read);}
export function mutateJson(method,url,body={},signal){return authenticated(()=>fetch(url,{method,credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(body),...(signal?{signal}:{})})).then(read);}
export class ApiError extends Error{constructor(code,message){super(message);this.code=code;}}
`;

const emptySurface = { devices: [], pending: [], readOnly: true, submitInputAvailable: false };
const device = { grantId: 'g-1', deviceId: 'dev-9', label: 'Test laptop', fingerprint: 'fp-123', scopes: ['VIEW_TASKS'], approvedProjects: ['personal'], issuedAt: '2026-11-01T00:00:00.000Z', expiresAt: null, revokedAt: null, lastSeenAt: null, grantGeneration: 1, state: 'active' };
const revokedDevice = { ...device, grantId: 'g-2', label: 'Old tablet', state: 'revoked', revokedAt: '2026-11-10T00:00:00.000Z' };
const pendingEvidence = { pairingId: 'pair-1', deviceIdentity: { deviceId: 'dev-7', label: 'Phone', fingerprint: 'fp-777' }, requestedScopes: ['VIEW_TASKS', 'VIEW_EVIDENCE'], requestedProjects: ['personal'], claimedAt: null, expiresAt: '2100-01-01T00:00:00.000Z' };
const pendingTasks = { pairingId: 'pair-2', deviceIdentity: { deviceId: 'dev-8', label: 'Watch', fingerprint: null }, requestedScopes: ['VIEW_TASKS'], requestedProjects: [], claimedAt: null, expiresAt: '2100-01-01T00:00:00.000Z' };
const pendingInput = { pairingId: 'pair-3', deviceIdentity: { deviceId: 'dev-10', label: 'Tablet', fingerprint: 'fp-10' }, requestedScopes: ['VIEW_TASKS', 'SUBMIT_INPUT'], requestedProjects: ['personal'], claimedAt: null, expiresAt: '2100-01-01T00:00:00.000Z' };

describe("paired devices panel", () => {
	const browserFixture = bundledBrowserFixture(fixture, {
		plugins: [{
			name: "stub-api-boundary",
			setup(plugin) {
				plugin.onResolve({ filter: /^\.\/api$/ }, (args) =>
					basename(args.importer) === "PairedDevicesPanel.tsx" ? { path: "api", namespace: "stub" } : undefined);
				plugin.onLoad({ filter: /^api$/, namespace: "stub" }, () => ({ loader: "ts", contents: apiStub }));
			},
		}],
	});
	const render = async (seed: Record<string, unknown>): Promise<Page> => {
		const page = await browserFixture.open({
			beforeScript: page => page.evaluate((values) => Object.assign(window, { surface: { devices: [], pending: [], readOnly: true, submitInputAvailable: false }, postResponse: undefined }, values), seed),
		});
		await browserExpect(page.locator(".paired-devices")).toBeVisible();
		return page;
	};
	const posts = (page: Page) => page.evaluate(() => (window as unknown as { posts: { url: string; method: string; body?: unknown }[] }).posts);

	it("renders the empty state and never offers mutation controls", async () => {
		const page = await render({});
		await browserExpect(page.getByText("No paired devices.")).toBeVisible();
		await browserExpect(page.getByRole("button", { name: "Pair a device" })).toBeEnabled();
	});

	it("renders active and revoked devices with read-only copy; revoke only for active", async () => {
		const page = await render({ surface: { ...emptySurface, devices: [device, revokedDevice] } });
		await browserExpect(page.getByText("Test laptop")).toBeVisible();
		await browserExpect(page.getByText("Fingerprint: fp-123").first()).toBeVisible();
		await browserExpect(page.getByText("Old tablet (revoked)")).toBeVisible();
		expect(await page.getByRole("button", { name: "Revoke" }).count()).toBe(1);
		await page.getByRole("button", { name: "Revoke" }).click();
		await expect.poll(() => posts(page)).toContainEqual(expect.objectContaining({ url: "/api/devices/g-1/revoke", method: "POST" }));
	});

	it("gates evidence approval on the explicit consent checkbox", async () => {
		const page = await render({ surface: { ...emptySurface, pending: [pendingEvidence] } });
		const approve = page.getByRole("button", { name: "Approve read-only access" });
		await browserExpect(approve).toBeDisabled();
		await page.getByLabel("Explicitly consent to evidence read access").check();
		await browserExpect(approve).toBeEnabled();
		await approve.click();
		await expect.poll(() => posts(page)).toContainEqual(expect.objectContaining({
			url: "/api/device-pairing/pair-1/confirm", method: "POST",
			body: { scopes: ["VIEW_TASKS", "VIEW_EVIDENCE"], projects: ["personal"], evidenceConsent: true },
		}));
	});

	it("approves a tasks-only request without the evidence checkbox and denies on demand", async () => {
		const page = await render({ surface: { ...emptySurface, pending: [pendingTasks] } });
		expect(await page.getByLabel("Explicitly consent to evidence read access").count()).toBe(0);
		await page.getByRole("button", { name: "Approve read-only access" }).click();
		await expect.poll(() => posts(page)).toContainEqual(expect.objectContaining({
			url: "/api/device-pairing/pair-2/confirm", method: "POST",
			body: { scopes: ["VIEW_TASKS"], projects: [] },
		}));
		await page.close();
		const denyPage = await render({ surface: { ...emptySurface, pending: [pendingTasks] } });
		await denyPage.getByRole("button", { name: "Deny" }).click();
		await expect.poll(() => posts(denyPage)).toContainEqual(expect.objectContaining({ url: "/api/device-pairing/pair-2/deny", method: "POST" }));
	});

	it("keeps submit-input approval disabled without host proof and enables only an exact explicit grant", async () => {
		const closed = await render({ surface: { ...emptySurface, pending: [pendingInput] } });
		await browserExpect(closed.getByText("Remote input is unavailable; approval fails closed")).toBeVisible();
		await browserExpect(closed.getByRole("button", { name: "Approve requested access" })).toBeDisabled();
		await closed.close();

		const open = await render({ surface: { ...emptySurface, submitInputAvailable: true, pending: [pendingInput] } });
		await browserExpect(open.getByText("Includes explicit remote input submission; exact operation approval only")).toBeVisible();
		await open.getByRole("button", { name: "Approve requested access" }).click();
		await expect.poll(() => posts(open)).toContainEqual(expect.objectContaining({
			url: "/api/device-pairing/pair-3/confirm", method: "POST",
			body: { scopes: ["VIEW_TASKS", "SUBMIT_INPUT"], projects: ["personal"] },
		}));
	});

	it("rejects malformed surface evidence before rendering device authority", async () => {
		const page = await render({ surface: { ...emptySurface, devices: [{ ...device, scopes: ["CONTROL_HOST"] }] } });
		await browserExpect(page.getByText("The paired devices response is invalid.")).toBeVisible();
		await browserExpect(page.getByText("Test laptop")).toHaveCount(0);
	});

	it("rejects a malformed pairing challenge before displaying it", async () => {
		const page = await render({ postResponse: { pairingId: "pair-9", challenge: "short", expiresAt: "2100-01-01T00:00:00.000Z" } });
		await page.getByRole("button", { name: "Pair a device" }).click();
		await browserExpect(page.getByText("The pairing challenge response is invalid.")).toBeVisible();
		await browserExpect(page.locator("[data-challenge]")).toHaveCount(0);
	});

	it("issues a pairing challenge and shows the one-time code", async () => {
		const page = await render({ postResponse: { pairingId: "pair-9", challenge: "a".repeat(64), expiresAt: "2100-01-01T00:00:00.000Z" } });
		await page.getByRole("button", { name: "Pair a device" }).click();
		await expect.poll(() => posts(page)).toContainEqual(expect.objectContaining({ url: "/api/device-pairing/challenges", method: "POST" }));
		await browserExpect(page.locator("[data-challenge]")).toHaveText("a".repeat(64));
	});

	it("clears per-pairing evidence consent when a pending device is denied and keeps consents isolated", async () => {
		const secondEvidence = { ...pendingEvidence, pairingId: "pair-1b", deviceIdentity: { deviceId: "dev-7b", label: "Second Phone", fingerprint: "fp-888" } };
		const page = await render({ surface: { ...emptySurface, pending: [pendingEvidence, secondEvidence] } });
		const firstRow = page.locator('[data-pairing-id="pair-1"]');
		const secondRow = page.locator('[data-pairing-id="pair-1b"]');
		await firstRow.getByRole("checkbox").check();
		await browserExpect(firstRow.getByRole("checkbox")).toBeChecked();
		await browserExpect(secondRow.getByRole("checkbox")).not.toBeChecked();
		await firstRow.getByRole("button", { name: "Deny" }).click();
		await expect.poll(() => posts(page)).toContainEqual(expect.objectContaining({ url: "/api/device-pairing/pair-1/deny", method: "POST" }));
		await browserExpect(firstRow.getByRole("checkbox")).not.toBeChecked();
		await browserExpect(secondRow.getByRole("checkbox")).not.toBeChecked();
	});
});
