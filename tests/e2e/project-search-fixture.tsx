import { ProjectFiles } from "../../apps/web/src/files/ProjectFiles";
import { GrantedFiles } from "../../apps/web/src/files/GrantedFiles";
import type {
	ProjectSearchAdapter,
	ProjectSearchPage,
	ProjectSearchRequest,
} from "../../apps/web/src/files/project-search-api";
import { taskFixture } from "./task-interface-fixture";
import { Toaster } from "../../packages/ui-shell/Toast";
import type { Snapshot } from "../../packages/contracts";
import "../../apps/web/src/styles.css";
import {
	mountProjectFilesFixture,
	projectSearchPage,
} from "./project-files-fixture-shell";

const params = new URLSearchParams(location.search);
const sha = "a".repeat(64);
const matches: ProjectSearchPage["matches"] = [
	{
		path: "src/workspace/workspace-layout.ts",
		kind: "text",
		line: 48,
		column: 7,
		preview: "const workspace = restoreLayout();",
		sha256: sha,
	},
	{
		path: "docs/README.md",
		kind: "text",
		line: 12,
		column: 10,
		preview: "Open the workspace to continue a task.",
		sha256: sha,
	},
	{
		path: "tests/workspace.test.ts",
		kind: "path",
		line: null,
		column: null,
		preview: "tests/workspace.test.ts",
		sha256: sha,
	},
];
type Pending = {
	request: ProjectSearchRequest;
	signal: AbortSignal;
	resolve: (page: ProjectSearchPage) => void;
	reject: (error: Error) => void;
};
declare global {
	interface Window {
		projectSearchFixture: {
			requests: ProjectSearchRequest[];
			pending: Pending[];
			hold: boolean;
			mode: string;
			release: (index: number, fail?: boolean) => void;
		};
	}
}
function response(request: ProjectSearchRequest): ProjectSearchPage {
	const mode = window.projectSearchFixture.mode;
	const page = projectSearchPage(
		request,
		mode === "empty"
			? []
			: mode === "stress"
				? Array.from({ length: 30 }, (_, index) => ({
						...matches[0],
						path: `src/very-long-project-and-folder-name/${"nested-folder/".repeat(5)}${index}-extraordinarily-long-file-name-with-unbroken-content-abcdefghijklmnopqrstuvwxyz0123456789.ts`,
					}))
				: request.cursor
					? [matches[2]]
					: matches,
	);
	if (["paged", "partial", "expired", "binding"].includes(mode)) {
		page.matches = request.cursor ? [matches[2]] : matches.slice(0, 2);
		page.nextCursor = request.cursor ? null : "fixture-page-2";
		page.complete = true;
	}
	if (["partial", "stress", "exclusions"].includes(mode)) {
		page.exclusions = [
			".git",
			"node_modules",
			"links/reparse points",
			"protected host storage",
		];
		page.issues = [
			{ path: "private", reason: "unreadable" },
			{ path: "assets/logo.png", reason: "binary" },
		];
		page.complete = false;
		if (mode !== "exclusions") {
			page.issues.push({ path: null, reason: "file_limit" });
			page.issuesTruncated = true;
		}
	}
	if (mode === "wrong-owner") page.owner.projectId = "another-project";
	if (mode === "binding" && request.cursor) page.owner.binding = "c".repeat(64);
	return page;
}
const controls = (window.projectSearchFixture = {
	requests: [] as ProjectSearchRequest[],
	pending: [] as Pending[],
	hold: params.get("state") === "loading",
	mode: params.get("state") ?? "results",
	release(index: number, fail = false) {
		const pending = controls.pending[index];
		if (fail) pending.reject(new Error("Held search failed."));
		else pending.resolve(response(pending.request));
	},
});
let failed = false;
const adapter: ProjectSearchAdapter = {
	available: true,
	async search(request, signal) {
		controls.requests.push(structuredClone(request));
		if (controls.hold)
			return new Promise((resolve, reject) => {
				controls.pending.push({ request, signal, resolve, reject });
			});
		if (controls.mode === "error" && !failed) {
			failed = true;
			throw new Error("Project search could not be read. Retry to try again.");
		}
		if (controls.mode === "expired" && request.cursor)
			throw new Error("This search cursor expired. Restart the search.");
		return response(request);
	},
};
const source = taskFixture({
	root: "text",
	elements: {
		text: { type: "Text", props: { text: "Synthetic project search" } },
	},
});
source.resources = [
	{ id: "grant-a", threadId: "task-thread", label: "Alpha grant" },
] as Snapshot["resources"];
mountProjectFilesFixture(
	({ projectId, threadId, active }) =>
		params.has("granted") ? (
			<GrantedFiles snapshot={source} threadId={threadId} />
		) : (
			<ProjectFiles
				base={`/api/projects/${projectId}`}
				query={`threadId=${threadId}`}
				active={active}
				fallback={<GrantedFiles snapshot={source} threadId={threadId} />}
				searchAdapter={params.has("unavailable") ? undefined : adapter}
			/>
		),
	<Toaster />,
);
