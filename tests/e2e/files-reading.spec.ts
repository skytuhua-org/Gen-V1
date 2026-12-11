import { test, expect, type Page, type Route } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
declare global { interface Window { __filesUrls: { created: string[]; revoked: string[] } } }

const fixtureRoot = encodeURI("/@fs/" + process.cwd().replaceAll("\\", "/"));
const entry = (name: string, kind = "file") => ({
	name,
	path: name,
	kind,
	bytes: 10,
});
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const entryName = (name: string) => new RegExp(`^${escapeRegExp(name)}(?:\\s|$)`);
const text = (value = "Current file") => ({
	text: value,
	binary: false,
	sha256: "a".repeat(64),
	bindingId: "b".repeat(64),
});
const deny = (route: Route, code = "CAPABILITY_DENIED") =>
	route.fulfill({
		status: 403,
		json: { error: { code, message: "Denied by owning project" } },
	});

async function settled(page: Page, route: Route) {
	const response = await route.request().response();
	await response?.finished();
	await page.evaluate(
		() =>
			new Promise<void>((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
			),
	);
}
async function fixture(page: Page, query = "") {
	await page.route("**/api/**", (route) =>
		route.fulfill({
			status: 404,
			json: { error: { message: "Unconfigured synthetic request" } },
		}),
	);
	await page.route("**/api/bootstrap", (route) =>
		route.fulfill({ json: { csrfToken: "synthetic-files" } }),
	);
	await page.route("**/files-reading-check*", (route) =>
		route.fulfill({
			contentType: "text/html",
			body: `<html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${fixtureRoot}/tests/e2e/files-reading-fixture.tsx');</script></body></html>`,
		}),
	);
	return () => page.goto("/files-reading-check" + query);
}
async function project(
	page: Page,
	names = [entry("denied.txt"), entry("ok.txt"), entry("next", "directory")],
) {
	await page.route("**/api/projects/*/files?*", (route) =>
		route.fulfill({
			json: {
				bindingId: "b".repeat(64),
				entries: new URL(route.request().url()).searchParams.has("path")
					? []
					: names,
			},
		}),
	);
	await page.route("**/api/projects/*/file?*", (route) =>
		new URL(route.request().url()).searchParams.get("path") === "denied.txt"
			? deny(route)
			: route.fulfill({ json: text() }),
	);
}
async function granted(
	page: Page,
	names = [entry("empty.txt"), entry("retry.txt"), entry("next", "directory")],
) {
	await page.route("**/api/resources/*/tree*", (route) =>
		route.fulfill({ json: { path: "", entries: names, truncated: false } }),
	);
	await page.route("**/api/resources/*/content*", (route) =>
		route.fulfill({ contentType: "text/plain", body: "" }),
	);
}

test("folder entries use readable sizes and keep exact bytes in the tooltip", async ({
	page,
}) => {
	const go = await fixture(page);
	await project(page, [
		{ ...entry("large.bin"), bytes: 1536 },
		{ ...entry("small.txt"), bytes: 999 },
	]);
	await go();
	const large = page.getByRole("button", { name: /^large\.bin(?:\s|$)/ });
	await expect(large).toContainText("1.5 KB");
	await expect(large.locator("small")).toHaveAttribute(
		"title",
		"1,536 bytes",
	);
	await expect(
		page.getByRole("button", { name: /^small\.txt(?:\s|$)/ }),
	).toContainText("999 B");
});

test("Files row and tree-toggle accessible names include visible metadata exactly once", async ({
	page,
}) => {
	const go = await fixture(page, "?width=460");
	const longName = "a-complete-visible-file-name-that-must-not-overflow-the-document.txt";
	await project(page, [
		{ ...entry("notes.txt"), bytes: 2048 },
		{ ...entry("guide.md"), bytes: 999 },
		{ ...entry("next", "directory"), bytes: 0 },
		{ ...entry(longName), bytes: 10 },
	]);
	await go();
	const toggle = page.getByRole("button", { name: "Files", exact: true });
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "false");
	await expect(toggle).toHaveAccessibleName("Files");
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "true");
	const notes = page.getByRole("button", {
		name: "notes.txt 2 KB file",
		exact: true,
	});
	await expect(notes).toBeVisible();
	await expect(
		page.getByRole("button", { name: "guide.md MD 999 B file", exact: true }),
	).toBeVisible();
	const directory = page.getByRole("button", { name: "next folder", exact: true });
	await expect(directory).toBeVisible();
	await directory.click();
	await expect(
		page.getByRole("navigation", { name: "Folder breadcrumb" }).getByRole("button", { name: "next", exact: true }),
	).toHaveAttribute("aria-current", "location");
	await page
		.getByRole("navigation", { name: "Folder breadcrumb" })
		.getByRole("button", { name: "Project files", exact: true })
		.click();
	await expect(
		page.getByRole("button", { name: new RegExp(`^${escapeRegExp(longName)} 10 B file$`) }),
	).toBeVisible();
	await notes.click();
	await toggle.click();
	await expect(notes).toHaveAttribute("aria-current", "true");
	await expect(notes).toHaveAccessibleName("notes.txt 2 KB file");
	const geometry = await page.evaluate(() => ({
		documentWidth: document.documentElement.scrollWidth,
		viewportWidth: innerWidth,
	}));
	expect(geometry.documentWidth).toBe(geometry.viewportWidth);
	const mismatches = (await new AxeBuilder({ page }).include(".files-surface").analyze()).violations.filter(
		(violation) => violation.id === "label-content-name-mismatch",
	);
	expect(mismatches).toEqual([]);
});

test("the granted-resource combobox name starts with the selected visible grant label", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1");
	await granted(page);
	await go();
	const select = page.getByRole("combobox", {
		name: "Alpha grant, granted resource",
		exact: true,
	});
	await expect(select).toBeVisible();
	let mismatches = (await new AxeBuilder({ page }).include(".granted-files").analyze()).violations.filter(
		(violation) => violation.id === "label-content-name-mismatch",
	);
	expect(mismatches).toEqual([]);
	await select.click();
	await page.getByRole("option", { name: "Beta grant", exact: true }).click();
	await expect(
		page.getByRole("combobox", {
			name: "Beta grant, granted resource",
			exact: true,
		}),
	).toBeVisible();
	mismatches = (await new AxeBuilder({ page }).include(".granted-files").analyze()).violations.filter(
		(violation) => violation.id === "label-content-name-mismatch",
	);
	expect(mismatches).toEqual([]);
});

test("an empty granted-resource combobox keeps its visible empty label first", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1&no-grants=1");
	await granted(page);
	await go();
	const select = page.getByRole("combobox", {
		name: "No granted resources, granted resource",
		exact: true,
	});
	await expect(select).toBeDisabled();
	const mismatches = (await new AxeBuilder({ page }).include(".granted-files").analyze()).violations.filter(
		(violation) => violation.id === "label-content-name-mismatch",
	);
	expect(mismatches).toEqual([]);
});

test("RED source: denied A then successful B clears the project preview error", async ({
	page,
}) => {
	const go = await fixture(page);
	await project(page);
	await go();
	await page.getByRole("button", { name: /^denied\.txt(?:\s|$)/ }).click();
	await expect(page.locator(".files-error[role=status]")).toContainText("Denied");
	await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
	await expect(
		page.getByRole("region", { name: "File content" }),
	).toContainText("Current file");
	await expect(page.locator(".files-error[role=status]")).toHaveCount(0);
});
test("RED source: held project directory and file requests expose separate pending states", async ({
	page,
}) => {
	const go = await fixture(page);
	await project(page);
	let file: Route | undefined;
	const trees: Route[] = [];
	await page.route("**/api/projects/*/files?*", (route) => {
		trees.push(route);
	});
	await go();
	await expect.poll(() => trees.length).toBe(1);
	await expect(page.getByRole("status")).toContainText(
		/Loading…/,
	);
	const folder = { bindingId: "b".repeat(64), entries: [entry("held.txt")] };
	await trees[0].fulfill({ json: folder });
	await expect.poll(() => trees.length).toBe(2);
	await trees[1].fulfill({ json: folder });
	await expect(
		page.getByRole("button", { name: /^held\.txt(?:\s|$)/ }),
	).toBeVisible();
	await page.route("**/api/projects/*/file?*", (route) => {
		file = route;
	});
	await page.getByRole("button", { name: /^held\.txt(?:\s|$)/ }).click();
	await expect.poll(() => !!file).toBe(true);
	await expect(
		page
			.getByRole("region", { name: "File content" })
			.locator(".files-message[role=status]"),
	).toContainText(/Loading…/);
	await file!.fulfill({ json: text() });
	await expect(
		page.getByRole("region", { name: "File content" }),
	).toContainText("Current file");
});
test("RED source: unrelated preview cleanup cannot clear a held granted directory indicator", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1");
	await granted(page);
	let held: Route | undefined;
	await page.route("**/api/resources/*/tree*", (route) => {
		held = route;
	});
	await go();
	await expect.poll(() => !!held).toBe(true);
	await expect(page.getByRole("status")).toContainText(
		/Loading…/,
	);
	await held!.fulfill({ json: { path: "", entries: [], truncated: false } });
});
test("RED source: zero-byte UTF8 is a successful text preview", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1");
	await granted(page);
	await go();
	await page.getByRole("button", { name: /^empty.txt/ }).click();
	await expect(page.locator(".granted-files")).toContainText("Empty text file");
	await expect(page.getByText(/no inline preview/)).toHaveCount(0);
});

