import { expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Frame, type Page } from "@playwright/test";
import {
	diagramDocumentSchema,
	type DiagramDocument,
	type VisualDocumentRecord,
} from "../plugins/personal-visuals/src/contracts";
import { resolve } from "node:path";

async function visualFixture(record?: VisualDocumentRecord, presentation?: { introDismissed: boolean }, fixtureWidth = 1100) {
	const root = process.cwd(),
		plugin = resolve(root, "plugins/personal-visuals");
	const shared = await build({
		stdin: {
			contents:
				"import * as React from 'react';import * as ReactDOMClient from 'react-dom/client';import * as JSXRuntime from 'react/jsx-runtime';globalThis.__PV_SHARED={React,ReactDOMClient,JSXRuntime};",
			resolveDir: root,
		},
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		define: { "process.env.NODE_ENV": '"production"' },
	});
	const frontend = await build({
		absWorkingDir: plugin,
		entryPoints: ["src/frontend.tsx"],
		outdir: "out",
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		jsx: "automatic",
		define: { "process.env.NODE_ENV": '"production"' },
		plugins: [
			{
				name: "shared-test-runtime",
				setup(builder) {
					builder.onResolve(
						{ filter: /^react(?:\/jsx-runtime)?$/ },
						(args) => ({
							path: resolve(
								plugin,
								args.path === "react" ? "src/react.ts" : "src/jsx-runtime.ts",
							),
						}),
					);
				},
			},
		],
	});
	const javascript = frontend.outputFiles.find((file) =>
			file.path.endsWith(".js"),
		)!.text,
		css = frontend.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
	const bridge = `window.__PV_STATE={revision:0,document:null,draft:null,...${JSON.stringify(record ?? {})},calls:[],attempts:[],receipts:{}};window.__PV_PRESENTATION=${JSON.stringify(presentation ?? null)};window.GenPluginUI={...window.__PV_SHARED,registerPlugin:(manifest,registration)=>{window.__PV_REGISTRATION={manifest,registration};},registerEditorHandoff:(_id,guard)=>{window.__PV_FLUSH=guard;return()=>{};},pluginReady:()=>window.__PV_READY=true,pluginPresentation:()=>window.__PV_PRESENTATION??{introDismissed:false},onPluginPresentation:listener=>{(window.__PV_PRESENTATION_LISTENERS??=[]).push(listener);return()=>{};},pluginRequest:async(operation,input)=>{const state=window.__PV_STATE;if(operation==='presentation.set'){window.__PV_PRESENTATION={introDismissed:input.introDismissed===true};for(const listener of window.__PV_PRESENTATION_LISTENERS??[])listener(window.__PV_PRESENTATION);return null;}if(operation==='visual.document.read')return{documentId:'main',revision:state.revision,document:state.document,draft:state.draft,receipt:state.receipts[input.requestId]??null};if(operation!=='visual.document.write')throw Error('Unknown operation');state.attempts.push(input);await new Promise(resolve=>setTimeout(resolve,30));if(state.receipts[input.requestId])return state.receipts[input.requestId];if(input.baseRevision!==state.revision)throw Error('Revision conflict');state.calls.push(input);state.revision++;if(input.action==='draft')state.draft=input.draft;else{state.document=input.document;state.draft=null;}const receipt={documentId:'main',revision:state.revision,requestId:input.requestId};state.receipts[input.requestId]=receipt;if(input.action==='commit'&&window.__PV_FAIL_COMMIT){window.__PV_FAIL_COMMIT=false;throw Error('Synthetic lost commit response');}return receipt;}};`;
	const script = (value: string) => value.replace(/<\/script/gi, "<\\/script"),
		child = `<!doctype html><html><head><meta charset="utf-8"><meta name="gen-plugin-id" content="personal-visuals"><style>${css}</style></head><body><div id="root"></div><script>${script(shared.outputFiles[0].text)}</script><script>${script(bridge)}</script><script>${script(javascript)}</script></body></html>`;
	const attribute = (value: string) =>
		script(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;");
	let html = `<!doctype html><html><body style="margin:0"><iframe title="Personal Visuals fixture" sandbox="allow-scripts" style="width:${fixtureWidth}px;height:760px;border:0" srcdoc="${child.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe></body></html>`;
	const channel =
		process.env.GEN_TEST_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined;
	const browser = await chromium.launch({
			headless: true,
			...(channel ? { channel } : {}),
		}),
		context = await browser.newContext({
			viewport: { width: 1150, height: 800 },
		}),
		page = await context.newPage(),
		errors: string[] = [],
		unexpected: string[] = [];
	page.on("pageerror", (cause) => errors.push(cause.message));
	await page.route("**/*", (route) => {
		if (route.request().url() === "http://127.0.0.1/personal-visuals-test")
			return route.fulfill({
				contentType: "text/html; charset=utf-8",
				body: html,
			});
		unexpected.push(route.request().url());
		return route.abort();
	});
	await page.goto("http://127.0.0.1/personal-visuals-test");
	const frame = page.frames().find((value) => value.parentFrame())!;
	await frame.waitForSelector(".pv-header h1");
	await frame.waitForFunction(() => Boolean(window.__PV_READY));
	return {
		page,
		frame,
		errors,
		unexpected,
		reload: async () => {
			const saved = await frame.evaluate(() => {
				const state = window.__PV_STATE;
				return {
					documentId: "main",
					revision: state.revision,
					document: state.document,
					draft: state.draft,
				};
			});
			html = html.replace(
				attribute(`...${JSON.stringify(record ?? {})},calls:`),
				attribute(`...${JSON.stringify(saved)},calls:`),
			);
			await page.reload();
			const recovered = page.frames().find((value) => value.parentFrame())!;
			await recovered.waitForFunction(() =>
				Boolean(window.__PV_READY),
			);
			return recovered;
		},
		close: async () => {
			await context.close();
			await browser.close();
		},
	};
}

it("announces recovery and preserves the local draft after a lost save response", async () => {
	const { frame, errors, close } = await visualFixture();
	try {
		await frame.getByRole("button", { name: "Edit", exact: true }).click();
		const input = frame.locator("#pv-json");
		const draft = (await input.inputValue()) + "\n";
		await input.fill(draft);
		await frame.evaluate(() => {
			window.__PV_FAIL_COMMIT = true;
		});
		await frame.getByRole("button", { name: "Save", exact: true }).click();
		const recover = frame.getByRole("button", { name: "Recover saved revision" });
		await recover.waitFor();
		const status = frame.getByRole("status");
		expect(await status.textContent()).toBe("Save unconfirmed");
		await recover.press("Enter");
		await recover.waitFor({ state: "hidden" });
		expect(await status.textContent()).toBe("Saved revision recovered. Your local draft is kept.");
		expect(await input.inputValue()).toBe(draft);
		expect(await frame.getByRole("alert").count()).toBe(0);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
});

it("keeps JSON typing focused through autosave and renders source labels as text inside an opaque frame", async () => {
	const { frame, errors, unexpected, close } = await visualFixture();
	try {
		expect(
			await frame.evaluate(() => {
				try {
					return Boolean(parent.document);
				} catch {
					return false;
				}
			}),
		).toBe(false);
		await frame.getByRole("button", { name: "Edit", exact: true }).click();
		const input = frame.locator("#pv-json");
		const diagram = JSON.parse(await input.inputValue());
		diagram.title = "Recovered visual document";
		diagram.nodes[0].label = '<img src="https://invalid.example/image">';
		const value = JSON.stringify(diagram, null, 2);
		await input.fill(value);
		await frame.waitForFunction(() =>
			Boolean(window.__PV_STATE.draft),
		);
		expect(
			await input.evaluate((element) => document.activeElement === element),
		).toBe(true);
		await frame
			.getByRole("button", { name: "Preview diagram", exact: true })
			.click();
		expect(await frame.locator(".pv-node").first().textContent()).toContain(
			'<img src="https://invalid.example/image">',
		);
		expect(await frame.locator("img").count()).toBe(0);
		diagram.title = "Saved after exact retry";
		await input.fill(JSON.stringify(diagram, null, 2));
		await frame.evaluate(() => {
			window.__PV_FAIL_COMMIT = true;
		});
		await frame.getByRole("button", { name: "Save", exact: true }).click();
		await frame
			.getByRole("button", { name: "Retry exact save", exact: true })
			.click();
		await frame.waitForFunction(
			() =>
				document.querySelector(".pv-header h1")?.textContent ===
				"Saved after exact retry",
			{},
			{ timeout: 3000 },
		);
		await frame.waitForFunction(() =>
			Boolean(window.__PV_STATE.document),
		);
		expect(
			await frame.evaluate(
				() => window.__PV_REGISTRATION.manifest.workspaces,
			),
		).toMatchObject([{ id: "visuals", title: "Visuals" }]);
		const currentDraft =
			'{"version":1,"title":"Export draft still being edited"';
		await input.fill(currentDraft);
		await frame.waitForFunction(
			(value) => window.__PV_STATE.draft === value,
			currentDraft,
		);
		await frame.evaluate(() => window.__PV_FLUSH());
		const writesBeforeExport = await frame.evaluate(
			() => window.__PV_STATE.calls.length,
		);
		await frame
			.getByRole("button", { name: "Export JSON", exact: true })
			.click();
		const exportDialog = frame.getByRole("dialog", {
			name: "Export JSON",
			exact: true,
		});
		await exportDialog.waitFor({ timeout: 3000 });
		const exported = exportDialog.getByRole("textbox", {
			name: "JSON to copy",
			exact: true,
		});
		expect(await exported.inputValue()).toBe(currentDraft);
		expect(
			await exported.evaluate(
				(element) => (element as HTMLTextAreaElement).readOnly,
			),
		).toBe(true);
		await exportDialog
			.getByRole("button", { name: "Select all", exact: true })
			.click();
		expect(
			await exported.evaluate((element) => {
				const input = element as HTMLTextAreaElement;
				return (
					input.selectionStart === 0 &&
					input.selectionEnd === input.value.length
				);
			}),
		).toBe(true);
		await exportDialog
			.getByRole("button", { name: "Close export", exact: true })
			.click();
		expect(await input.inputValue()).toBe(currentDraft);
		expect(
			await frame.evaluate(() => window.__PV_STATE.calls.length),
		).toBe(writesBeforeExport);
		expect(
			await frame.evaluate(() => window.__PV_STATE.document!.title),
		).toBe("Saved after exact retry");
		expect(unexpected).toEqual([]);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, process.platform === "win32" ? 60_000 : 15_000);

function nearLimitDocument(): DiagramDocument {
	const value: DiagramDocument = {
		version: 1,
		title: "Imported near limit",
		kind: "architecture",
		provenance: "provided",
		nodes: Array.from({ length: 128 }, (_, i) => ({
			id: `n${i}`,
			label: `Node ${i}`,
			kind: "component",
			sourceIds: [],
			description: "",
		})),
		edges: [],
		sources: [],
	};
	let remaining = 98_367 - Buffer.byteLength(JSON.stringify(value, null, 2));
	for (const node of value.nodes) {
		const count = Math.min(remaining, 4000);
		node.description = "x".repeat(count);
		remaining -= count;
	}
	expect(remaining).toBe(0);
	expect(Buffer.byteLength(JSON.stringify(value))).toBe(91_935);
	expect(Buffer.byteLength(JSON.stringify(value, null, 2))).toBe(98_367);
	return diagramDocumentSchema.parse(value);
}

async function importDocument(frame: Frame, document: DiagramDocument) {
	await frame.locator('input[type="file"]').setInputFiles({
		name: "diagram.json",
		mimeType: "application/json",
		buffer: Buffer.from(JSON.stringify(document)),
	});
}

async function snapshot(frame: Frame) {
	return frame.evaluate(() => ({
		title: document.querySelector(".pv-header h1")!.textContent,
		canvas: document.querySelector(".pv-canvas")!.outerHTML,
		text: (document.querySelector("#pv-json") as HTMLTextAreaElement).value,
		selected: [
			...document.querySelectorAll('.pv-node[aria-pressed="true"]'),
		].map((node) => node.getAttribute("title")),
		state: structuredClone(window.__PV_STATE),
	}));
}

async function exportDraft(frame: Frame) {
	await frame.getByRole("button", { name: "Export JSON", exact: true }).click();
	const value = await frame
		.getByRole("textbox", { name: "JSON to copy", exact: true })
		.inputValue();
	await frame
		.getByRole("button", { name: "Close export", exact: true })
		.click();
	return value;
}

async function worldView(frame: Frame) {
	return frame.evaluate(() => {
		const transform = (
			document.querySelector(".pv-world") as HTMLElement
		).style.transform;
		const match = transform.match(
			/translate\((-?\d+(?:\.\d+)?)px,\s*(-?\d+(?:\.\d+)?)px\) scale\(([^)]+)\)/,
		);
		if (!match) throw Error(`Unexpected world transform: ${transform}`);
		return {
			x: Number(match[1]),
			y: Number(match[2]),
			zoom: Number(match[3]),
			transform,
		};
	});
}

function wideDocument(): DiagramDocument {
	const nodes = Array.from({ length: 16 }, (_, index) => ({
		id: `wide-${index}`,
		label: `Wide ${index}`,
		kind: "service" as const,
		sourceIds: [],
	}));
	return diagramDocumentSchema.parse({
		version: 1,
		title: "Wide fit boundary diagram",
		kind: "architecture",
		provenance: "provided",
		nodes,
		edges: nodes.slice(1).map((node, index) => ({
			id: `wide-edge-${index}`,
			from: nodes[index].id,
			to: node.id,
			sourceIds: [],
		})),
		sources: [],
	});
}

function wideRecord(): VisualDocumentRecord {
	return {
		documentId: "main",
		revision: 1,
		document: wideDocument(),
		draft: null,
	};
}

async function setViewportWidth(
	page: Page,
	frame: Frame,
	width: number,
) {
	const viewport = frame.locator(".pv-canvas-viewport");
	for (let attempt = 0; attempt < 5; attempt++) {
		const current = await viewport.evaluate(
			(element) => element.getBoundingClientRect().width,
		);
		if (Math.abs(current - width) < 1) return;
		await page.locator("iframe").evaluate(
			(element, delta) => {
				element.style.width = `${element.getBoundingClientRect().width + delta}px`;
			},
			width - current,
		);
		await frame.evaluate(
			() =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
				),
		);
	}
	throw Error(`Could not size viewport to ${width}px`);
}

it("uses the narrow automatic fit floor while preserving manual zoom and desktop fit", async () => {
	const fixture = await visualFixture(wideRecord(), undefined, 360);
	const { frame, page } = fixture;
	try {
		await frame.waitForFunction(() =>
			(document.querySelector(".pv-world") as HTMLElement).style.transform.includes(
				"scale(0.6)",
			),
		);
		const initialZoom = (await worldView(frame)).zoom;
		expect(initialZoom).toBeCloseTo(0.6, 5);
		expect(
			await frame.locator(".pv-canvas-tools > span").nth(1).textContent(),
		).toBe("60%");
		const labelSize = await frame
			.locator(".pv-node strong")
			.first()
			.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
		expect(labelSize * initialZoom).toBeCloseTo(7.2, 5);
		await setViewportWidth(page, frame, 500);
		expect((await worldView(frame)).zoom).toBeCloseTo(0.6, 5);

		const zoomOut = frame.getByRole("button", {
			name: "Zoom out diagram",
			exact: true,
		});
		for (let index = 0; index < 4; index++) await zoomOut.click();
		expect((await worldView(frame)).zoom).toBeCloseTo(0.2, 5);
		expect(
			await frame.locator(".pv-canvas-tools > span").nth(1).textContent(),
		).toBe("20%");

		await frame.getByRole("button", { name: "Fit", exact: true }).click();
		await frame.waitForFunction(() =>
			(document.querySelector(".pv-world") as HTMLElement).style.transform.includes(
				"scale(0.6)",
			),
		);
		await setViewportWidth(page, frame, 700);
		await frame.waitForFunction(() =>
			(document.querySelector(".pv-world") as HTMLElement).style.transform.includes(
				"scale(0.2)",
			),
		);
		expect((await worldView(frame)).zoom).toBeCloseTo(0.2, 5);
		await setViewportWidth(page, frame, 699);
		await frame.waitForFunction(() =>
			(document.querySelector(".pv-world") as HTMLElement).style.transform.includes(
				"scale(0.6)",
			),
		);
		expect((await worldView(frame)).zoom).toBeCloseTo(0.6, 5);
		expect(fixture.errors).toEqual([]);
		expect(fixture.unexpected).toEqual([]);
	} finally {
		await fixture.close();
	}
}, 15000);

it("starts automatic fit at the narrow floor on a 500px first load", async () => {
	const fixture = await visualFixture(wideRecord(), undefined, 500);
	const { frame } = fixture;
	try {
		await frame.waitForFunction(() =>
			(document.querySelector(".pv-world") as HTMLElement).style.transform.includes(
				"scale(0.6)",
			),
		);
		expect((await worldView(frame)).zoom).toBeCloseTo(0.6, 5);
		expect(
			await frame.locator(".pv-canvas-tools > span").nth(1).textContent(),
		).toBe("60%");
		expect(fixture.errors).toEqual([]);
		expect(fixture.unexpected).toEqual([]);
	} finally {
		await fixture.close();
	}
}, 15000);

it("pans zooms and refits the diagram canvas from the keyboard", async () => {
	const fixture = await visualFixture();
	const { frame, page } = fixture;
	try {
		await page.emulateMedia({ reducedMotion: "reduce" });
		const viewport = frame.locator(".pv-canvas-viewport");
		await viewport.focus();
		const initial = await worldView(frame);
		await page.keyboard.press("ArrowRight");
		let current = await worldView(frame);
		expect(current.x).toBeCloseTo(initial.x - 40, 5);
		expect(await viewport.getAttribute("role")).toBe("group");
		expect(await viewport.getAttribute("aria-label")).toBe(
			"Diagram canvas. Arrow keys pan. Press 0 to fit.",
		);
		expect(
			await frame.evaluate(() => {
				const canvas = document.querySelector(".pv-canvas-viewport")!,
					node = document.querySelector(".pv-node")!;
				return Boolean(
					canvas.compareDocumentPosition(node) &
						Node.DOCUMENT_POSITION_FOLLOWING,
				);
			}),
		).toBe(true);
		await page.keyboard.press("Shift+ArrowRight");
		current = await worldView(frame);
		expect(current.x).toBeCloseTo(initial.x - 160, 5);
		await page.keyboard.press("ArrowDown");
		current = await worldView(frame);
		expect(current.y).toBeCloseTo(initial.y - 40, 5);
		await page.keyboard.press("Shift+Equal");
		current = await worldView(frame);
		expect(current.zoom).toBeCloseTo(initial.zoom + 0.1, 5);
		await page.keyboard.press("-");
		current = await worldView(frame);
		expect(current.zoom).toBeCloseTo(initial.zoom, 5);
		await page.keyboard.press("Home");
		current = await worldView(frame);
		expect(current.transform).toBe(initial.transform);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("0");
		current = await worldView(frame);
		expect(current.transform).toBe(initial.transform);

		const secondNode = frame.locator(".pv-node").nth(1);
		await secondNode.focus();
		const beforeNodeKeys = await worldView(frame);
		await page.keyboard.press("ArrowRight");
		expect((await worldView(frame)).transform).toBe(beforeNodeKeys.transform);
		await page.keyboard.press("Enter");
		expect(await secondNode.getAttribute("aria-pressed")).toBe("true");

		await viewport.focus();
		await page.keyboard.press("ArrowRight");
		const beforeDrag = await worldView(frame),
			bounds = await viewport.boundingBox();
		expect(bounds).not.toBeNull();
		await page.mouse.move(bounds!.x + 320, bounds!.y + 180);
		await page.mouse.down();
		await page.mouse.move(bounds!.x + 345, bounds!.y + 190);
		await page.mouse.up();
		current = await worldView(frame);
		expect(current.x).toBeCloseTo(beforeDrag.x + 25, 5);
		expect(current.y).toBeCloseTo(beforeDrag.y + 10, 5);

		await page.locator("iframe").evaluate((element) => {
			(element as HTMLIFrameElement).style.width = "360px";
		});
		await frame.waitForFunction(
			() =>
				getComputedStyle(document.querySelector(".pv-canvas-keys")!).display ===
				"none",
		);
		await viewport.focus();
		const narrow = await worldView(frame);
		await page.keyboard.press("ArrowRight");
		expect((await worldView(frame)).x).toBeCloseTo(narrow.x - 40, 5);
		expect(fixture.errors).toEqual([]);
		expect(fixture.unexpected).toEqual([]);
	} finally {
		await fixture.close();
	}
}, 15000);

it("oversized formatted import retains every previous state owner", async () => {
	const fixture = await visualFixture();
	const { frame } = fixture;
	try {
		await frame.getByRole("button", { name: "Edit", exact: true }).click();
		await frame.locator(".pv-node").nth(1).click();
		await frame.getByRole("button", { name: "Save", exact: true }).click();
		await frame.waitForFunction(() =>
			Boolean(window.__PV_STATE.document),
		);
		const before = await snapshot(frame);
		await importDocument(frame, nearLimitDocument());
		await frame.getByRole("alert").waitFor();
		expect(await snapshot(frame)).toEqual(before);
		expect(await frame.getByRole("alert").textContent()).toContain(
			"The draft exceeds the 96 KiB limit.",
		);
		expect(await frame.getByRole("dialog").count()).toBe(0);
		expect(await exportDraft(frame)).toBe(before.text);
		await frame.waitForTimeout(350);
		await frame.evaluate(() => window.__PV_FLUSH());
		expect(await snapshot(frame)).toEqual(before);
		expect(fixture.errors).toEqual([]);
		expect(fixture.unexpected).toEqual([]);
	} finally {
		await fixture.close();
	}
});

it("traps replacement confirmation focus and restores the correct owner", async () => {
	const fixture = await visualFixture();
	const { frame, page } = fixture;
	try {
		await page.emulateMedia({ reducedMotion: "reduce" });
		await frame.getByRole("button", { name: "Edit", exact: true }).click();
		const input = frame.locator("#pv-json"),
			original = await input.inputValue(),
			dirty = original + "\n";
		await input.fill(dirty);
		// Settle the autosave before opening the replacement proposal; the fixture
		// otherwise races the intentionally asynchronous write acknowledgement.
		await frame.evaluate(() => window.__PV_FLUSH());
		await frame.locator(".pv-status details summary").click();
		const dependencies = frame.getByRole("button", {
			name: "Dependencies",
			exact: true,
		});
		await dependencies.click();
		const dialog = frame.getByRole("dialog", {
			name: "Replace the current draft?",
			exact: true,
		});
		await dialog.waitFor();
		const activeText = () =>
			frame.evaluate(
				() => (document.activeElement as HTMLElement | null)?.textContent,
			);
		await frame.waitForFunction(
			() => document.activeElement?.textContent === "Keep editing",
		);
		expect(await dialog.getAttribute("aria-modal")).toBe("true");
		expect(await dialog.getAttribute("aria-describedby")).toBe(
			"pv-replace-copy",
		);
		expect(await frame.locator("#pv-replace-copy").textContent()).toContain(
			"The committed document stays unchanged until you save.",
		);
		await page.keyboard.press("Tab");
		expect(await activeText()).toBe("Replace draft");
		await page.keyboard.press("Tab");
		expect(await activeText()).toBe("Keep editing");
		await page.keyboard.press("Shift+Tab");
		expect(await activeText()).toBe("Replace draft");
		await page.keyboard.press("Shift+Tab");
		expect(await activeText()).toBe("Keep editing");
		await page.keyboard.press("Escape");
		expect(await dialog.count()).toBe(0);
		expect(await input.inputValue()).toBe(dirty);
		await frame.waitForFunction(
			() => document.activeElement?.textContent === "Dependencies",
		);

		await dependencies.click();
		await dialog.waitFor();
		await frame.getByRole("button", { name: "Keep editing", exact: true }).click();
		expect(await dialog.count()).toBe(0);
		expect(await input.inputValue()).toBe(dirty);
		await frame.waitForFunction(
			() => document.activeElement?.textContent === "Dependencies",
		);

		await dependencies.click();
		await dialog.waitFor();
		await frame.getByRole("button", { name: "Replace draft", exact: true }).click();
		expect(await dialog.count()).toBe(0);
		await frame.waitForFunction(
			() => document.activeElement === document.querySelector("#pv-json"),
		);
		expect(await input.inputValue()).not.toBe(dirty);
		expect(fixture.errors).toEqual([]);
		expect(fixture.unexpected).toEqual([]);
	} finally {
		await fixture.close();
	}
}, 15000);

it("accepted import survives replacement confirmation autosave handoff reload save and export", async () => {
	const fixture = await visualFixture();
	let { frame } = fixture;
	try {
		await frame.getByRole("button", { name: "Edit", exact: true }).click();
		const input = frame.locator("#pv-json");
		const direct = JSON.parse(await input.inputValue()) as DiagramDocument;
		direct.title = "Initial accepted import";
		direct.provenance = "provided";
		await importDocument(frame, direct);
		const original = JSON.stringify(direct, null, 2);
		await frame.waitForFunction(
			(value) => window.__PV_STATE.draft === value,
			original,
		);
		expect(await input.inputValue()).toBe(original);
		expect(await frame.locator(".pv-header h1").textContent()).toBe(
			direct.title,
		);
		expect(await frame.getByRole("dialog").count()).toBe(0);
		const accepted = structuredClone(direct);
		accepted.title = "Accepted imported document";
		accepted.provenance = "provided";
		await input.fill(original + "\n");
		await frame.evaluate(() => window.__PV_FLUSH());
		const before = await snapshot(frame);
		await importDocument(frame, accepted);
		await frame
			.getByRole("dialog", { name: "Replace the current draft?" })
			.waitFor();
		expect(await snapshot(frame)).toEqual(before);
		// Rejection must also preserve an already offered valid replacement.
		await importDocument(frame, nearLimitDocument());
		await frame
			.getByRole("alert")
			.filter({ hasText: "The draft exceeds the 96 KiB limit." })
			.waitFor();
		expect(await snapshot(frame)).toEqual(before);
		expect(
			await frame
				.getByRole("dialog", { name: "Replace the current draft?" })
				.count(),
		).toBe(1);
		await frame
			.getByRole("button", { name: "Keep editing", exact: true })
			.click();
		expect(await snapshot(frame)).toEqual(before);
		await importDocument(frame, accepted);
		await frame
			.getByRole("button", { name: "Replace draft", exact: true })
			.click();
		expect(await frame.locator(".pv-header h1").textContent()).toBe(
			accepted.title,
		);
		const expected = JSON.stringify(accepted, null, 2);
		expect(await input.inputValue()).toBe(expected);
		expect(await frame.getByRole("alert").count()).toBe(0);
		await frame.waitForFunction(
			(value) => window.__PV_STATE.draft === value,
			expected,
		);
		await frame.evaluate(() => window.__PV_FLUSH());
		expect(await exportDraft(frame)).toBe(expected);
		frame = await fixture.reload();
		await frame.getByRole("button", { name: "Edit", exact: true }).click();
		expect(await frame.locator("#pv-json").inputValue()).toBe(expected);
		await frame.getByRole("button", { name: "Save", exact: true }).click();
		await frame.waitForFunction(
			(value) => window.__PV_STATE.document?.title === value,
			accepted.title,
		);
		expect(
			await frame.evaluate(() => window.__PV_STATE.document),
		).toEqual(accepted);
		expect(JSON.parse(await exportDraft(frame))).toEqual(accepted);
		expect(fixture.errors).toEqual([]);
		expect(fixture.unexpected).toEqual([]);
	} finally {
		await fixture.close();
	}
});

it("rejected import preserves pending autosave and unconfirmed save identity", async () => {
	const fixture = await visualFixture();
	const { frame } = fixture;
	try {
		await frame.getByRole("button", { name: "Edit", exact: true }).click();
		const input = frame.locator("#pv-json"),
			original = await input.inputValue();
		await fixture.page.clock.install({
			time: new Date("2026-01-01T00:00:00Z"),
		});
		await fixture.page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
		// FileReader finishes within the original edit's 250ms autosave window.
		await input.fill(original + "\n");
		await importDocument(frame, nearLimitDocument());
		await frame.getByRole("alert").waitFor();
		expect(await frame.getByRole("dialog").count()).toBe(0);
		expect(await input.inputValue()).toBe(original + "\n");
		expect(
			await frame.evaluate(() => window.__PV_STATE.calls),
		).toEqual([]);
		await fixture.page.clock.runFor(350);
		await fixture.page.clock.resume();
		await frame.waitForFunction(
			(value) => window.__PV_STATE.draft === value,
			original + "\n",
		);
		const state = await frame.evaluate(() =>
			structuredClone(window.__PV_STATE),
		);
		expect(state.calls).toHaveLength(1);
		expect(state.calls[0]).toMatchObject({
			action: "draft",
			baseRevision: 0,
			draft: original + "\n",
		});
		expect(await exportDraft(frame)).toBe(original + "\n");
		await frame.evaluate(() => {
			window.__PV_FAIL_COMMIT = true;
		});
		await frame.getByRole("button", { name: "Save", exact: true }).click();
		await frame
			.getByRole("button", { name: "Retry exact save", exact: true })
			.waitFor();
		const failed = await snapshot(frame);
		expect(
			await frame
				.getByRole("button", { name: "Import JSON", exact: true })
				.isDisabled(),
		).toBe(true);
		// An already selected file may complete after Save becomes unconfirmed.
		await importDocument(frame, nearLimitDocument());
		await frame
			.getByRole("alert")
			.filter({ hasText: "The draft exceeds the 96 KiB limit." })
			.waitFor();
		expect(await snapshot(frame)).toEqual(failed);
		const late = JSON.parse(original) as DiagramDocument;
		late.title = "Late import must remain held";
		await importDocument(frame, late);
		await frame.waitForFunction(
			() =>
				(document.querySelector('input[type="file"]') as HTMLInputElement)
					.value === "",
		);
		expect(await snapshot(frame)).toEqual(failed);
		expect(await frame.getByRole("dialog").count()).toBe(0);
		await frame
			.getByRole("button", { name: "Retry exact save", exact: true })
			.click();
		await frame.waitForFunction(
			() => window.__PV_STATE.attempts.length === 3,
		);
		const retried = await frame.evaluate(() =>
			structuredClone(window.__PV_STATE),
		);
		expect(retried.attempts[2]).toEqual(failed.state.attempts[1]);
		expect(retried.attempts[2]).toEqual(retried.attempts[1]);
		expect(retried.calls).toHaveLength(2);
		expect(retried.revision).toBe(2);
		expect(retried.receipts![retried.attempts[1].requestId!]).toMatchObject({
			revision: 2,
		});
		expect(fixture.errors).toEqual([]);
	} finally {
		await fixture.close();
	}
});

it("explains the workspace purpose until dismissed and restores it from About Visuals", async () => {
	const { frame, errors, unexpected, close } = await visualFixture();
	try {
		const intro = frame.locator(".pv-intro");
		await intro.waitFor();
		expect(await intro.textContent()).toContain("runs no models");
		expect(await intro.textContent()).toContain("no live agent activity");
		await frame.getByRole("button", { name: "Dismiss", exact: true }).click();
		expect(await intro.count()).toBe(0);
		await frame
			.getByRole("button", { name: "About Visuals", exact: true })
			.click();
		await intro.waitFor();
		expect(await frame.getByRole("button", { name: "Dismiss", exact: true }).count()).toBe(1);
		expect(errors).toEqual([]);
		expect(unexpected).toEqual([]);
	} finally {
		await close();
	}
}, 15000);

it("persists intro dismissal through the host presentation bridge", async () => {
	const dismissed = await visualFixture();
	try {
		await dismissed.frame.locator(".pv-intro").waitFor();
		await dismissed.frame
			.getByRole("button", { name: "Dismiss", exact: true })
			.click();
		expect(
			await dismissed.frame.evaluate(() => window.__PV_PRESENTATION),
		).toEqual({ introDismissed: true });
		expect(dismissed.errors).toEqual([]);
		expect(dismissed.unexpected).toEqual([]);
	} finally {
		await dismissed.close();
	}
	const reopened = await visualFixture(undefined, { introDismissed: true });
	try {
		expect(await reopened.frame.locator(".pv-intro").count()).toBe(0);
		await reopened.frame
			.getByRole("button", { name: "About Visuals", exact: true })
			.click();
		await reopened.frame.locator(".pv-intro").waitFor();
		expect(reopened.errors).toEqual([]);
		expect(reopened.unexpected).toEqual([]);
	} finally {
		await reopened.close();
	}
}, 15000);

it("keeps a preexisting compact near-limit durable record and raw draft recoverable", async () => {
	const document = nearLimitDocument(),
		raw = JSON.stringify(document);
	const fixture = await visualFixture({
		documentId: "main",
		revision: 7,
		document,
		draft: raw,
	});
	try {
		const { frame } = fixture;
		await frame.getByRole("button", { name: "Edit", exact: true }).click();
		expect(await frame.locator("#pv-json").inputValue()).toBe(raw);
		expect(await frame.locator(".pv-header h1").textContent()).toBe(
			document.title,
		);
		await frame.evaluate(() => window.__PV_FLUSH());
		expect(await exportDraft(frame)).toBe(raw);
		const state = await frame.evaluate(() => window.__PV_STATE);
		expect(state).toMatchObject({
			revision: 7,
			document,
			draft: raw,
			calls: [],
			attempts: [],
		});
		expect(fixture.errors).toEqual([]);
	} finally {
		await fixture.close();
	}
});

it("clips long node and edge labels while preserving full edge names and timeline labels", async () => {
	const source = { id: "source", title: "Fixture source" },
		longNodeLabel = "shared interface boundary ".repeat(7).trim(),
		longEdgeLabel = `delegates ${"🚀".repeat(55)}`,
		document = diagramDocumentSchema.parse({
			version: 1,
			title: "Long label clipping",
			kind: "architecture",
			provenance: "provided",
			nodes: [
				{ id: "a", label: longNodeLabel, kind: "service", sourceIds: ["source"] },
				{ id: "b", label: "Short destination", kind: "data", sourceIds: ["source"] },
			],
			edges: [
				{ id: "long", from: "a", to: "b", label: longEdgeLabel, sourceIds: ["source"] },
				{ id: "short", from: "a", to: "b", label: "short", sourceIds: ["source"] },
			],
			sources: [source],
		}),
		expectedEdge = `${Array.from(longEdgeLabel).slice(0, 47).join("")}…`;
	const fixture = await visualFixture({
		documentId: "main",
		revision: 1,
		document,
		draft: null,
	});
	try {
		const { frame } = fixture,
			node = frame.locator(".pv-node").first(),
			strong = node.locator("strong"),
			nodeBox = (await node.boundingBox())!,
			strongBox = (await strong.boundingBox())!;
		expect(strongBox.x).toBeGreaterThanOrEqual(nodeBox.x - 0.5);
		expect(strongBox.x + strongBox.width).toBeLessThanOrEqual(
			nodeBox.x + nodeBox.width + 0.5,
		);
		expect(strongBox.y + strongBox.height).toBeLessThanOrEqual(
			nodeBox.y + nodeBox.height + 0.5,
		);
		const metrics = await strong.evaluate((element) => ({
			scrollHeight: element.scrollHeight,
			clientHeight: element.clientHeight,
			display: getComputedStyle(element).display,
		}));
		expect(["-webkit-box", "flow-root"]).toContain(metrics.display);
		// Chromium keeps unclamped content in scrollHeight; clientHeight is the clamped box.
		expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
		expect(metrics.clientHeight).toBeLessThanOrEqual(33);
		const texts = await frame.locator(".pv-connections text").allTextContents();
		expect(texts).toContain(expectedEdge);
		expect(texts).not.toContain(longEdgeLabel);
		expect(
			await frame.locator(".pv-connections g title").allTextContents(),
		).toEqual([longEdgeLabel]);
		const accessible = await frame
			.locator(".pv-edge-hit")
			.evaluateAll((elements) =>
				elements.map((element) => element.getAttribute("aria-label")),
			);
		expect(accessible[0]).toContain(longEdgeLabel);
		expect(fixture.errors).toEqual([]);
		expect(fixture.unexpected).toEqual([]);
	} finally {
		await fixture.close();
	}

	const timelineDocument = diagramDocumentSchema.parse({
			version: 1,
			title: "Timeline regression",
			kind: "timeline",
			provenance: "provided",
			timeUnit: "days",
			nodes: [
				{ id: "start", label: "A timeline label that must remain beside its node", kind: "event", sourceIds: ["source"], start: 0, end: 2 },
				{ id: "end", label: "Second event", kind: "event", sourceIds: ["source"], start: 3, end: 4 },
			],
			edges: [],
			sources: [source],
		}),
		timeline = await visualFixture({
			documentId: "main",
			revision: 1,
			document: timelineDocument,
			draft: null,
		});
	try {
		const metrics = await timeline.frame
			.locator(".pv-timeline-node")
			.first()
			.evaluate((element) => {
				const label = element.querySelector("strong")!,
					nodeStyle = getComputedStyle(element),
					labelStyle = getComputedStyle(label);
				return {
					nodeOverflow: nodeStyle.overflow,
					whiteSpace: labelStyle.whiteSpace,
					textOverflow: labelStyle.textOverflow,
					labelOverflow: labelStyle.overflow,
				};
			});
		expect(metrics).toEqual({
			nodeOverflow: "visible",
			whiteSpace: "nowrap",
			textOverflow: "ellipsis",
			labelOverflow: "hidden",
		});
		expect(timeline.errors).toEqual([]);
		expect(timeline.unexpected).toEqual([]);
	} finally {
		await timeline.close();
	}
}, 20000);
