import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Static contract assertions for the #1187 S7 selection-slide deviation repair:
// the sidebar thread-row selection indicator must transition at the normative
// status duration (160ms), not the hover token (120ms), while hover timing on
// unselected rows stays untouched.
const sidebar = readFileSync(
	new URL("../apps/web/src/sidebar-context.css", import.meta.url),
	"utf8",
);
const tokens = readFileSync(
	new URL("../packages/ui-shell/tokens.css", import.meta.url),
	"utf8",
);

const block = (selector: string): string => {
	const start = sidebar.indexOf(selector);
	if (start < 0) return "";
	const open = sidebar.indexOf("{", start);
	const close = sidebar.indexOf("}", open);
	return sidebar.slice(open + 1, close);
};

describe("sidebar thread-row selection motion (spec S7)", () => {
	it("rows carrying the selection indicator transition at the normative status duration", () => {
		const active = block(".sidebar-thread-row.active {");
		expect(active).toContain("transition-duration:var(--ui-motion-status)");
	});

	it("the normative status token resolves to 160ms and the hover token to 120ms", () => {
		expect(tokens).toMatch(/--ui-motion-status:\s*160ms/);
		expect(tokens).toMatch(/--ui-motion-hover:\s*120ms/);
	});

	it("the base row transition keeps the hover token so unselected-row hover timing is unchanged (C6)", () => {
		const base = block(".sidebar-thread-row {");
		expect(base).toContain(
			"transition:background-color var(--ui-motion-hover)",
		);
		expect(base).not.toContain("transition-duration");
	});

	it("the active rule follows the equally specific hover rule, so hover never repaints an active row", () => {
		const hover = sidebar.indexOf(".sidebar-thread-row:hover {");
		expect(hover).toBeGreaterThan(-1);
		expect(sidebar.indexOf(".sidebar-thread-row.active {")).toBeGreaterThan(hover);
	});
});