test("a non-UTF-8 grant explains its encoding limitation and keeps recovery available", async ({page}) => {
 const go = await fixture(page, "?granted=1");
 await granted(page, [entry("legacy.txt")]);
 await page.route("**/api/resources/*/content*", route => route.fulfill({
  contentType: "application/octet-stream", body: Buffer.from([0x63, 0x61, 0x66, 0xe9]),
 }));
 await go();
 await page.getByRole("button", {name: /^legacy\.txt(?:\s|$)/}).click();
 const preview = page.getByRole("region", {name:"File content"});
 await expect(preview.getByRole("status")).toContainText("Text preview requires UTF-8.");
 await expect(preview.getByRole("link", {name:"Download"})).toHaveAttribute("download", "legacy.txt");
 await expect(preview.getByRole("button", {name:"Retry"})).toBeEnabled();
});

test("RED source: a held project file identifies the pending selection", async ({
	page,
}) => {
	const go = await fixture(page);
	await project(page);
	let held: Route | undefined;
	await page.route("**/api/projects/*/file?*", (route) => {
		held = route;
	});
	await go();
	await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
	await expect.poll(() => !!held).toBe(true);
	await expect(
		page.getByRole("region", { name: "File content" }),
	).toContainText("ok.txt");
	await expect(
		page
			.getByRole("region", { name: "File content" })
			.locator(".files-message[role=status]"),
	).toContainText(/Loading…/);
	await held!.fulfill({ json: text() });
});

test("folder filter is local, breadcrumb navigates, and empty folders are explicit", async ({
	page,
}) => {
	const go = await fixture(page);
	await project(page);
	const requests: string[] = [];
	page.on("request", (request) => {
		if (request.url().includes("/api/projects/")) requests.push(request.url());
	});
	await go();
	await expect(
		page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }),
	).toBeVisible();
	const initialRequests = requests.length;
	await page.getByRole("searchbox", { name: "Filter this folder" }).fill("OK");
	await expect(
		page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: /^denied\.txt(?:\s|$)/ }),
	).toHaveCount(0);
	expect(requests).toHaveLength(initialRequests);
	await page
		.getByRole("searchbox", { name: "Filter this folder" })
		.fill("no match");
	await expect(
		page.getByText("No matches."),
	).toBeVisible();
	await page.getByRole("searchbox", { name: "Filter this folder" }).fill("");
	await page.getByRole("button", { name: /^next(?:\s|$)/ }).click();
	await expect(page.getByText("Folder is empty.")).toBeVisible();
	await page
		.getByRole("navigation", { name: "Folder breadcrumb" })
		.getByRole("button", { name: "Project files", exact: true })
		.click();
	await expect(
		page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }),
	).toBeVisible();
});

test("refresh retains the selected project content and retry recovers directory failure", async ({
	page,
}) => {
	const go = await fixture(page);
	await project(page);
	await go();
	await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
	await expect(
		page.getByRole("region", { name: "File content" }),
	).toContainText("Current file");
	let held: Route | undefined;
	await page.route("**/api/projects/*/files?*", (route) => {
		held = route;
	});
	await page.getByRole("button", { name: "Refresh", exact: true }).click();
	await expect.poll(() => !!held).toBe(true);
	await expect(
		page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }),
	).toBeVisible();
	await expect(
		page.getByRole("region", { name: "File content" }),
	).toContainText("Current file");
	await held!.fulfill({
		status: 500,
		json: { error: { message: "Folder read failed" } },
	});
	await expect(page.locator(".files-error[role=status]")).toContainText("Folder read failed");
	await page.route("**/api/projects/*/files?*", (route) =>
		route.fulfill({
			json: { bindingId: "b".repeat(64), entries: [entry("ok.txt")] },
		}),
	);
	await page.getByRole("button", { name: "Retry" }).click();
	await expect(page.locator(".files-error[role=status]")).toHaveCount(0);
});

for (const code of ["CAPABILITY_DENIED", "PROJECT_NOT_CONNECTED"])
	test(
		"only disconnected projects fall back to thread grants: " + code,
		async ({ page }) => {
			const go = await fixture(page);
			await granted(page);
			await page.route("**/api/projects/*/files?*", (route) =>
				deny(route, code),
			);
			await go();
			if (code === "PROJECT_NOT_CONNECTED")
				await expect(
					page.getByRole("combobox", { name: /granted resource$/ }),
				).toBeVisible();
			else {
				await expect(page.locator(".files-error[role=status]")).toContainText(
					"Denied by owning project",
				);
				await expect(
					page.getByRole("combobox", { name: /granted resource$/ }),
				).toHaveCount(0);
			}
		},
	);

test("no project or grants gives a useful scoped empty state", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1&no-grants=1");
	await go();
	await expect(
		page.getByText("No granted resources", { exact: true }).last(),
	).toBeVisible();
	await expect(
		page.getByRole("combobox", { name: /granted resource$/ }),
	).toBeDisabled();
	await expect(
		page.getByText(/Only files explicitly granted to this thread/),
	).toBeVisible();
});

test("granted preferred selection and keyboard Select retain the exact thread owner", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1&preferred=grant-b");
	await granted(page);
	const urls: string[] = [];
	page.on("request", (request) => {
		if (request.url().includes("/api/resources/")) urls.push(request.url());
	});
	await go();
	const select = page.getByRole("combobox", { name: /granted resource$/ });
	await expect(select).toContainText("Beta grant");
	expect(urls.every((url) => url.includes("/grant-b/"))).toBe(true);
	await select.click();
	await page.keyboard.press("a");
	await page.keyboard.press("Enter");
	await expect(select).toContainText("Alpha grant");
	await expect(page.getByRole("option", { name: "Other owner" })).toHaveCount(
		0,
	);
});

test("mobile breadcrumb reopens the folder list after reading a file", async ({page}) => {
 await page.setViewportSize({width:390,height:840});
 const go = await fixture(page);
 await project(page);
 await go();
 await page.getByRole("button", {name: /^ok\.txt(?:\s|$)/}).click();
 const toggle = page.getByRole("button", {name:"Files",exact:true});
 await expect(toggle).toHaveAttribute("aria-expanded","false");
 await expect(page.getByRole("region", {name:"File content"})).toContainText("Current file");
 await page.getByRole("navigation", {name:"Folder breadcrumb"}).getByRole("button", {name:"Project files", exact:true}).click();
 await expect(toggle).toHaveAttribute("aria-expanded","true");
 await expect(page.getByRole("button", {name: /^ok\.txt(?:\s|$)/})).toBeVisible();
});

for (const source of ["project", "granted"])
	for (const late of ["success", "error"])
		test(`${source} ignores stale file ${late} after another selection or directory`, async ({
			page,
		}) => {
			const go = await fixture(page, source === "granted" ? "?granted=1" : "");
			await project(page);
			await granted(page, [
				entry("ok.txt"),
				entry("late.txt"),
				entry("next", "directory"),
			]);
			let held: Route | undefined;
			const pattern =
				source === "project"
					? "**/api/projects/*/file?*"
					: "**/api/resources/*/content*";
			if (source === "project")
				await project(page, [
					entry("ok.txt"),
					entry("late.txt"),
					entry("next", "directory"),
				]);
			await page.route(pattern, (route) => {
				if (
					new URL(route.request().url()).searchParams.get("path") === "late.txt"
				) {
					held = route;
					return;
				}
				return source === "project"
					? route.fulfill({ json: text("Accepted B") })
					: route.fulfill({ contentType: "text/plain", body: "Accepted B" });
			});
			await go();
			await page.getByRole("button", { name: /^late\.txt(?:\s|$)/ }).click();
			await expect.poll(() => !!held).toBe(true);
			await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
			await expect(
				page.getByRole("region", { name: "File content" }),
			).toContainText("Accepted B");
			if (late === "error") await deny(held!);
			else
				await held!.fulfill(
					source === "project"
						? { json: text("Stale A") }
						: { contentType: "text/plain", body: "Stale A" },
				);
			await settled(page, held!);
			await expect(
				page.getByRole("region", { name: "File content" }),
			).toContainText("Accepted B");
			await expect(page.locator(".files-error[role=status]")).toHaveCount(0);
			held = undefined;
			await page.getByRole("button", { name: /^late\.txt(?:\s|$)/ }).click();
			await expect.poll(() => !!held).toBe(true);
			await page.getByRole("button", { name: /^next(?:\s|$)/ }).click();
			await held!.fulfill({
				status: 500,
				json: { error: { message: "Stale directory selection failure" } },
			});
			await expect(
				page.getByRole("region", { name: "File content" }),
			).not.toContainText("Accepted B");
			await expect(page.locator(".files-error[role=status]")).toHaveCount(0);
		});

