import { describe, expect, it } from "vitest";
import { basename } from "node:path";
import { expect as browserExpect, type Page } from "@playwright/test";
import { bundledBrowserFixture } from "./fixtures/bundled-browser.ts";

const appearanceFixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {AppearanceSettings} from './apps/web/src/AppearanceSettings';
import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
window.saves=[];window.leaveGuard=null;
function App(){
  return <AppearanceSettings
    preferences={DEFAULT_PREFERENCES}
    theme="dark"
    busy={false}
    save={async (patch, theme) => { window.saves.push({patch, theme}); return true; }}
    registerLeaveGuard={(guard) => { window.leaveGuard = guard; }}
  />;
}
createRoot(document.getElementById('root')).render(<App/>);
`;

const afpFixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {AgentFileProtection} from './apps/web/src/AgentFileProtection';
window.puts=[];window.gets=[];
window.fetch = async (url, init) => {
  const method = (init && init.method) || 'GET';
  const target = String(url);
  if (method === 'PUT') {
    window.puts.push({url: target, body: JSON.parse(init.body)});
    return { ok: true, status: 200, json: async () => ({ scope: 'global', revision: 2 }) };
  }
  window.gets.push(target);
  if (window.failScope && target.includes('scope=' + encodeURIComponent(window.failScope))) {
    throw new Error('Project policy unavailable.');
  }
  return { ok: true, status: 200, json: async () => ({ revision: 1, rules: ['.env'], explicit: true }) };
};
createRoot(document.getElementById('root')).render(
  <AgentFileProtection projects={[{id: 'proj-a', label: 'Project A'}]} busy={false} />
);
`;

const apiStub = `
export function authenticated(fn){return fn();}
export const csrfToken='synthetic';
export async function read(response){return response.json();}
export function getJson(url,signal){return authenticated(()=>fetch(url,{credentials:'same-origin',cache:'no-store',...(signal?{signal}:{})})).then(read);}
export function postJson(url,body={},signal){return authenticated(()=>fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(body),...(signal?{signal}:{})})).then(read);}
export class ApiError extends Error{constructor(code,message){super(message);this.code=code;}}
`;

describe("trust settings UI guards (#3782 T05)", () => {
	const appearanceBrowser = bundledBrowserFixture(appearanceFixture);
	const afpBrowser = bundledBrowserFixture(afpFixture, {
		plugins: [{
			name: "stub-api-boundary",
			setup(plugin) {
				plugin.onResolve({ filter: /^\.\/api$/ }, (args) =>
					basename(args.importer) === "AgentFileProtection.tsx" ? { path: "api", namespace: "stub" } : undefined);
				plugin.onLoad({ filter: /^api$/, namespace: "stub" }, () => ({ loader: "ts", contents: apiStub }));
			},
		}],
	});

	it("disables Apply and Preview and blocks leave-guard apply when a font size is invalid", async () => {
		const page: Page = await appearanceBrowser.open();
		const applyBtn = page.locator('[data-setting-id="appearance-apply"]');
		const previewBtn = page.locator('[data-setting-id="appearance-preview"]');
		const uiSizeInput = page.getByLabel("UI size");

		// Clean initial state: Apply disabled.
		await browserExpect(applyBtn).toBeDisabled();

		// Invalid size alone must NOT enable Apply (regression for inverted !dirty && !invalidSize predicate).
		await uiSizeInput.fill("99");
		await browserExpect(page.getByText("Enter a whole number from 13 to 16.")).toBeVisible();
		await browserExpect(applyBtn).toBeDisabled();
		await browserExpect(previewBtn).toBeDisabled();

		// Make another field dirty while size is still invalid: Apply/Preview must remain disabled and leave-guard apply must refuse.
		await page.getByRole("switch", { name: "Code line wrap" }).click();
		await browserExpect(applyBtn).toBeDisabled();
		await browserExpect(previewBtn).toBeDisabled();
		const guardResult = await page.evaluate(() => (window as unknown as { leaveGuard: { apply: () => Promise<boolean> } }).leaveGuard.apply());
		expect(guardResult).toBe(false);
		expect(await page.evaluate(() => (window as unknown as { saves: unknown[] }).saves)).toEqual([]);

		// Fix size to a valid value: Apply becomes enabled and saves.
		await uiSizeInput.fill("15");
		await browserExpect(applyBtn).toBeEnabled();
		await applyBtn.click();
		await expect.poll(() => page.evaluate(() => (window as unknown as { saves: unknown[] }).saves.length)).toBe(1);
	});

	it("keeps the unsaved-changes modal open and shows validation errors when modal Save rules has invalid patterns", async () => {
		const page: Page = await afpBrowser.open();
		const editor = page.locator('[data-setting-id="agent-file-deny-rules"]');
		await browserExpect(editor).toHaveValue(".env");

		// Enter an invalid deny rule (negation / invalid syntax) and switch scope to open the unsaved modal.
		await editor.fill("!not-allowed");
		await page.getByRole("combobox", { name: "Rules scope" }).click();
		await page.getByRole("option", { name: "Project A" }).click();
		await browserExpect(page.getByRole("dialog", { name: "Unsaved rule changes" })).toBeVisible();

		await page.getByRole("dialog").getByRole("button", { name: "Save rules" }).click();
		await browserExpect(page.getByRole("dialog", { name: "Unsaved rule changes" })).toBeVisible();
		await browserExpect(page.locator("#afp-errors")).toBeVisible();
		expect(await page.evaluate(() => (window as unknown as { puts: unknown[] }).puts)).toEqual([]);
	});

	it("surfaces scope-open failures after modal Save rules succeeds instead of swallowing them", async () => {
		const page: Page = await afpBrowser.open({
			beforeScript: p => p.evaluate(() => { (window as unknown as { failScope: string }).failScope = "proj-a"; }),
		});
		const editor = page.locator('[data-setting-id="agent-file-deny-rules"]');
		await browserExpect(editor).toHaveValue(".env");

		await editor.fill(".env\nsecrets/**");
		await page.getByRole("combobox", { name: "Rules scope" }).click();
		await page.getByRole("option", { name: "Project A" }).click();
		await browserExpect(page.getByRole("dialog", { name: "Unsaved rule changes" })).toBeVisible();

		await page.getByRole("dialog").getByRole("button", { name: "Save rules" }).click();
		await expect.poll(() => page.evaluate(() => (window as unknown as { puts: unknown[] }).puts.length)).toBe(1);
		await browserExpect(page.locator(".afp-status")).toHaveText("Project policy unavailable.");
	});
});
