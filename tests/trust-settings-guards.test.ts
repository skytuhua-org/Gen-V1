import { describe, expect, it } from "vitest";
import { basename } from "node:path";
import { expect as browserExpect, type Page } from "@playwright/test";
import { bundledBrowserFixture } from "./fixtures/bundled-browser.ts";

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

	it("closes the unsaved-changes modal and shows validation errors in the same scope when modal Save rules has invalid patterns", async () => {
		const page: Page = await afpBrowser.open();
		const editor = page.locator('[data-setting-id="agent-file-deny-rules"]');
		await browserExpect(editor).toHaveValue(".env");

		// Enter an invalid deny rule (negation / invalid syntax) and switch scope to open the unsaved modal.
		await editor.fill("!not-allowed");
		await page.getByRole("combobox", { name: "Rules scope" }).click();
		await page.getByRole("option", { name: "Project A" }).click();
		await browserExpect(page.getByRole("dialog", { name: "Unsaved rule changes" })).toBeVisible();

		await page.getByRole("dialog").getByRole("button", { name: "Save rules" }).click();
		await browserExpect(page.getByRole("dialog", { name: "Unsaved rule changes" })).toHaveCount(0);
		await browserExpect(page.locator("#afp-errors")).toBeVisible();
		await browserExpect(editor).toHaveValue("!not-allowed");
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
		await browserExpect(page.locator(".afp .error-text")).toHaveText("Project policy unavailable.");
	});
});