for (const source of ["project", "granted"])
	for (const late of ["success", "error"])
		test(`${source} rejects a late directory ${late} after breadcrumb navigation`, async ({
			page,
		}) => {
			const go = await fixture(page, source === "granted" ? "?granted=1" : "");
			await project(page);
			await granted(page, [entry("ok.txt"), entry("next", "directory")]);
			let held: Route | undefined;
			const pattern =
				source === "project"
					? "**/api/projects/*/files?*"
					: "**/api/resources/*/tree*";
			await page.route(pattern, (route) => {
				if (
					new URL(route.request().url()).searchParams.get("path") === "next"
				) {
					held = route;
					return;
				}
				return route.fulfill({
					json: {
						path: "",
						bindingId: "b".repeat(64),
						entries: [entry("ok.txt"), entry("next", "directory")],
						truncated: false,
					},
				});
			});
			await go();
			await page.getByRole("button", { name: /^next(?:\s|$)/ }).click();
			await expect.poll(() => !!held).toBe(true);
			await page.getByRole("button", { name: "Parent directory" }).click();
			await expect(
				page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }),
			).toBeVisible();
			if (late === "error") await deny(held!);
			else
				await held!.fulfill({
					json: {
						path: "next",
						bindingId: "b".repeat(64),
						entries: [entry("stale.txt")],
						truncated: false,
					},
				});
			await settled(page, held!);
			await expect(
				page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }),
			).toBeVisible();
			await expect(
				page.getByRole("button", { name: /^stale\.txt(?:\s|$)/ }),
			).toHaveCount(0);
			await expect(page.locator(".files-error[role=status]")).toHaveCount(0);
		});

for (const change of ["project", "thread"])
	test(
		"project binding change rejects previous preview and retains exact query: " +
			change,
		async ({ page }) => {
			const go = await fixture(page);
			await project(page);
			let held: Route | undefined;
			const requests: URL[] = [];
			await page.route("**/api/projects/*/file?*", (route) => {
				requests.push(new URL(route.request().url()));
				if (requests.length === 1) {
					held = route;
					return;
				}
				return route.fulfill({ json: text("New owner file") });
			});
			await go();
			await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
			await expect.poll(() => !!held).toBe(true);
			await page.getByRole("button", { name: "Switch " + change }).click();
			await expect(
				page.getByRole("region", { name: "File content" }),
			).not.toContainText("ok.txt");
			await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
			await expect(
				page.getByRole("region", { name: "File content" }),
			).toContainText("New owner file");
			await deny(held!);
			await expect(page.locator(".files-error[role=status]")).toHaveCount(0);
			expect(requests[1].pathname).toBe(
				"/api/projects/" +
					(change === "project" ? "project-two" : "project-one") +
					"/file",
			);
			expect(requests[1].searchParams.get("threadId")).toBe(
				change === "thread" ? "other-thread" : "task-thread",
			);
		},
	);

for (const change of ["grant", "thread"])
	test(
		"granted binding change discards previous directory and preview: " + change,
		async ({ page }) => {
			const go = await fixture(page, "?granted=1");
			await granted(page, [entry("ok.txt")]);
			let held: Route | undefined;
			await page.route("**/api/resources/*/content*", (route) => {
				if (route.request().url().includes("/grant-a/")) {
					held = route;
					return;
				}
				return route.fulfill({
					contentType: "text/plain",
					body: "Accepted new grant",
				});
			});
			await go();
			await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
			await expect.poll(() => !!held).toBe(true);
			if (change === "thread")
				await page.getByRole("button", { name: "Switch thread" }).click();
			else {
				await page.getByRole("combobox", { name: /granted resource$/ }).click();
				await page.getByRole("option", { name: "Beta grant" }).click();
			}
			await expect(
				page.getByRole("region", { name: "File content" }),
			).not.toContainText("ok.txt");
			await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
			await expect(
				page.getByRole("region", { name: "File content" }),
			).toContainText("Accepted new grant");
			await deny(held!);
			await expect(page.locator(".files-error[role=status]")).toHaveCount(0);
		},
	);

for (const mode of [
	"denied",
	"large-header",
	"large-stream",
	"binary",
	"invalid-utf8",
])
	test(
		"granted " + mode + " preview keeps download and recovery available",
		async ({ page }) => {
			const go = await fixture(page, "?granted=1");
			await granted(page, [entry("sample.txt")]);
			await page.route("**/api/resources/*/content*", (route) => {
				if (mode === "denied") return deny(route);
				if (mode === "large-header")
					return route.fulfill({
						headers: {
							"content-type": "text/plain",
							"content-length": String(2 * 1024 * 1024),
						},
						body: "large",
					});
				if (mode === "large-stream")
					return route.fulfill({
						headers: { "content-type": "text/plain", "content-length": "1" },
						body: "x".repeat(1024 * 1024 + 1),
					});
				return route.fulfill({
					contentType: "application/octet-stream",
					body:
						mode === "binary" ? Buffer.from([65, 0, 66]) : Buffer.from([255]),
				});
			});
			await go();
			await page
				.getByRole("button", { name: /^sample\.txt(?:\s|$)/ })
				.click();
			const preview = page.getByRole("region", { name: "File content" });
			await expect(
				preview.getByRole("link", { name: "Download" }),
			).toHaveAttribute(
				"href",
				"/api/resources/grant-a/content?path=sample.txt",
			);
			if (mode === "binary")
				await expect(preview).toContainText("no inline preview");
			else {
				await expect(preview.locator(".files-error[role=status]")).toBeVisible();
				if (mode.startsWith("large"))
					await expect(preview).toContainText(/limit/);
				await page.route("**/api/resources/*/content*", (route) =>
					route.fulfill({ contentType: "text/plain", body: "Retry succeeded" }),
				);
				await page.getByRole("button", { name: "Retry" }).click();
				await expect(preview).toContainText("Retry succeeded");
				await expect(preview.locator(".files-error[role=status]")).toHaveCount(0);
			}
		},
	);

test("direct image grant returns to root without retaining a preview or crashing", async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", error => errors.push(error.message));
	const go = await fixture(page, "?granted=1");
	await granted(page, [{ ...entry("photo.png"), path: "" }]);
	const png = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
		"base64",
	);
	await page.route("**/api/resources/*/content*", route =>
		route.fulfill({ contentType: "image/png", body: png }),
	);
	await go();
	await page.getByRole("button", { name: /^photo\.png(?:\s|$)/ }).click();
	await expect(page.getByRole("img", { name: "photo.png" })).toBeVisible();
	await page.getByRole("button", { name: "Granted root", exact: true }).click();
	await expect(page.getByRole("region", { name: "File content" })).toContainText("Choose a file");
	await expect(page.getByRole("img", { name: "photo.png" })).toHaveCount(0);
	await page.getByRole("button", { name: /^photo\.png(?:\s|$)/ }).click();
	await expect(page.getByRole("img", { name: "photo.png" })).toBeVisible();
	expect(errors).toEqual([]);
});

test("granted images revoke object URLs on refresh, selection and owner change", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1");
	await granted(page, [entry("photo.png"), entry("empty.txt")]);
	await page.addInitScript(() => {
		const created: string[] = [],
			revoked: string[] = [];
		Object.assign(window, { __filesUrls: { created, revoked } });
		const create = URL.createObjectURL.bind(URL),
			revoke = URL.revokeObjectURL.bind(URL);
		URL.createObjectURL = (blob) => {
			const url = create(blob);
			created.push(url);
			return url;
		};
		URL.revokeObjectURL = (url) => {
			revoked.push(url);
			revoke(url);
		};
	});
	const png = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
		"base64",
	);
	await page.route("**/api/resources/*/content*", (route) =>
		route.fulfill({ contentType: "image/png", body: png }),
	);
	await go();
	await page.getByRole("button", { name: /^photo\.png(?:\s|$)/ }).click();
	await expect(page.getByRole("img", { name: "photo.png" })).toBeVisible();
	await page.getByRole("button", { name: "Refresh granted files" }).click();
	await expect
		.poll(() => page.evaluate(() => window.__filesUrls.revoked.length))
		.toBe(1);
	await page.getByRole("button", { name: /^empty\.txt(?:\s|$)/ }).click();
	await expect
		.poll(() => page.evaluate(() => window.__filesUrls.revoked.length))
		.toBe(2);
	await expect(page.getByRole("img", { name: "empty.txt" })).toBeVisible();
	await page.getByRole("button", { name: "Switch thread" }).click();
	await expect
		.poll(() => page.evaluate(() => window.__filesUrls.revoked.length))
		.toBe(3);
});

