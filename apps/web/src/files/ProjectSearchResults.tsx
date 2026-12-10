import { useCallback, useRef } from "react";
import { File } from "lucide-react";
import { useListNavigation } from "../../../../packages/ui-shell/list-navigation";
import { displayFilePath } from "./FilesView";
import { useFilesRead } from "./useFilesRead";
import {
	appendProjectSearch,
	projectSearchMatchKey,
	readProjectSearch,
	type ProjectSearchPage,
} from "./project-search-api";
import type { AppliedFilters, ProjectSearchProps } from "./ProjectSearch";

export function ProjectSearchResults({
	adapter,
	owner,
	query,
	filters,
	active,
	refreshVersion,
	selected,
	onSelect,
}: ProjectSearchProps & { query: string; filters: AppliedFilters }) {
	const accepted = useRef<ProjectSearchPage | null>(null);
	const request = useRef<{ cursor?: string }>({}),
		refresh = useRef(refreshVersion);
	if (refresh.current !== refreshVersion) {
		refresh.current = refreshVersion;
		request.current = {};
	}
	const read = useCallback(
		async (signal: AbortSignal) => {
			const cursor = request.current.cursor,
				previous = accepted.current;
			const next = await readProjectSearch(
				adapter,
				{
					owner,
					q: query,
					cursor,
					limit: 100,
					include: filters.include,
					exclude: filters.exclude,
				},
				signal,
				cursor ? (previous ?? undefined) : undefined,
			);
			return cursor && previous ? appendProjectSearch(previous, next) : next;
		},
		[
			adapter,
			owner.projectId,
			owner.threadId,
			query,
			filters.include,
			filters.exclude,
			refreshVersion,
		],
	);
	const page = useFilesRead(
		JSON.stringify([owner, query, filters.include, filters.exclude]),
		active,
		read,
	);
	accepted.current = page.value;
	const matches = active ? (page.value?.matches ?? []) : [];
	const navigation = useListNavigation(
		matches.map((match) => ({ label: match.path })),
		(index) => onSelect(matches[index]),
		() => {},
	);
	const incomplete = page.value && !page.value.complete;
	const filterCount = (filters.include ? 1 : 0) + (filters.exclude ? 1 : 0);
	return (
		<>
			<p className="project-search-summary" role="status" aria-live="polite">
				{!active
					? "Project search is paused."
					: page.pending
						? page.value
							? "Refreshing results…"
							: "Searching project…"
						: page.value
							? `${matches.length} ${matches.length === 1 ? "result" : "results"} · ${incomplete ? "Incomplete results" : page.value.nextCursor ? "More results available" : "Project files and text"}${filterCount ? ` · ${filterCount} path filter${filterCount === 1 ? "" : "s"} applied` : ""}`
							: ""}
			</p>
			{page.error && (
				<div className="files-message files-error" role="status">
					<p>{page.error}</p>
					<button type="button" onClick={page.refresh}>
						Retry search
					</button>
					{page.value && (
						<button
							type="button"
							onClick={() => {
								request.current = {};
								page.refresh();
							}}
						>
							Restart search
						</button>
					)}
				</div>
			)}
			{!page.value && page.pending && (
				<div className="files-skeleton" aria-hidden="true">
					<i />
					<i />
					<i />
				</div>
			)}
			<ul
				aria-label="Project search results"
				aria-busy={page.pending}
				onKeyDown={navigation.onKeyDown}
			>
				{matches.map((match, index) => (
					<li key={projectSearchMatchKey(match)}>
						<button
							className="project-search-hit"
							title={displayFilePath(match.path)}
							type="button"
							ref={(node) => {
								navigation.rows.current[index] = node;
							}}
							onFocus={() => navigation.onFocus(index)}
							aria-current={
								selected &&
								projectSearchMatchKey(selected) === projectSearchMatchKey(match)
									? "true"
									: undefined
							}
							onClick={() => onSelect(match)}
						>
							<File size={15} aria-hidden="true" />
							<span>
								<strong>
									{displayFilePath(match.path.split("/").at(-1)!)}
								</strong>
								<small>
									{displayFilePath(
										match.path.split("/").slice(0, -1).join("/"),
									) || "Project root"}
									{match.kind === "text"
										? ` · line ${match.line}`
										: " · File name"}
								</small>
								<span
									className={
										match.kind === "text" ? "project-search-snippet" : undefined
									}
								>
									{match.kind === "path"
										? displayFilePath(match.preview)
										: match.preview}
								</span>
							</span>
						</button>
					</li>
				))}
			</ul>
			{active &&
				page.value &&
				!page.pending &&
				!page.error &&
				!matches.length && (
					<p className="files-message">
						{incomplete
							? "No matches in the searched portion of this project."
							: filterCount
								? "No results match these path filters."
								: "No results in this project."}{" "}
						{filterCount && !incomplete
							? "Try a different search or clear the filters."
							: "Try a different file name or phrase."}
					</p>
				)}
			{active && page.value && (
				<>
					{incomplete && (
						<p className="files-message files-limit">
							Results are incomplete.{" "}
							{page.value.nextCursor && matches.length < 1000
								? "Load more to continue."
								: "Refine the query or refresh to search again."}
						</p>
					)}
					{page.value.nextCursor && matches.length < 1000 && (
						<button
							className="project-search-more"
							type="button"
							disabled={page.pending}
							onClick={() => {
								request.current = { cursor: page.value!.nextCursor! };
								page.refresh();
							}}
						>
							Load more results
						</button>
					)}
					{matches.length >= 1000 && (
						<p className="files-message">
							Showing 1,000 results. Refine your query to see fewer matches.
						</p>
					)}
					<details className="project-search-details">
						<summary>
							Search details
							{page.value.exclusions.length
								? ` · ${page.value.exclusions.length} exclusions`
								: ""}
						</summary>
						<p>Binding {page.value.owner.binding}</p>
						<p>
							Limits: {page.value.limits.files.toLocaleString()} files ·{" "}
							{page.value.limits.bytes.toLocaleString()} bytes ·{" "}
							{page.value.limits.matches} matches ·{" "}
							{page.value.limits.timeoutMs.toLocaleString()} ms ·{" "}
							{page.value.limits.fileBytes.toLocaleString()} bytes per file
						</p>
						{page.value.exclusions.map((item, index) => (
							<p key={index}>{item}</p>
						))}
						{page.value.issues.map((item, index) => (
							<p key={index}>
								{item.path ? `${displayFilePath(item.path)}: ` : ""}
								{item.reason.replaceAll("_", " ")}
							</p>
						))}
						{page.value.issuesTruncated && (
							<p>
								More issues were omitted. Refine the query or refresh to inspect
								fewer files.
							</p>
						)}
					</details>
				</>
			)}
		</>
	);
}
