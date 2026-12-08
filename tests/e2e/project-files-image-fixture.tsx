import { ProjectFiles } from "../../apps/web/src/files/ProjectFiles";
import type {
	ProjectSearchAdapter,
	ProjectSearchRequest,
} from "../../apps/web/src/files/project-search-api";
import "../../apps/web/src/styles.css";
import {
	mountProjectFilesFixture,
	projectSearchPage,
} from "./project-files-fixture-shell";

declare global {
	interface Window {
		projectFilesImageFixture: { requests: ProjectSearchRequest[] };
	}
}
const controls = (window.projectFilesImageFixture = {
	requests: [] as ProjectSearchRequest[],
});
const adapter: ProjectSearchAdapter = {
	available: true,
	async search(request) {
		controls.requests.push(structuredClone(request));
		return projectSearchPage(request, [
			{
				path: "icon.svg",
				kind: "text",
				line: 1,
				column: 1,
				preview: '<svg viewBox="0 0 10 10">',
				sha256: "b".repeat(64),
			},
		]);
	},
};
mountProjectFilesFixture(({ projectId, threadId, active }) => (
	<ProjectFiles
		base={`/api/projects/${projectId}`}
		query={`threadId=${threadId}`}
		active={active}
		fallback={<p>Project not connected</p>}
		searchAdapter={adapter}
	/>
));
