import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type {
	ProjectSearchPage,
	ProjectSearchRequest,
} from "../../apps/web/src/files/project-search-api";

const params = new URLSearchParams(location.search);

export function projectSearchPage(
	request: ProjectSearchRequest,
	matches: ProjectSearchPage["matches"],
): ProjectSearchPage {
	return {
		owner: {
			...request.owner,
			workingCopyId: `copy-${request.owner.projectId}`,
			binding: "b".repeat(64),
		},
		matches,
		nextCursor: null,
		complete: true,
		exclusions: [],
		limits: {
			files: 10000,
			bytes: 33554432,
			matches: 1000,
			timeoutMs: 2000,
			fileBytes: 1048576,
		},
		issues: [],
		issuesTruncated: false,
	};
}

type OwnerState = {
	projectId: string;
	threadId: string;
	active: boolean;
};

export function mountProjectFilesFixture(
	children: (owner: OwnerState) => ReactNode,
	leading?: ReactNode,
) {
	function FixtureShell() {
		const [projectId, setProject] = useState("project-one"),
			[threadId, setThread] = useState("task-thread"),
			[active, setActive] = useState(true);
		return (
			<>
				{leading}
				<p>Synthetic production Files renderer · no live resources</p>
				<div className="fixture-controls">
					<button
						onClick={() =>
							setProject((value) =>
								value === "project-one" ? "project-two" : "project-one",
							)
						}
					>
						Switch project
					</button>
					<button
						onClick={() =>
							setThread((value) =>
								value === "task-thread" ? "other-thread" : "task-thread",
							)
						}
					>
						Switch thread
					</button>
					<button onClick={() => setActive((value) => !value)}>
						Toggle active
					</button>
				</div>
				<div
					data-testid="files-owner"
					style={{
						width: Number(params.get("width") ?? 920),
						height: 540,
						maxWidth: "100%",
						border: "1px solid var(--border)",
					}}
				>
					{children({ projectId, threadId, active })}
				</div>
			</>
		);
	}

	document.documentElement.dataset.theme = params.get("theme") ?? "dark";
	document.documentElement.dataset.motion = params.get("motion") ?? "system";
	createRoot(document.getElementById("root")!).render(<FixtureShell />);
}