for (const theme of ["dark", "light"])
	for (const width of [920, 460, 300])
		test(`container geometry, independent scrolling and keyboard: ${theme} ${width}`, async ({
			page,
		}, info) => {
			const go = await fixture(page, `?theme=${theme}&width=${width}`);
			await project(
				page,
				Array.from({ length: 90 }, (_, index) => entry(`source-${index}.txt`)),
			);
			await page.route("**/api/projects/*/file?*", (route) =>
				route.fulfill({
					json: text(
						Array.from(
							{ length: 120 },
							(_, index) => `${index}: ${"source ".repeat(60)}`,
						).join("\n"),
					),
				}),
			);
			await page.emulateMedia({ reducedMotion: "reduce" });
			await go();
			const list = page.getByRole("navigation", {
					name: "Project files",
					exact: true,
				}),
				preview = page.getByRole("region", { name: "File content" }),
				toggle = page.getByRole("button", { name: "Files", exact: true });
			const file = page.getByRole("button", {
				name: /^source-0\.txt(?:\s|$)/,
			});
			await file.focus();
			await page.keyboard.press("Enter");
			await expect(preview.locator(".files-text-lines")).toBeVisible();
			if (width <= 560) {
				await expect(list).toBeHidden();
				await toggle.focus();
				await page.keyboard.press("Enter");
				await expect(list).toBeVisible();
				await expect(toggle).toHaveAttribute("aria-expanded", "true");
			} else await expect(toggle).toBeHidden();
			const geometry = await page
				.getByTestId("files-owner")
				.evaluate((owner) => {
					const list = owner.querySelector(".files-list")!,
						preview = owner.querySelector(".files-preview-content")!,
						pre = preview.querySelector(".files-text-lines")!,
						rect = owner.getBoundingClientRect();
					return {
						owner: rect.toJSON(),
						surface: owner.firstElementChild!.getBoundingClientRect().toJSON(),
						listScroll: list.scrollHeight - list.clientHeight,
						previewScroll: preview.scrollHeight - preview.clientHeight,
						padding: parseFloat(getComputedStyle(pre).paddingLeft),
						pageWidth: document.documentElement.scrollWidth,
						viewport: innerWidth,
						animation: getComputedStyle(pre).animationName,
						color: getComputedStyle(pre).color,
						background: getComputedStyle(owner.firstElementChild!)
							.backgroundColor,
					};
				});
			expect(geometry.surface.bottom).toBeLessThanOrEqual(
				geometry.owner.bottom,
			);
			expect(geometry.surface.right).toBeLessThanOrEqual(geometry.owner.right);
			expect(geometry.listScroll).toBeGreaterThan(0);
			expect(geometry.previewScroll).toBeGreaterThan(0);
			expect(geometry.padding).toBe(width <= 400 ? 12 : 16);
			expect(geometry.pageWidth).toBeLessThanOrEqual(geometry.viewport);
			expect(geometry.animation).toBe("none");
			expect(geometry.background).toBe(
				theme === "dark" ? "rgb(15, 15, 15)" : "rgb(255, 255, 255)",
			);
			const listScroll = await page.locator(".files-list").evaluate((node) => {
				node.scrollTop = 90;
				return node.scrollTop;
			});
			await page
				.locator(".files-preview-content")
				.evaluate((node) => (node.scrollTop = 200));
			expect(
				await page.locator(".files-list").evaluate((node) => node.scrollTop),
			).toBe(listScroll);
			await page.screenshot({
				path: info.outputPath(`files-${theme}-${width}.png`),
			});
		});
test("RED source: granted refresh retries the selected failed preview", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1");
	await granted(page);
	let reads = 0;
	await page.route("**/api/resources/*/content*", (route) =>
		++reads === 1
			? route.fulfill({ status: 500, body: "failed" })
			: route.fulfill({ contentType: "text/plain", body: "Recovered preview" }),
	);
	await go();
	await page.getByRole("button", { name: /^retry.txt/ }).click();
	await expect(page.locator(".files-error[role=status]")).toBeVisible();
	await page.getByRole("button", { name: "Refresh granted files" }).click();
	await expect(page.locator(".granted-files")).toContainText(
		"Recovered preview",
	);
});

test("narrow keyboard selection keeps focus in the visible preview", async ({
	page,
}) => {
	const go = await fixture(page, "?width=320");
	await project(page);
	await go();
	await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).focus();
	await page.keyboard.press("Enter");
	await expect(page.locator(".files-preview-content")).toBeFocused();
	await expect(
		page.getByRole("navigation", { name: "Project files", exact: true }),
	).toBeHidden();
	await page.keyboard.press("Shift+Tab");
	expect(
		await page.evaluate(() =>
			document.activeElement?.closest(".files-preview") !== null,
		),
	).toBe(true);
});

test("project file activation focuses the scrollable preview and End reaches its maximum", async ({
	page,
}) => {
	const go = await fixture(page);
	const longText = Array.from(
		{ length: 140 },
		(_, index) => `${index}: ・ ${"long project text ".repeat(8)}`,
	).join("\n");
	await project(page, [entry("long.txt")]);
	await page.route("**/api/projects/*/file?*", (route) =>
		route.fulfill({ json: text(longText) }),
	);
	await go();
	await page.getByRole("button", { name: /^long\.txt(?:\s|$)/ }).click();
	const content = page.locator(".files-preview-content");
	await expect(content).toBeFocused();
	await expect(content).toHaveAttribute("aria-label", "File preview");
	await expect(content).toContainText("・");
	const metrics = await content.evaluate((node) => ({
		max: node.scrollHeight - node.clientHeight,
		overflowY: getComputedStyle(node).overflowY,
	}));
	expect(metrics.max).toBeGreaterThan(0);
	expect(metrics.overflowY).toBe("auto");
	const distanceToEnd = async () =>
		metrics.max - (await content.evaluate((node) => node.scrollTop));
	await page.keyboard.press("End");
	await expect.poll(distanceToEnd).toBeLessThan(2);
	await page.keyboard.press("Home");
	await expect.poll(async () =>
		content.evaluate((node) => node.scrollTop),
	).toBeLessThan(2);
	await expect(
		page.getByRole("region", { name: "Numbered file text", exact: true }),
	).toBeVisible();
});

test("granted UTF-8 file activation focuses the scrollable preview and uses native scroll keys", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1");
	const longText = Array.from(
		{ length: 130 },
		(_, index) => `${index}:  emoji 🌿 ${"granted text ".repeat(9)}`,
	).join("\n");
	await granted(page, [entry("granted-long.txt")]);
	await page.route("**/api/resources/*/content*", (route) =>
		route.fulfill({ contentType: "text/plain; charset=utf-8", body: longText }),
	);
	await go();
	await page
		.getByRole("button", { name: /^granted-long\.txt(?:\s|$)/ })
		.click();
	const content = page.locator(".files-preview-content");
	await expect(content).toBeFocused();
	await expect(content).toContainText(" emoji 🌿");
	const max = await content.evaluate(
		(node) => node.scrollHeight - node.clientHeight,
	);
	expect(max).toBeGreaterThan(0);
	const distanceToEnd = async () =>
		max - (await content.evaluate((node) => node.scrollTop));
	await page.keyboard.press("End");
	await expect.poll(distanceToEnd).toBeLessThan(2);
	await page.keyboard.press("Home");
	await expect.poll(async () =>
		content.evaluate((node) => node.scrollTop),
	).toBeLessThan(2);
	await page.keyboard.press("ArrowDown");
	await expect.poll(async () =>
		content.evaluate((node) => node.scrollTop),
	).toBeGreaterThan(0);
	const afterArrow = await content.evaluate((node) => node.scrollTop);
	await page.keyboard.press("PageDown");
	await expect.poll(async () =>
		content.evaluate((node) => node.scrollTop),
	).toBeGreaterThan(afterArrow);
	const afterPage = await content.evaluate((node) => node.scrollTop);
	await page.keyboard.press("PageUp");
	await expect.poll(async () =>
		content.evaluate((node) => node.scrollTop),
	).toBeLessThan(afterPage);
	await page.keyboard.press("End");
	await expect.poll(distanceToEnd).toBeLessThan(2);
	await page.keyboard.press("ArrowUp");
	await expect.poll(distanceToEnd).toBeGreaterThan(1);
	await page.keyboard.press("Home");
	await expect.poll(async () =>
		content.evaluate((node) => node.scrollTop),
	).toBeLessThan(2);
	await page.keyboard.press("Space");
	await expect.poll(async () =>
		content.evaluate((node) => node.scrollTop),
	).toBeGreaterThan(0);
});

test("project empty text, binary and too-large errors remain distinct", async ({
	page,
}) => {
	const go = await fixture(page);
	await project(page, [
		entry("empty.txt"),
		entry("binary.dat"),
		entry("large.txt"),
	]);
	await page.route("**/api/projects/*/file?*", (route) => {
		const path = new URL(route.request().url()).searchParams.get("path");
		return path === "empty.txt"
			? route.fulfill({ json: text("") })
			: path === "binary.dat"
				? route.fulfill({
						json: {
							text: null,
							binary: true,
							sha256: "b".repeat(64),
							bindingId: "b".repeat(64),
						},
					})
				: route.fulfill({
						status: 413,
						json: {
							error: {
								code: "FILE_TOO_LARGE",
								message: "File exceeds the 1 MiB read limit.",
							},
						},
					});
	});
	await go();
	const preview = page.getByRole("region", { name: "File content" });
	await page.getByRole("button", { name: /^empty\.txt(?:\s|$)/ }).click();
	await expect(preview).toContainText("Empty text file");
	await page.getByRole("button", { name: /^binary\.dat(?:\s|$)/ }).click();
	await expect(preview).toContainText("Binary file");
	await page.getByRole("button", { name: /^large\.txt(?:\s|$)/ }).click();
	await expect(preview.locator(".files-error[role=status]")).toContainText("1 MiB");
	await expect(
		preview.getByRole("button", { name: "Retry" }),
	).toBeVisible();
	await expect(
		page.getByRole("combobox", { name: /granted resource$/ }),
	).toHaveCount(0);
});

