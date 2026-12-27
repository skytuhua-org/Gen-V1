import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { GitHistory, relative } from "../apps/web/src/GitHistory.tsx";
import { DEFAULT_PREFERENCES } from "../packages/contracts/preferences.ts";

const preferences = DEFAULT_PREFERENCES;

it("renders the loading list, single toolbar and refresh control before data", () => {
	const html = renderToStaticMarkup(
		createElement(GitHistory, {
			base: "/api/projects/p1",
			query: new URLSearchParams(),
			preferences,
		}),
	);
	expect(html).toContain("Git history");
	expect(html).toContain("Refresh history");
	expect(html).toContain("Loading commits");
	expect(html).toContain("panel-empty");
});

it("ages commits with bounded relative buckets", () => {
	expect(relative(new Date(Date.now() - 30_000).toISOString())).toBe("just now");
	expect(relative(new Date(Date.now() - 5 * 60_000).toISOString())).toBe("5 minutes ago");
	expect(relative(new Date(Date.now() - 3 * 3_600_000).toISOString())).toBe("3 hours ago");
	expect(relative(new Date(Date.now() - 2 * 86_400_000).toISOString())).toBe("2 days ago");
	expect(relative("not-a-date")).toBe("");
});
