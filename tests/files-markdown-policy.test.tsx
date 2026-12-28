import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FileReferenceContext } from "../apps/web/src/FileReference";
import { Markdown, type MarkdownPolicy } from "../apps/web/src/Markdown";
import { mendTail, parseInline } from "../apps/web/src/markdown-inline";

const render = (text: string, policy?: MarkdownPolicy) =>
	renderToStaticMarkup(createElement(Markdown, { text, policy }));

const SAMPLE = [
	"# Heading One",
	"",
	"A **bold** word and `code`, [site](https://example.com),",
	"[local](docs/GUIDE.md#setup) and ![pic](media/a.png).",
	"",
	"## Heading One",
	"",
	"- first",
	"- second",
	"",
	"```",
	"const x = 1;",
	"```",
].join("\n");

vi.mock("../apps/web/src/FileReference", async () => {
	const { createContext, createElement } = await import("react");
	return { FileReferenceContext: createContext(null), FileReferenceNode: ({ raw }: { raw: string }) => createElement("mark", {}, raw) };
});

it("keeps the default reply surface unchanged without a policy", () => {
	const html = render(SAMPLE);
	// Headings carry no ids or focusability: assistant replies are unchanged.
	expect(html).toContain("<h1>Heading One</h1>");
	expect(html).toContain("<h2>Heading One</h2>");
	expect(html).not.toContain("tabindex");
	expect(html).not.toContain('id="');
	// HTTP links keep the established external anchor treatment.
	expect(html).toContain(
		'<a href="https://example.com" target="_blank" rel="noreferrer">site</a>',
	);
	// Local targets read as their name and are never an address.
	expect(html).toContain('<span title="docs/GUIDE.md#setup">local</span>');
	expect(html).toContain('<span title="media/a.png">pic</span>');
});

it("invokes opt-in policy callbacks only for local references", () => {
	const links: Array<{ target: string; label: string }> = [];
	const images: Array<{ target: string; alt: string }> = [];
	const policy: MarkdownPolicy = {
		headingId: (text) => `art-${text.toLowerCase().replaceAll(" ", "-")}`,
		link: (target, label) => {
			links.push({ target, label });
			return createElement("button", { type: "button" }, `L:${target}`);
		},
		image: (target, alt) => {
			images.push({ target, alt });
			return createElement("span", {}, `I:${target}`);
		},
	};
	const html = render(SAMPLE, policy);
	expect(html).toContain('<h1 id="art-heading-one" tabindex="-1">');
	expect(html).toContain('<h2 id="art-heading-one" tabindex="-1">');
	expect(html).toContain('type="button">L:docs/GUIDE.md#setup</button>');
	expect(html).toContain("<span>I:media/a.png</span>");
	expect(html).toContain(
		'<a href="https://example.com" target="_blank" rel="noreferrer">site</a>',
	);
	expect(links).toEqual([{ target: "docs/GUIDE.md#setup", label: "local" }]);
	expect(images).toEqual([{ target: "media/a.png", alt: "pic" }]);
});

it("renders local references as text when their callback is absent", () => {
	const html = render("[a](x.md) and ![b](y.png)", {
		link: (target) => createElement("b", {}, target),
	});
	expect(html).toContain("<b>x.md</b>");
	expect(html).toContain("![b](y.png)");
});

const inner = (text: string) => render(text).replace(/^<div class="[^"]*">|<\/div>$/g, "");
const web = (url: string, label = url) =>
	`<a href="${url}" target="_blank" rel="noreferrer">${label}</a>`;

