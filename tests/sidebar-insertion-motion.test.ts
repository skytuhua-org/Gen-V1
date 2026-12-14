import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Static contract assertions for the #1187 C1 row-insertion motion lane:
// a thread row inserted into an already-loaded list mounts with ui-item-in
// at the insert duration, the first loaded list is priming (never animated),
// and reduced motion falls back to opacity-only at the press duration.
const sidebar = readFileSync(
	new URL("../apps/web/src/sidebar-context.css", import.meta.url),
	"utf8",
);
const shell = readFileSync(
	new URL("../apps/web/src/ShellSidebar.tsx", import.meta.url),
	"utf8",
);
const tokens = readFileSync(
	new URL("../packages/ui-shell/tokens.css", import.meta.url),
	"utf8",
);
const styles = readFileSync(
	new URL("../apps/web/src/styles.css", import.meta.url),
	"utf8",
);

const block = (selector: string): string => {
	const start = sidebar.indexOf(selector);
	if (start < 0) return "";
	const open = sidebar.indexOf("{", start);
	const close = sidebar.indexOf("}", open);
	return sidebar.slice(open + 1, close);
};

describe("sidebar thread-row insertion motion (spec C1)", () => {
	it("rows marked as genuine insertions mount their thread-item with ui-item-in at the insert token", () => {
		const arrival = block(
			".sidebar .sidebar-thread-row[data-arrival='true'] .thread-item",
		);
		expect(arrival).toContain(
			"animation: ui-item-in var(--ui-motion-insert) var(--ui-ease-enter)",
		);
	});

	it("the insert token resolves to the normative 180ms and ui-item-in is the shared entrance keyframe", () => {
		expect(tokens).toMatch(/--ui-motion-insert:\s*180ms/);
		expect(styles).toContain("@keyframes ui-item-in");
	});

	it("the host only marks rows inserted after the first loaded list primed the known set", () => {
		expect(shell).toContain("insertedSidebarThreads");
		expect(shell).toContain("knownSidebarThreads");
		// Priming is gated on `loaded` so the empty-then-populated startup
		// never animates the whole list.
		expect(shell).toMatch(
			/if \(!loaded\) return;[\s\S]*knownSidebarThreads\.current === null/,
		);
		// Bookkeeping must run in a layout effect, never in render: abandoned
		// concurrent renders must not consume insertion marks for rows that
		// never committed (#4547).
		expect(shell).toMatch(/useLayoutEffect\(\(\) => \{[\s\S]*knownSidebarThreads/);
		// Insertion marks are cleared when the mount animation ends so later
		// reparenting remounts never replay the insertion (#4547).
		expect(shell).toContain("event.animationName === 'ui-item-in'");
		// Reduced motion substitutes ui-popover-fade for ui-item-in on insertion
		// rows (sidebar-context.css), and animationend reports the substitute —
		// the clearing must accept both names or reduced-motion users keep
		// replaying the insertion on every reparenting remount (#4547 review).
		expect(shell).toContain("event.animationName === 'ui-popover-fade'");
		expect(shell).toContain('insertedSidebarThreads.current.delete(item.id)');
		// Rows bind the attribute from the insertion set, excluding leaving ghosts.
		expect(shell).toMatch(
			/data-arrival=\{!leavingGhost && insertedSidebarThreads\.current\.has\(item\.id\) \? 'true' : undefined\}/,
		);
	});

	it("reduced motion falls back to opacity-only at the press duration, never the translating entrance", () => {
		const rmStart = sidebar.indexOf("@media (prefers-reduced-motion: reduce)");
		const rm = sidebar.slice(rmStart);
		expect(rm).toContain(
			".sidebar .sidebar-thread-row[data-arrival='true'] .thread-item",
		);
		const rmBlock = rm.slice(
			rm.indexOf(
				".sidebar .sidebar-thread-row[data-arrival='true'] .thread-item",
			),
		);
		expect(rmBlock).toContain("animation-name: ui-popover-fade");
		expect(rmBlock).toContain("animation-duration: var(--ui-motion-press)");
		expect(tokens).toMatch(/--ui-motion-press:\s*80ms/);
	});
});
