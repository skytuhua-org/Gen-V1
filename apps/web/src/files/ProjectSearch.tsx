import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronRight, Search } from "lucide-react";
import { parseSearchPathFilter } from "../../../../packages/contracts/search-path-filter";
import { isComposing } from "../../../../packages/ui-shell/list-navigation";
import { ProjectSearchResults } from "./ProjectSearchResults";
import {
	projectSearchFilterError,
	projectSearchQueryError,
	type ProjectSearchAdapter,
	type ProjectSearchMatch,
	type ProjectSearchOwner,
} from "./project-search-api";

export interface ProjectSearchProps {
	adapter: ProjectSearchAdapter;
	owner: ProjectSearchOwner;
	active: boolean;
	refreshVersion: number;
	selected: ProjectSearchMatch | null;
	onSelect: (match: ProjectSearchMatch) => void;
}

// Canonical applied pair; a field is absent when its canonical form is blank.
export type AppliedFilters = { include?: string; exclude?: string };
const canonicalFilter = (draft: string): string | null | undefined => {
	const parsed = parseSearchPathFilter(draft);
	return parsed.ok ? parsed.filter?.canonical : null;
};

export function ProjectSearch(props: ProjectSearchProps) {
	const [draft, setDraft] = useState(""),
		[query, setQuery] = useState("");
	const input = useRef<HTMLInputElement>(null),
		results = useRef<HTMLDivElement>(null),
		composing = useRef(false),
		commitTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(commitTimer.current), []);
	const commitQuery = useCallback((value: string) => {
		clearTimeout(commitTimer.current);
		commitTimer.current = setTimeout(() => setQuery(value), 300);
	}, []);
	const id = useId(),
		error = projectSearchQueryError(query);
	const [filtersOpen, setFiltersOpen] = useState(false),
		[includeDraft, setIncludeDraft] = useState(""),
		[excludeDraft, setExcludeDraft] = useState(""),
		[includeError, setIncludeError] = useState(""),
		[excludeError, setExcludeError] = useState(""),
		[applied, setApplied] = useState<AppliedFilters>({});
	const filtersButton = useRef<HTMLButtonElement>(null),
		includeInput = useRef<HTMLInputElement>(null),
		excludeInput = useRef<HTMLInputElement>(null);
	const applyFilters = useCallback(() => {
		const nextInclude = projectSearchFilterError(includeDraft),
			nextExclude = projectSearchFilterError(excludeDraft);
		setIncludeError(nextInclude);
		setExcludeError(nextExclude);
		if (nextInclude || nextExclude) {
			(nextInclude ? includeInput : excludeInput).current?.focus();
			return;
		}
		// Equivalent canonical reapply keeps the same object: no result restart.
		setApplied((previous) => {
			const include = canonicalFilter(includeDraft) || undefined,
				exclude = canonicalFilter(excludeDraft) || undefined;
			return previous.include === include && previous.exclude === exclude
				? previous
				: { include, exclude };
		});
	}, [includeDraft, excludeDraft]);
	const clearFilters = useCallback(() => {
		setIncludeDraft("");
		setExcludeDraft("");
		setIncludeError("");
		setExcludeError("");
		setApplied({});
		includeInput.current?.focus();
	}, []);
	// Owner change resets filter drafts, errors, applied pair and disclosure
	// (scope changes already remount this component through FilesView).
	const ownerKey = JSON.stringify([props.owner.projectId, props.owner.threadId]),
		ownerRef = useRef(ownerKey);
	if (ownerRef.current !== ownerKey) {
		ownerRef.current = ownerKey;
		setIncludeDraft("");
		setExcludeDraft("");
		setIncludeError("");
		setExcludeError("");
		setApplied({});
		setFiltersOpen(false);
	}
	// Canonical comparison: a whitespace-equivalent draft is not a change.
	const unapplied =
		canonicalFilter(includeDraft) !== (applied.include ?? undefined) ||
		canonicalFilter(excludeDraft) !== (applied.exclude ?? undefined);
	const activeCount = (applied.include ? 1 : 0) + (applied.exclude ? 1 : 0),
		panelId = `${id}-filters`;
	return (
		<>
			<label className="files-filter project-search-field" htmlFor={id}>
				<span>Search project</span>
				<div>
					<Search size={14} aria-hidden="true" />
					<input
						id={id}
						ref={input}
						type="search"
						value={draft}
						placeholder="File names and text"
						autoComplete="off"
						spellCheck={false}
						aria-invalid={!!error}
						aria-describedby={error ? `${id}-error` : undefined}
						onCompositionStart={() => {
							composing.current = true;
						}}
						onCompositionEnd={(event) => {
							composing.current = false;
							clearTimeout(commitTimer.current);
							setQuery(event.currentTarget.value.trim());
						}}
						onChange={(event) => {
							setDraft(event.target.value);
							if (!composing.current) commitQuery(event.target.value);
						}}
						onKeyDown={(event) => {
							if (isComposing(event)) return;
							if (event.key === "ArrowDown") {
								event.preventDefault();
								results.current
									?.querySelector<HTMLButtonElement>(".project-search-hit")
									?.focus();
							}
							if (event.key === "Escape") {
								event.preventDefault();
								clearTimeout(commitTimer.current);
								setDraft("");
								setQuery("");
							}
						}}
					/>
				</div>
			</label>
			<div className="project-search-filters">
				<button
					ref={filtersButton}
					type="button"
					className="project-search-filters-toggle"
					aria-expanded={filtersOpen}
					aria-controls={filtersOpen ? panelId : undefined}
					onClick={() => setFiltersOpen((open) => !open)}
				>
					<ChevronRight
						size={14}
						aria-hidden="true"
						data-open={filtersOpen}
					/>
					Filters
					{activeCount > 0 && (
						<span className="project-search-filters-count">
							{activeCount} active
						</span>
					)}
					{unapplied && (
						<span className="project-search-filters-unapplied">
							Unapplied changes
						</span>
					)}
				</button>
			</div>
			{filtersOpen && (
				<div
					id={panelId}
					className="project-search-filters-panel"
					onKeyDown={(event) => {
						if (isComposing(event)) return;
						if (event.key === "Escape") {
							event.preventDefault();
							setFiltersOpen(false);
							filtersButton.current?.focus();
						}
					}}
				>
					<div className="project-search-filters-body">
						<div className="project-search-filter-fields">
							<label htmlFor={`${id}-include`}>
								<span>Include paths</span>
								<input
									id={`${id}-include`}
									ref={includeInput}
									value={includeDraft}
									placeholder="src/**/*.ts"
									autoComplete="off"
									spellCheck={false}
									aria-invalid={!!includeError}
									aria-describedby={`${id}-filters-help${includeError ? ` ${id}-include-error` : ""}`}
									onChange={(event) => {
										setIncludeDraft(event.target.value);
										if (includeError) setIncludeError("");
									}}
									onKeyDown={(event) => {
										if (isComposing(event)) return;
										if (event.key === "Enter") {
											event.preventDefault();
											applyFilters();
										}
									}}
								/>
								{includeError && (
									<span id={`${id}-include-error`} className="files-error">
										{includeError}
									</span>
								)}
							</label>
							<label htmlFor={`${id}-exclude`}>
								<span>Exclude paths</span>
								<input
									id={`${id}-exclude`}
									ref={excludeInput}
									value={excludeDraft}
									placeholder="**/*.test.ts"
									autoComplete="off"
									spellCheck={false}
									aria-invalid={!!excludeError}
									aria-describedby={`${id}-filters-help${excludeError ? ` ${id}-exclude-error` : ""}`}
									onChange={(event) => {
										setExcludeDraft(event.target.value);
										if (excludeError) setExcludeError("");
									}}
									onKeyDown={(event) => {
										if (isComposing(event)) return;
										if (event.key === "Enter") {
											event.preventDefault();
											applyFilters();
										}
									}}
								/>
								{excludeError && (
									<span id={`${id}-exclude-error`} className="files-error">
										{excludeError}
									</span>
								)}
							</label>
						</div>
						<p id={`${id}-filters-help`} className="project-search-filter-help">
							One glob per field, relative to this project. Exclude wins. Use *
							within a segment, a whole ** segment for folders and ? for one
							character.
						</p>
						<div className="project-search-filter-actions">
							<button type="button" onClick={applyFilters}>
								Apply filters
							</button>
							<button type="button" onClick={clearFilters}>
								Clear filters
							</button>
						</div>
					</div>
				</div>
			)}
			<div
				className="files-list project-search-results"
				ref={results}
				onKeyDown={(event) => {
					if (event.key === "Escape" && !isComposing(event)) {
						event.preventDefault();
						event.stopPropagation();
						input.current?.focus();
					}
				}}
			>
				{error ? (
					<p
						id={`${id}-error`}
						className="files-message files-error"
						role="status"
					>
						{error}
					</p>
				) : !query.trim() ? (
					<p className="files-message">
						Search file names and text in this project.
					</p>
				) : (
					<ProjectSearchResults
						key={JSON.stringify([
							props.owner,
							query,
							applied.include,
							applied.exclude,
						])}
						{...props}
						query={query}
						filters={applied}
					/>
				)}
			</div>
		</>
	);
}