it.each<[string, string, string]>([
	["italic", "*a* and _b_", "<p><em>a</em> and <em>b</em></p>"],
	["bold and italic", "***a*** **b *c***", "<p><em><strong>a</strong></em> <strong>b <em>c</em></strong></p>"],
	["struck", "~~a~~ ~b~", "<p><del>a</del> ~b~</p>"],
	["products and globs", "2*3*4 and src/**/*.ts, *.md, *.js", "<p>2*3*4 and src/**/*.ts, *.md, *.js</p>"],
	["names in code", "snake_case_name, __init__.py, src/_a_.ts", "<p>snake_case_name, __init__.py, src/_a_.ts</p>"],
	["escaped marks", "5 \\* 3 and \\_x\\_", "<p>5 * 3 and _x_</p>"],
	["Windows paths", "C:\\Users\\me and \\\\server", "<p>C:\\Users\\me and \\\\server</p>"],
	["a backslash in code", "`C:\\` b", "<p><code>C:\\</code> b</p>"],
	["code with backticks", "`` a`b ``", "<p><code>a`b</code></p>"],
	["a bare address", "See https://a.b/c_d?e=1, ok.", `<p>See ${web("https://a.b/c_d?e=1")}, ok.</p>`],
	["an address in marks", "(https://a.b/x_(y)) <https://a.b>", `<p>(${web("https://a.b/x_(y)")}) ${web("https://a.b")}</p>`],
	["link title and brackets", '[a](https://a.b "T") [b](https://a.b/(c))', `<p>${web("https://a.b", "a")} ${web("https://a.b/(c)", "b")}</p>`],
	["mail", "[a](mailto:a@b.c)", `<p>${web("mailto:a@b.c", "a")}</p>`],
	["unsafe addresses", "[a](javascript:x) [b](data:x) [c](file:///x)", "<p>[a](javascript:x) [b](data:x) [c](file:///x)</p>"],
	["HTML", "<b>a</b><br>", "<p>&lt;b&gt;a&lt;/b&gt;&lt;br&gt;</p>"],
	["a file link", "[a](./src/a.ts#L3)", '<p><span title="./src/a.ts#L3">a</span></p>'],
	["quotes", "> a\n> > b\n\nc", "<blockquote><p>a</p><blockquote><p>b</p></blockquote></blockquote><p>c</p>"],
	["rules", "a\n\n---\n* * *\nb", "<p>a</p><hr/><hr/><p>b</p>"],
	["footnotes", "a[^1]\n\n[^1]: b", '<p>a<sup>1</sup></p><p class="markdown-footnote"><sup>1</sup> b</p>'],
	["line breaks", "a\nb", "<p>a\nb</p>"],
	["steps that all say 1", "1. a\n\n   more\n\n1. b", '<ol class="markdown-list" start="1"><li><p>a</p><p>more</p></li><li>b</li></ol>'],
	["a list in a quote", "> - a\n> - b", '<blockquote><ul class="markdown-list"><li>a</li><li>b</li></ul></blockquote>'],
	["paths that look escaped", "C:\\_foo\\*bar\\*, C:\\#dir, (C:\\_x), \\\\server\\_share and snake\\_case", "<p>C:\\_foo\\*bar\\*, C:\\#dir, (C:\\_x), \\\\server\\_share and snake_case</p>"],
	["powers", "2**3 and x**2 + y**2, a**b**c", "<p>2**3 and x**2 + y**2, a<strong>b</strong>c</p>"],
	["a picture that is a link", "[![build](https://a.b/i.svg)](https://a.b) [![](i.png)](https://a.b)", `<p>${web("https://a.b", "build")} ${web("https://a.b", "Image")}</p>`],
])("renders %s", (_name, text, html) => {
	expect(inner(text)).toBe(html);
});

it("keeps code inside its step and removes the indent", () => {
	const html = inner("1. a\n\n   ```\n   x\n     y\n\n   z\n   ```\n2. b");
	expect(html.match(/<ol/g)).toHaveLength(1);
	expect(html).toContain("<code>x\n  y\n\nz\n</code>");
	expect(html).toContain("<li>b</li>");
});

it.each([
	["1. x\n   ```make\n   all:\n   \techo\n   ```", "all:\n\techo\n"],
	["- x\n\t```\n\t\ta\tb\n\t```", "\ta\tb\n"],
	["- x\n  - y\n    - z\n      ```\n      if:\n      \ta\n        b\n      ```", "if:\n\ta\n  b\n"],
	["- ```\n  a\n  \tb\n  ```", "a\n\tb\n"],
])("keeps the tabs of code in a step %#", (text, code) => {
	expect(inner(text)).toContain(`<code>${code}</code>`);
});