test("granted refresh retains folder and preview with independent pending feedback", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1");
	await granted(page, [entry("ok.txt")]);
	await page.route("**/api/resources/*/content*", (route) =>
		route.fulfill({ contentType: "text/plain", body: "Retained granted text" }),
	);
	await go();
	await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
	await expect(
		page.getByRole("region", { name: "File content" }),
	).toContainText("Retained granted text");
	let tree: Route | undefined, file: Route | undefined;
	await page.route("**/api/resources/*/tree*", (route) => {
		tree = route;
	});
	await page.route("**/api/resources/*/content*", (route) => {
		file = route;
	});
	await page.getByRole("button", { name: "Refresh granted files" }).click();
	await expect.poll(() => !!tree && !!file).toBe(true);
	await expect(
		page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }),
	).toBeVisible();
	await expect(
		page.getByRole("region", { name: "File content" }),
	).toContainText("Retained granted text");
	await file!.fulfill({ contentType: "text/plain", body: "Refreshed text" });
	await expect(
		page.getByRole("region", { name: "File content" }),
	).toContainText("Refreshed text");
	await expect(
		page.getByRole("navigation", { name: "Granted files" }).getByRole("status"),
	).toContainText("Refreshing…");
	await tree!.fulfill({
		json: { path: "", entries: [entry("ok.txt")], truncated: false },
	});
	await expect(page.getByRole("status")).toHaveCount(0);
});

test("preferred grant change resets a held directory and invalid preference falls back within thread", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1&preferred=not-owned");
	await granted(page);
	let held: Route | undefined;
	await page.route("**/api/resources/grant-a/tree*", (route) => {
		held = route;
	});
	await go();
	await expect.poll(() => !!held).toBe(true);
	await expect(
		page.getByRole("combobox", { name: /granted resource$/ }),
	).toContainText("Alpha grant");
	await page.getByRole("button", { name: "Prefer Beta grant" }).click();
	await expect(
		page.getByRole("combobox", { name: /granted resource$/ }),
	).toContainText("Beta grant");
	await expect(
		page.getByRole("button", { name: /^empty\.txt(?:\s|$)/ }),
	).toBeVisible();
	await deny(held!);
	await settled(page, held!);
	await expect(page.locator(".files-error[role=status]")).toHaveCount(0);
});

test("project inactive state aborts its read and resumes without stale content", async ({
	page,
}) => {
	const go = await fixture(page);
	await project(page);
	let held: Route | undefined;
	await page.route("**/api/projects/*/file?*", (route) => {
		held = route;
	});
	await go();
	await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
	await expect.poll(() => !!held).toBe(true);
	await page.getByRole("button", { name: "Toggle active" }).click();
	await held!.fulfill({ json: text("Inactive stale result") });
	await settled(page, held!);
	await expect(
		page.getByRole("region", { name: "File content" }),
	).not.toContainText("Inactive stale result");
	await expect(page.locator(".files-message[role=status]")).toHaveCount(0);
	await page.route("**/api/projects/*/file?*", (route) =>
		route.fulfill({ json: text("Resumed file") }),
	);
	await page.getByRole("button", { name: "Toggle active" }).click();
	await expect(
		page.getByRole("region", { name: "File content" }),
	).toContainText("Resumed file");
});

for (const source of ["project", "granted"])
	test(
		"returned folder limits stay explicit without a recursive-search claim: " +
			source,
		async ({ page }) => {
			const go = await fixture(page, source === "granted" ? "?granted=1" : "");
			await project(
				page,
				Array.from({ length: 500 }, (_, i) => entry("file-" + i + ".txt")),
			);
			await granted(page);
			if (source === "granted")
				await page.route("**/api/resources/*/tree*", (route) =>
					route.fulfill({
						json: { path: "", entries: [entry("only-returned.txt")], truncated: true },
					}),
				);
			await go();
			await expect(
				page.getByText(
					source === "project"
						? /up to 500 entries/
						: /limited to 300 entries/,
				),
			).toBeVisible();
			await page
				.getByRole("searchbox", { name: "Filter this folder" })
				.fill("not-returned");
			await expect(
				page.getByText("No matches."),
			).toBeVisible();
		},
	);

async function openNumberedAudit(page: Page, content: string) {
 const go=await fixture(page);
 await project(page,[entry('audit.txt')]);
 await page.route('**/api/projects/*/file?*',route=>route.fulfill({json:text(content)}));
 await go();
 await page.getByRole('button',{name: /^audit\.txt(?:\s|$)/}).click();
 return page.getByRole('region',{name:'Numbered file text'});
}

test('numbered preview audit: pointer copy uses source offsets without gutter characters',async({page,context})=>{
 await context.grantPermissions(['clipboard-read','clipboard-write']);
 const source='alpha start\r\nbeta middle\rgamma end\n';
 const viewport=await openNumberedAudit(page,source);
 await expect(viewport).toBeVisible();
 const points=await page.locator('.files-text-row').evaluateAll(rows=>[0,1].map((index)=>{
  const cell=rows[index].querySelector('.files-text-cell')!;
  const range=document.createRange();range.setStart(cell.firstChild!,index===0?0:4);range.collapse(true);
  const rect=range.getBoundingClientRect();return{x:rect.left+.25,y:rect.top+rect.height/2};
 }));
 await viewport.focus();
 await page.mouse.move(points[0].x,points[0].y);await page.mouse.down();
 await page.mouse.move(points[1].x,points[1].y,{steps:12});await page.mouse.up();
 await page.keyboard.press('Control+c');
 await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe('alpha start\r\nbeta');
 // Gutter gestures cannot become a text selection.
 await page.mouse.click(points[0].x,points[0].y);
 await expect(page.locator('.files-text-selection')).toHaveCount(0);
 const gutter=await page.locator('.files-text-gutter').first().boundingBox();
 await page.mouse.move(gutter!.x+gutter!.width/2,gutter!.y+gutter!.height/2);await page.mouse.down();
 await page.mouse.move(points[1].x,points[1].y,{steps:8});await page.mouse.up();
 await expect(page.locator('.files-text-selection')).toHaveCount(0);
});

test('numbered preview audit: a retained pending read blocks the current Go shortcut',async({page})=>{
 const viewport=await openNumberedAudit(page,'first\nsecond\nthird');
 await expect(viewport).toBeVisible();
 let held:Route|undefined;
 await page.route('**/api/projects/*/file?*',route=>{held=route;});
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect.poll(()=>Boolean(held)).toBe(true);
 await expect(page.getByRole('button',{name:'Go to line',exact:true})).toBeDisabled();
 await viewport.focus();await page.keyboard.press('Control+g');
 await expect(page.getByRole('textbox',{name:'Line number',exact:true})).toHaveCount(0);
 await held!.fulfill({json:text('first\nsecond\nthird')});
 await expect(page.getByRole('button',{name:'Go to line',exact:true})).toBeEnabled();
 await viewport.focus();await page.keyboard.press('Control+g');
 await expect(page.getByRole('textbox',{name:'Line number',exact:true})).toBeFocused();
});