it("nests a list that is indented with a tab", () => {
	expect(inner("1. a\n\t- b")).toContain('<li>a<ul class="markdown-list"><li>b</li></ul></li>');
});

it("opens every file link of a long answer", () => {
	const count = (text: string) => (renderToStaticMarkup(createElement(FileReferenceContext.Provider, { value: {} as never }, createElement(Markdown, { text }))).match(/<mark>/g) ?? []).length;
	const links = Array.from({ length: 60 }, (_, i) => `[src/f${i}.ts](src/f${i}.ts)`).join(" ");
	expect(count(links)).toBe(60);
	expect(count(`${links.replaceAll("](", "](https://a.b/")} \`src/real.ts\``)).toBe(1);
});

it("shows a mail address as text in the desktop window", () => {
	vi.stubGlobal("harnessDesktop", { openExternal: async () => {} });
	try {
		expect(inner("[Ann](mailto:a@b.c?subject=x) [a@b.c](mailto:a@b.c)")).toBe("<p>Ann (a@b.c) a@b.c</p>");
	} finally {
		vi.unstubAllGlobals();
	}
});

it("survives an open mark before very many pieces", () => {
	expect(parseInline(`**${"`a` ".repeat(200_000)}`).length).toBeGreaterThan(200_000);
});

it("shows tasks as boxes and web images as links that load nothing", () => {
	const tasks = inner("- [ ] a\n- [x] b");
	expect(tasks).toContain('aria-label="Open"/>a');
	expect(tasks).toContain('checked=""');
	const image = inner("![A cat](https://a.b/c.png)");
	expect(image).not.toContain("<img");
	expect(image).toMatch(/<a class="markdown-image-link" href="https:\/\/a\.b\/c\.png".*A cat<\/a>/);
});

it("reads short separators and keeps a row with an extra cell in the table", () => {
	const html = inner("| A | B |\n|-|-|\n| x | y |\n| x | y | z |\n| v | w |");
	expect(html.match(/<tr>/g)).toHaveLength(4);
	expect(html).toContain("y | z</td>");
});

it.each([
	["a **bo", "a **bo**"],
	["a **bold*", "a **bold**"],
	["a **", "a "],
	["a `co", "a `co`"],
	["see [docs](https://a.", "see docs"],
	["see [do", "see do"],
	["x\n- ", "x\n"],
	["x\n\n| A | B", "x\n\n| A | B\n| --- | --- |"],
	["| A | B |\n|--", "| A | B |\n| --- | --- |"],
	["```\na **b", "```\na **b"],
	["2 * 3", "2 * 3"],
	["Use array[i", "Use array[i"],
	["arr[0](", "arr[0]("],
	["word[docs](https://a.", "worddocs"],
	["is 2**3", "is 2**3"],
	["2**3 is **bo", "2**3 is **bo**"],
	["done **a** b", "done **a** b"],
])("completes a half-written %j", (text, mended) => {
	expect(mendTail(text)).toBe(mended);
});

it("never shows a mark while an answer arrives letter by letter", () => {
	const answer = "Use **bold words** and `some code`, see [the docs](https://a.b/c).\n\n| A | B |\n|---|---|\n| 1 | 2 |";
	for (let end = 1; end <= answer.length; end++) {
		const html = renderToStaticMarkup(createElement(Markdown, { text: answer.slice(0, end), streaming: true }));
		expect(html.replace(/<[^>]+>/g, ""), answer.slice(0, end)).not.toMatch(/\*\*|`|\]\(|\|/);
	}
});

it.each(["*", "_", "[", "`", ">", "~", "**a ", "*a **b ", "[a](", "![", "> ", "- ", "`a``b", "_a ", "http://", "[a]", "1. ", "\\"])("stays fast on 100 KB of %j", (mark) => {
	const text = mark.repeat(Math.ceil(100_000 / mark.length));
	const started = performance.now();
	parseInline(text);
	render(text);
	render(`${text}\nb`);
	mendTail(text);
	render(`${mark.trimEnd()}\n`.repeat(20_000));
	expect(performance.now() - started).toBeLessThan(4000);
});