test('numbered preview audit: empty text retains numbered line one and navigation',async({page})=>{
 const viewport=await openNumberedAudit(page,'');
 await expect(page.getByText('Empty text file',{exact:true})).toBeVisible();
 await expect(viewport).toBeVisible();
 await expect(viewport.locator('.files-text-gutter')).toHaveText('1');
 await page.getByRole('button',{name:'Go to line',exact:true}).click();
 await page.getByRole('textbox',{name:'Line number',exact:true}).fill('0');
 await page.getByRole('button',{name:'Go',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Line 1 of 1'})).toBeVisible();
 await expect(viewport).toBeFocused();
});

test('numbered preview audit: scrolling while Go is open preserves the entered line',async({page})=>{
 const viewport=await openNumberedAudit(page,Array.from({length:200},(_,index)=>'line '+(index+1)).join('\n'));
 await expect(viewport).toBeVisible();
 await page.getByRole('button',{name:'Go to line',exact:true}).click();
 const input=page.getByRole('textbox',{name:'Line number',exact:true});
 await input.fill('18');
 await viewport.evaluate(element=>{element.scrollTop=1200;});
 await expect.poll(()=>viewport.locator('.files-text-row').first().getAttribute('data-line')).not.toBe('0');
 await expect(input).toHaveValue('18');
 await expect(input).toBeFocused();
 await page.getByRole('button',{name:'Go',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Line 18 of 200'})).toBeVisible();
});

test('numbered preview audit: Go starts from the top visible line rather than overscan',async({page})=>{
 const viewport=await openNumberedAudit(page,Array.from({length:200},(_,index)=>'line '+(index+1)).join('\n'));
 await expect(viewport).toBeVisible();
 await viewport.evaluate(element=>{element.scrollTop=1200;});
 await expect.poll(()=>viewport.locator('.files-text-row').first().getAttribute('data-line')).not.toBe('0');
 const visible=await viewport.evaluate(element=>{
  const top=element.getBoundingClientRect().top;
  return Number([...element.querySelectorAll<HTMLElement>('.files-text-row')].find(row=>row.getBoundingClientRect().bottom>top)!.dataset.line)+1;
 });
 await page.getByRole('button',{name:'Go to line',exact:true}).click();
 await expect(page.getByRole('textbox',{name:'Line number',exact:true})).toHaveValue(String(visible));
});

declare global {
	interface Window {
		__clipboardFixture: { writes: string[]; failures: number };
	}
}
async function clipboardWrites(page: Page) {
	await page.addInitScript(() => {
		const state = { writes: [] as string[], failures: 0 };
		Object.assign(window, { __clipboardFixture: state });
		const write = navigator.clipboard.writeText.bind(navigator.clipboard);
		navigator.clipboard.writeText = (value: string) => {
			state.writes.push(value);
			return state.failures > 0
				? (state.failures--, Promise.reject(new Error("Clipboard denied")))
				: write(value);
		};
	});
}
const clipboard = (page: Page) =>
	page.evaluate(() => window.__clipboardFixture.writes);

test("an accepted project read copies the exact relative path; failure is retryable", async ({
	page,
}) => {
	await page
		.context()
		.grantPermissions(["clipboard-read", "clipboard-write"]);
	await clipboardWrites(page);
	const go = await fixture(page);
	const spaced = "docs/Guide notes caf\u00e9.md";
	await project(page, [
		{ name: "Guide notes caf\u00e9.md", path: spaced, kind: "file", bytes: 42 },
	]);
	await go();
	const copy = page.getByRole("button", { name: "Copy relative path" });
	await expect(copy).toHaveCount(0);
	await page
		.getByRole("button", { name: /^Guide notes caf\u00e9\.md(?:\s|$)/ })
		.click();
	await expect(copy).toBeVisible();
	expect(await clipboard(page)).toEqual([]);
	await page.evaluate(() => {
		window.__clipboardFixture.failures = 1;
	});
	await copy.click();
	await expect(page.locator(".ui-toast")).toContainText(
		"Copy failed. Try again.",
	);
	await copy.click();
	await expect(copy).toHaveAttribute("title", "Copied");
	expect(await clipboard(page)).toEqual([spaced, spaced]);
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
		spaced,
	);
	await expect(copy).toHaveAttribute("title", "Copy relative path", {
		timeout: 4000,
	});
});

test("an accepted text read copies the exact file contents and retries clipboard failure", async ({
	page,
}) => {
	await page
		.context()
		.grantPermissions(["clipboard-read", "clipboard-write"]);
	await clipboardWrites(page);
	const go = await fixture(page);
	await project(page);
	await go();
	await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
	const copy = page.getByRole("button", { name: "Copy file contents" });
	await expect(copy).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Copy relative path" }),
	).toBeVisible();
	await page.evaluate(() => {
		window.__clipboardFixture.failures = 1;
	});
	await copy.click();
	await expect(page.locator(".ui-toast")).toContainText(
		"Copy failed. Try again.",
	);
	await copy.click();
	await expect(copy).toHaveAttribute("title", "Copied");
	expect(await clipboard(page)).toEqual(["Current file", "Current file"]);
});

test("binary and empty accepted reads still copy the path only", async ({
	page,
}) => {
	await page
		.context()
		.grantPermissions(["clipboard-read", "clipboard-write"]);
	await clipboardWrites(page);
	const go = await fixture(page);
	await project(page, [entry("empty.txt"), entry("blob.bin")]);
	await page.route("**/api/projects/*/file?*", (route) =>
		new URL(route.request().url()).searchParams.get("path") === "empty.txt"
			? route.fulfill({ json: text("") })
			: route.fulfill({
					json: {
						text: null,
						binary: true,
						sha256: "b".repeat(64),
						bindingId: "b".repeat(64),
					},
				}),
	);
	await go();
	const copy = page.getByRole("button", { name: "Copy relative path" });
	await page.getByRole("button", { name: /^empty\.txt(?:\s|$)/ }).click();
	await copy.click();
	await page.getByRole("button", { name: /^blob\.bin(?:\s|$)/ }).click();
	await expect(page.getByRole("region", { name: "File content" })).toContainText(
		"Binary file",
	);
	await copy.click();
	expect(await clipboard(page)).toEqual(["empty.txt", "blob.bin"]);
	await expect(
		page.getByRole("button", { name: "Copy file contents" }),
	).toHaveCount(0);
});

for (const blocker of ["held", "failed", "inactive", "granted"] as const)
	test(`no copy action while the preview is ${blocker}`, async ({ page }) => {
		await page
			.context()
			.grantPermissions(["clipboard-read", "clipboard-write"]);
		await clipboardWrites(page);
		const grantedMode = blocker === "granted";
		const go = await fixture(page, grantedMode ? "?granted=1" : "");
		if (grantedMode) await granted(page);
		else await project(page);
		let held: Route | undefined;
		if (blocker === "held")
			await page.route("**/api/projects/*/file?*", (route) => {
				held = route;
			});
		else if (blocker === "failed")
			await page.route("**/api/projects/*/file?*", (route) =>
				route.fulfill({
					status: 500,
					json: { error: { message: "Read failed" } },
				}),
			);
		await go();
		await page
			.getByRole("button", {
				name: entryName(grantedMode ? "empty.txt" : "ok.txt"),
			})
			.click();
		if (blocker === "held") {
			await expect.poll(() => !!held).toBe(true);
			await expect(
				page.getByRole("button", { name: "Copy relative path" }),
			).toHaveCount(0);
			await held!.fulfill({ json: text() });
			await expect(
				page.getByRole("button", { name: "Copy relative path" }),
			).toBeVisible();
		} else {
			if (blocker === "failed")
				await expect(
					page.locator(".files-error[role=status]"),
				).toContainText("Read failed");
			if (blocker === "inactive")
				await page.getByRole("button", { name: "Toggle active" }).click();
			await expect(
				page.getByRole("button", { name: "Copy relative path" }),
			).toHaveCount(0);
		}
		expect(await clipboard(page)).toEqual([]);
	});

test("same-path refresh hides the copy action until the replacement read settles", async ({
	page,
}) => {
	await page
		.context()
		.grantPermissions(["clipboard-read", "clipboard-write"]);
	await clipboardWrites(page);
	const go = await fixture(page);
	await project(page);
	await go();
	await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
	const copy = page.getByRole("button", { name: "Copy relative path" });
	await expect(copy).toBeVisible();
	let held: Route | undefined;
	await page.route("**/api/projects/*/file?*", (route) => {
		held = route;
	});
	await page.getByRole("button", { name: "Refresh", exact: true }).click();
	await expect.poll(() => !!held).toBe(true);
	await expect(copy).toHaveCount(0);
	expect(await clipboard(page)).toEqual([]);
	await held!.fulfill({ json: text("Refreshed file") });
	await expect(copy).toBeVisible();
	await copy.click();
	expect(await clipboard(page)).toEqual(["ok.txt"]);
});

for (const path of [
	"up/../escape.txt",
	"dir\backslash.txt",
	"C:/absolute.txt",
	"has\tcontrol.txt",
	"has//gap.txt",
])
	test(`no copy action for the unusable path ${JSON.stringify(path)}`, async ({
		page,
	}) => {
		await page
			.context()
			.grantPermissions(["clipboard-read", "clipboard-write"]);
		await clipboardWrites(page);
		const go = await fixture(page);
		const name = "entry-" + path.length + ".txt";
		await project(page, [{ name, path, kind: "file", bytes: 10 }]);
		await go();
		await page.getByRole("button", { name: entryName(name) }).click();
		await expect(
			page.getByRole("region", { name: "File content" }),
		).toContainText("Current file");
		await expect(
			page.getByRole("button", { name: "Copy relative path" }),
		).toHaveCount(0);
		expect(await clipboard(page)).toEqual([]);
	});

test("keyboard reaches the copy controls before the preview body and each key writes once", async ({
	page,
}) => {
	await page
		.context()
		.grantPermissions(["clipboard-read", "clipboard-write"]);
	await clipboardWrites(page);
	const go = await fixture(page, "?width=375");
	await project(page, [
		{
			name: "an-extraordinarily-long-file-name-for-header-layout.txt",
			path: "an-extraordinarily-long-file-name-for-header-layout.txt",
			kind: "file",
			bytes: 10,
		},
	]);
	await go();
	await page
		.getByRole("button", {
			name: /^an-extraordinarily-long-file-name-for-header-layout\.txt(?:\s|$)/,
		})
		.click();
	const copy = page.getByRole("button", { name: "Copy relative path" });
	const contentCopy = page.getByRole("button", { name: "Copy file contents" });
	await expect(copy).toBeVisible();
	await expect(contentCopy).toBeVisible();
	await page.locator(".files-preview-content").focus();
	await page.keyboard.press("Shift+Tab");
	await expect(contentCopy).toBeFocused();
	await page.keyboard.press("Shift+Tab");
	await expect(copy).toBeFocused();
	await page.keyboard.press("Enter");
	await page.keyboard.press("Space");
	expect(await clipboard(page)).toEqual([
		"an-extraordinarily-long-file-name-for-header-layout.txt",
		"an-extraordinarily-long-file-name-for-header-layout.txt",
	]);
	await expect(copy).toBeFocused();
	const surface = page.locator(".files-preview > header");
	expect(
		await surface.evaluate(
			(element) => element.scrollWidth <= element.clientWidth,
		),
	).toBe(true);
});

const projectCalls = (page: Page) =>
	page.evaluate(() => window.__projectPathCalls ?? []);

test("row context menu records a reveal call for the exact relative path and owner", async ({
	page,
}) => {
	const go = await fixture(page, "?bridge=1");
	await project(page);
	await go();
	const row = page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ });
	await row.click({ button: "right" });
	const menu = page.getByRole("menu", { name: "Actions for ok.txt" });
	await expect(menu).toBeVisible();
	await menu.getByRole("menuitem", { name: "Show in File Explorer" }).click();
	await expect.poll(() => projectCalls(page)).toEqual([
		{
			projectId: "project-one",
			threadId: "task-thread",
			path: "ok.txt",
			action: "reveal",
		},
	]);
});

for (const key of ["Shift+F10", "ContextMenu"])
	test("keyboard opens the row file menu: " + key, async ({ page }) => {
		const go = await fixture(page, "?bridge=1");
		await project(page);
		await go();
		const row = page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ });
		await row.focus();
		await page.keyboard.press(key);
		const menu = page.getByRole("menu", { name: "Actions for ok.txt" });
		await expect(menu).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		await expect(row).toBeFocused();
	});

test("blocked program entries disable Open with the reason in the title", async ({
	page,
}) => {
	const go = await fixture(page, "?bridge=1");
	await project(page, [entry("run.ps1"), entry("ok.txt")]);
	await go();
	await page
		.getByRole("button", { name: /^run\.ps1(?:\s|$)/ })
		.click({ button: "right" });
	const menu = page.getByRole("menu", { name: "Actions for run.ps1" });
	const open = menu.getByRole("menuitem", {
		name: "Open with default app",
	});
	await expect(open).toBeDisabled();
	await expect(open).toHaveAttribute(
		"title",
		/Open is turned off for programs and scripts\./,
	);
	await menu.getByRole("menuitem", { name: "Show in File Explorer" }).click();
	await expect.poll(() => projectCalls(page)).toEqual([
		{
			projectId: "project-one",
			threadId: "task-thread",
			path: "run.ps1",
			action: "reveal",
		},
	]);
});

test("a folder row offers Open folder and records the open action", async ({
	page,
}) => {
	const go = await fixture(page, "?bridge=1");
	await project(page);
	await go();
	await page
		.getByRole("button", { name: /^next(?:\s|$)/ })
		.click({ button: "right" });
	const menu = page.getByRole("menu", { name: "Actions for next" });
	await expect(
		menu.getByRole("menuitem", { name: "Open folder" }),
	).toBeVisible();
	await menu.getByRole("menuitem", { name: "Open folder" }).click();
	await expect.poll(() => projectCalls(page)).toEqual([
		{
			projectId: "project-one",
			threadId: "task-thread",
			path: "next",
			action: "open",
		},
	]);
});

test("a rejected host call reports one error toast and no retry loop", async ({
	page,
}) => {
	const go = await fixture(page, "?bridge=1&bridge-fail=open");
	await project(page);
	await go();
	await page
		.getByRole("button", { name: /^ok\.txt(?:\s|$)/ })
		.click({ button: "right" });
	const menu = page.getByRole("menu", { name: "Actions for ok.txt" });
	await menu.getByRole("menuitem", { name: "Open with default app" }).click();
	await expect(page.locator(".ui-toast[role=alert]")).toContainText(
		"Windows could not open this file. No application is registered.",
	);
	await expect(page.locator(".ui-toast[role=alert]")).toHaveCount(1);
});

test("the header File actions menu acts on the selected file", async ({
	page,
}) => {
	const go = await fixture(page, "?bridge=1");
	await project(page);
	await go();
	await page.getByRole("button", { name: /^ok\.txt(?:\s|$)/ }).click();
	await page.getByRole("button", { name: "File actions" }).click();
	await page
		.getByRole("menuitem", { name: "Show in File Explorer" })
		.click();
	await expect.poll(() => projectCalls(page)).toEqual([
		{
			projectId: "project-one",
			threadId: "task-thread",
			path: "ok.txt",
			action: "reveal",
		},
	]);
});

test("without a desktop bridge the row keeps the native context menu", async ({
	page,
}) => {
	const go = await fixture(page);
	await project(page);
	await go();
	await page
		.getByRole("button", { name: /^ok\.txt(?:\s|$)/ })
		.click({ button: "right" });
	await expect(page.getByRole("menu")).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "File actions" }),
	).toHaveCount(0);
});

test("granted resources never show the local-host file menu", async ({
	page,
}) => {
	const go = await fixture(page, "?granted=1&bridge=1");
	await granted(page, [entry("empty.txt")]);
	await go();
	await page
		.getByRole("button", { name: /^empty\.txt(?:\s|$)/ })
		.click({ button: "right" });
	await expect(page.getByRole("menu")).toHaveCount(0);
	expect(await projectCalls(page)).toEqual([]);
	});


const launchEntries = () => [
	{
		name: "next",
		path: "next",
		kind: "directory",
		terminalDirectoryProof: "proof-next",
	},
	{ name: "ok.txt", path: "ok.txt", kind: "file", bytes: 10 },
];
async function launchMocks(page: Page) {
	await page.route("**/api/projects/*/files?*", (route) =>
		route.fulfill({
			json: { bindingId: "b".repeat(64), entries: launchEntries(), terminalDirectoryProof: "proof-root" },
		}),
	);
	await page.route("**/api/projects/*/file?*", (route) =>
		route.fulfill({ json: text() }),
	);
}

test("directory terminal launch: toolbar and row actions call the coordinator once with each directory's own proof", async ({
	page,
}) => {
	const go = await fixture(page);
	await launchMocks(page);
	await go();
	const toolbar = page.getByRole("button", {
		name: "Open terminal here",
		exact: true,
	});
	await expect(toolbar).toBeVisible();
	const rowAction = page.getByRole("button", {
		name: "Open terminal here: next",
	});
	await expect(rowAction).toBeVisible();
	await rowAction.click();
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					(window as unknown as { __terminalLaunches?: unknown[] })
						.__terminalLaunches?.length ?? 0,
			),
		)
		.toBe(1);
	const launch = await page.evaluate(
		() =>
			(window as unknown as { __terminalLaunches: { dir: unknown }[] })
				.__terminalLaunches[0],
	);
	expect(launch).toMatchObject({
		projectId: "project-one",
		threadId: "task-thread",
		dir: { path: "next", proof: "proof-next" },
	});
	await toolbar.click();
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					(window as unknown as { __terminalLaunches?: unknown[] })
						.__terminalLaunches?.length ?? 0,
			),
		)
		.toBe(2);
	const root = await page.evaluate(
		() =>
			(
				window as unknown as {
					__terminalLaunches: { dir: { path: string; proof: string } }[];
				}
			).__terminalLaunches[1],
	);
	expect(root.dir).toMatchObject({ path: "", proof: "proof-root" });
});

test("directory terminal launch failure stays scoped to the files surface and the retry reopens", async ({
	page,
}) => {
	const go = await fixture(page, "?launch-fail");
	await launchMocks(page);
	await go();
	await page
		.getByRole("button", { name: "Open terminal here: next" })
		.click();
	await expect(page.locator(".files-error[role=alert]")).toContainText(
		"Placement refused",
	);
	await page.getByRole("button", { name: "Retry opening" }).click();
	await expect(page.locator(".files-error[role=alert]")).toHaveCount(0);
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					(window as unknown as { __terminalLaunches?: unknown[] })
						.__terminalLaunches?.length ?? 0,
			),
		)
		.toBe(2);
});

test("attach-only terminal reads the owning session and never posts a new start", async ({
	page,
}) => {
	const go = await fixture(page, "?attach=1");
	let posts = 0;
	await page.route("**/api/terminals", (route) => {
		posts++;
		route.fulfill({
			status: 500,
			json: { error: { message: "Start must not be posted" } },
		});
	});
	await page.route("**/api/terminals/term-attach?*", (route) =>
		route.fulfill({
			json: {
				id: "term-attach",
				projectId: "project-one",
				threadId: "task-thread",
				output: "attached output",
				start: 0,
				cursor: 15,
				exited: false,
				exitCode: null,
			},
		}),
	);
	await go();
	await expect(page.locator(".live-terminal")).toBeVisible();
	await expect(
		page.locator(".live-terminal .panel-toolbar [role=status]"),
	).toContainText("Running");
	expect(posts).toBe(0);
});

test("attach-only terminal surfaces a denied attach instead of falling back to a new start", async ({
	page,
}) => {
	const go = await fixture(page, "?attach=1");
	let posts = 0;
	await page.route("**/api/terminals", (route) => {
		posts++;
		route.fulfill({
			status: 500,
			json: { error: { message: "Start must not be posted" } },
		});
	});
	await page.route("**/api/terminals/term-attach?*", (route) => deny(route));
	await go();
	await expect(page.locator(".live-terminal .error-text")).toContainText(
		"Denied",
	);
	expect(posts).toBe(0);
});
// --- #1664 GitHub permalink ---------------------------------------------------
const readyLink = {
	state: "ready",
	url:
		"https://github.com/acme/widgets/blob/" +
		"c".repeat(40) +
		"/ok.txt",
	commit: "c".repeat(40),
	repository: "acme/widgets",
	upstream: "origin/main",
	path: "ok.txt",
};
async function githubLink(
	page: Page,
	respond: (path: string | null) => { status?: number; json: unknown } | "hold",
	held: Route[] = [],
) {
	await page.route("**/api/projects/*/file/github-link*", (route) => {
		const path = new URL(route.request().url()).searchParams.get("path");
		const result = respond(path);
		if (result === "hold") held.push(route);
		else route.fulfill({ status: result.status ?? 200, json: result.json });
	});
}
async function openOkSetup(page: Page) {
	const go = await fixture(page);
	await project(page, [entry("ok.txt"), entry("other.txt")]);
	return go;
}
async function openFile(page: Page) {
	await page.getByRole("button", { name: "ok.txt 10 B file", exact: true }).click();
	await expect(
		page.getByRole("region", { name: "File content" }),
	).toContainText("Current file");
}
const permalinkButton = (page: Page) =>
	page.getByRole("button", { name: "Copy GitHub permalink" });

test.describe("GitHub permalink", () => {
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });
	test.beforeEach(async ({ page }) => {
		// Fail on any request leaving the fixture (Vite) origin.
		await page.route(/^https?:\/\//, (route) => {
			const url = new URL(route.request().url());
			if (url.host !== new URL(page.url() || "http://localhost").host)
				return route.abort("failed");
			return route.continue();
		});
	});

	test("ready link copies the commit-pinned URL and shows the success note", async ({
		page,
	}) => {
		const go = await openOkSetup(page);
		await githubLink(page, () => ({ json: readyLink }));
		await go();
		await openFile(page);
		const button = permalinkButton(page);
		await expect(button).toBeVisible();
		await expect.poll(() => button.getAttribute("aria-disabled")).toBeNull();
		await button.click();
		await expect(page.locator(".files-permalink-note")).toContainText(
			"Copied link to ccccccc on origin/main (last fetch). People need access to acme/widgets to open it.",
		);
		expect(
			await page.evaluate(() => navigator.clipboard.readText()),
		).toBe(readyLink.url);
	});

	const reasons: [string, Record<string, unknown>, string][] = [
		["detached-head", {}, "No GitHub link: HEAD is detached. Check out a branch."],
		["unborn-head", {}, "No GitHub link: this branch has no commits yet."],
		[
			"no-upstream",
			{ detail: { branch: "main" } },
			"No GitHub link: no fetched origin branch for main.",
		],
		[
			"upstream-not-origin",
			{},
			"No GitHub link: this branch tracks a remote other than origin.",
		],
		[
			"not-on-upstream",
			{ detail: { commit: "c".repeat(40), upstream: "origin/main" } },
			"No GitHub link: commit ccccccc isn’t on origin/main yet. Push, then fetch.",
		],
		["untracked", {}, "No GitHub link: this file isn’t committed."],
		[
			"not-regular-file",
			{},
			"No GitHub link: links are only available for regular files.",
		],
		[
			"changed",
			{},
			"No GitHub link: this file differs from the committed version.",
		],
		["binary", {}, "No GitHub link: only text files can be linked."],
		["not-utf8", {}, "No GitHub link: only text files can be linked."],
		[
			"preview-stale",
			{},
			"No GitHub link: the file changed. Refresh and try again.",
		],
		[
			"changed-during-check",
			{},
			"No GitHub link: the file changed. Refresh and try again.",
		],
	];
	for (const [reason, extra, note] of reasons)
		test("unavailable " + reason + " shows the exact note", async ({ page }) => {
			const go = await openOkSetup(page);
			await githubLink(page, () => ({
				json: { state: "unavailable", reason, ...extra },
			}));
			await go();
			await openFile(page);
			const button = permalinkButton(page);
			await expect.poll(() => button.getAttribute("aria-disabled")).toBe("true");
			await button.click({ force: true });
			await expect(page.locator(".files-permalink-note")).toContainText(note);
		});

	for (const hidden of ["no-origin", "origin-not-github"])
		test("hidden for " + hidden, async ({ page }) => {
			const go = await openOkSetup(page);
			await githubLink(page, () => ({
				json: { state: "unavailable", reason: hidden },
			}));
			await go();
			await openFile(page);
			await expect(permalinkButton(page)).toHaveCount(0);
		});

	test("404 route hides the control for the session", async ({ page }) => {
		const go = await openOkSetup(page);
		await githubLink(page, () => ({ status: 404, json: { error: { message: "x" } } }));
		await go();
		await openFile(page);
		await expect(permalinkButton(page)).toHaveCount(0);
	});

	test("check-failed note offers a user-initiated Retry", async ({ page }) => {
		let calls = 0;
		const go = await openOkSetup(page);
		await githubLink(page, () => {
			calls++;
			return { status: 500, json: { error: { message: "boom" } } };
		});
		await go();
		await openFile(page);
		const button = permalinkButton(page);
		await expect.poll(() => button.getAttribute("aria-disabled")).toBe("true");
		await button.click({ force: true });
		const note = page.locator(".files-permalink-note");
		await expect(note).toContainText("Couldn’t check the GitHub link.");
		await expect(note.getByRole("button", { name: "Retry" })).toBeVisible();
		await githubLink(page, () => ({ json: readyLink }));
		await note.getByRole("button", { name: "Retry" }).click();
		expect(calls).toBeGreaterThan(0);
		await expect.poll(() => button.getAttribute("aria-disabled")).toBeNull();
	});

	test("stale response for a previous file is never shown or copied", async ({
		page,
	}) => {
		const held: Route[] = [];
		let aDone = false;
		const go = await openOkSetup(page);
		await page.route("**/api/projects/*/file/github-link*", async (route) => {
			const path = new URL(route.request().url()).searchParams.get("path");
			if (path === "ok.txt" && !aDone) {
				held.push(route);
				return;
			}
			return route.fulfill({
				json: {
					...readyLink,
					path,
					commit: "d".repeat(40),
					url:
						"https://github.com/acme/widgets/blob/" +
						"d".repeat(40) +
						"/" +
						path,
				},
			});
		});
		await go();
		await openFile(page);
		await expect.poll(() => held.length > 0).toBe(true);
		await page.getByRole("button", { name: "other.txt 10 B file", exact: true }).click();
		aDone = true;
		for (const r of held.splice(0)) await r.fulfill({ json: readyLink });
		const button = permalinkButton(page);
		await expect.poll(() => button.getAttribute("aria-disabled")).toBeNull();
		await button.click();
		await expect(page.locator(".files-permalink-note")).toContainText(
			"Copied link to ddddddd",
		);
		expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
			"other.txt",
		);
	});

	test("clipboard rejection shows the failure note", async ({ page }) => {
		const go = await openOkSetup(page);
		await githubLink(page, () => ({ json: readyLink }));
		await go();
		await openFile(page);
		await page.evaluate(() => {
			Object.defineProperty(navigator.clipboard, "writeText", {
				configurable: true,
				value: () =>
					Promise.reject(new DOMException("denied", "NotAllowedError")),
			});
		});
		const button = permalinkButton(page);
		await expect.poll(() => button.getAttribute("aria-disabled")).toBeNull();
		await button.click();
		await expect(page.locator(".files-permalink-note")).toContainText(
			"Copy failed. Try again.",
		);
	});

	test("keyboard: Tab reaches the button, Enter copies", async ({ page }) => {
		const go = await openOkSetup(page);
		await githubLink(page, () => ({ json: readyLink }));
		await go();
		await openFile(page);
		const button = permalinkButton(page);
		await expect.poll(() => button.getAttribute("aria-disabled")).toBeNull();
		await button.focus();
		await page.keyboard.press("Enter");
		await expect(page.locator(".files-permalink-note")).toContainText(
			"Copied link to ccccccc",
		);
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
			readyLink.url,
		);
	});

	test("reduced motion: no transitions on the permalink controls", async ({
		page,
	}) => {
		await page.emulateMedia({ reducedMotion: "reduce" });
		const go = await openOkSetup(page);
		await githubLink(page, () => ({ json: readyLink }));
		await go();
		await openFile(page);
		const button = permalinkButton(page);
		await expect.poll(() => button.getAttribute("aria-disabled")).toBeNull();
		const durations = await page.locator(".files-permalink-wrap").evaluate((el) =>
			getComputedStyle(el).transitionDuration,
		);
		for (const d of durations.split(","))
			expect(parseFloat(d)).toBeLessThanOrEqual(0.00001);
	});

	test("360px: Download collapses to an icon with an accessible name", async ({
		page,
	}) => {
		const go = await fixture(page, "?width=360");
		await project(page, [entry("ok.txt")]);
		await githubLink(page, () => ({ json: readyLink }));
		await go();
		await openFile(page);
		const button = permalinkButton(page);
		await expect.poll(() => button.getAttribute("aria-disabled")).toBeNull();
		await expect(button).toHaveAccessibleName(/Copy GitHub permalink/);
		const actions = page.locator(".files-preview-actions");
		await expect(actions).not.toContainText("Download");
	});
});
