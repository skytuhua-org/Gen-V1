import {
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type ReactNode,
} from "react";
import { FilesSkeleton } from "./FilesSkeleton";
import {
	ArrowLeft,
	ChevronRight,
	File,
	Folder,
	MoreHorizontal,
	PanelLeft,
	RefreshCw,
	Search,
	SquareTerminal,
} from "lucide-react";
import { Select } from "../../../../packages/ui-shell/Select";
import { CopyButton } from "../CopyButton";
import { formatExactBytes, formatFileSize } from "./file-size";
import { displayFilePath, type FilesEntry } from "./files-entry";
export { displayFilePath, type FilesEntry } from "./files-entry";
export interface TerminalLaunch {
	pending: boolean;
	error: string | null;
	open: (path: string, proof: string) => void;
	onRetry: () => void;
}
import { ActionMenu } from "../../../../packages/ui-shell/ActionMenu";
import {
	FileContextMenu,
	fileMenuItems,
	type FileMenuAction,
} from "./FileContextMenu";
import type { FilesRead } from "./useFilesRead";
import { slotItems } from "./pinned-previews";
import {
	FilesPinControl,
	FilesPreviewStrip,
} from "./pinned-preview-ui";
import type { ProjectPreviews } from "./pinned-preview-ui";
export type { ProjectPreviews } from "./pinned-preview-ui";
import "./files.css";

export function FilesView({
	source,
	rootLabel,
	path,
	folder,
	selected,
	preview,
	selector,
	download,
	lineAttribution,
	headerActions,
	dirtyPath,
	onPreviewKeyDown,
	copyTarget,
	contentCopy,
	previewActions,
	previewNote,
	previewFocusNonce,
	limitNote,
	projectSearch,
	terminalLaunch,
	projectPreviews,
	fileActions,
	revealVersion,
	onDirectory,
	onSelect,
	onRefresh,
	onRetryFolder,
	onRetryFile,
}: {
	source: "project" | "granted";
	rootLabel: string;
	path: string;
	folder: FilesRead<{ entries: FilesEntry[]; terminalDirectoryProof?: string }>;
	selected: FilesEntry | null;
	preview: FilesRead<unknown> & { body: ReactNode; controls?: ReactNode };
	selector?: ReactNode;
	download?: string;
	/** Manual-edit toolbar rendered in the preview header (T06); absent in view mode. */
	headerActions?: ReactNode;
	lineAttribution?: { action: ReactNode; inspector: ReactNode };
	/** Selected row marked as having unsaved edits. */
	dirtyPath?: string;
	/** Scoped key handling for the preview region (files.edit on E). */
	onPreviewKeyDown?: React.KeyboardEventHandler<HTMLElement>;
	copyTarget?: { text: string; label: string };
	contentCopy?: { text: string; label: string };
	previewActions?: ReactNode;
	previewNote?: ReactNode;
	/** Incremented by the host when preview content should take keyboard focus
	 *  without a tree/slot interaction (e.g. in-document link navigation). */
	previewFocusNonce?: number;
	limitNote?: string;
	fileActions?: {
		run: (entry: FilesEntry, action: FileMenuAction) => Promise<void>;
	};
	terminalLaunch?: TerminalLaunch;
	projectSearch?: {
		available: boolean;
		body: (openPreview: () => void) => ReactNode;
	};
	projectPreviews?: ProjectPreviews;
	/** Bumps once per reveal request: clears the filter and opens the preview. */
	revealVersion?: number;
	onDirectory: (path: string) => void;
	onSelect: (entry: FilesEntry) => void;
	onRefresh: () => void;
	onRetryFolder: () => void;
	onRetryFile: () => void;
}) {
	const previewContentElement = useRef<HTMLDivElement>(null),
		previewFocusRequested = useRef(false),
		lastFocusNonce = useRef(previewFocusNonce);
	useLayoutEffect(() => {
		if (
			previewFocusNonce !== undefined &&
			previewFocusNonce !== lastFocusNonce.current
		) {
			lastFocusNonce.current = previewFocusNonce;
			previewFocusRequested.current = true;
		}
		if (previewFocusRequested.current) {
			previewContentElement.current?.focus({ preventScroll: true });
			previewFocusRequested.current = false;
		}
	});
	const [filter, setFilter] = useState(""),
		[treeOpen, setTreeOpen] = useState(true),
		[scope, setScope] = useState("folder"),
		[headerMenuOpen, setHeaderMenuOpen] = useState(false),
		[rowMenu, setRowMenu] = useState<{
			entry: FilesEntry;
			point: { x: number; y: number } | null;
		} | null>(null),
		listId = useId(),
		filterId = useId(),
		menuAnchor = useRef<HTMLButtonElement | null>(null);
	const actions = source === "project" ? fileActions : undefined;
	const openRowMenu = (
		event:
			| React.MouseEvent<HTMLButtonElement>
			| React.KeyboardEvent<HTMLButtonElement>,
		entry: FilesEntry,
	) => {
		event.preventDefault();
		event.stopPropagation();
		menuAnchor.current = event.currentTarget;
		setRowMenu({
			entry,
			point:
				event.type === "contextmenu"
					? {
						x: (event as React.MouseEvent).clientX,
						y: (event as React.MouseEvent).clientY,
					}
					: null,
		});
	};
	const entries = folder.value?.entries ?? [],
		visible = entries.filter((entry) =>
			entry.name.toLowerCase().includes(filter.toLowerCase()),
		);
	const directory = (next: string) => {
		setFilter("");
		setTreeOpen(true);
		setRowMenu(null);
		onDirectory(next);
	};
	const openPreview = () => {
		previewFocusRequested.current = true;
		setTreeOpen(false);
	};
	useEffect(() => {
		if (revealVersion) {
			setFilter("");
			setScope("folder");
			openPreview();
		}
	}, [revealVersion]);
	const slots = projectPreviews?.slots,
		stripItems = slots ? slotItems(slots) : [];
	const emptyFocusRef = useRef<HTMLDivElement>(null);
	const parts = path.split("/").filter(Boolean);
	return (
		<div
			className={`files-surface ${source === "project" ? "live-files" : "granted-files"}`}
		>
			<div className="files-toolbar panel-toolbar">
				{selector ?? <strong>Project files</strong>}
				<div className="files-actions">
					<button
						className="files-tree-toggle"
						type="button"
						aria-controls={listId}
						aria-expanded={treeOpen}
						onClick={() => setTreeOpen((value) => !value)}
					>
						<PanelLeft size={15} />
						<span>Files</span>
					</button>
					<button
						type="button"
						aria-label={
							source === "project" ? "Refresh" : "Refresh granted files"
						}
						onClick={onRefresh}
					>
						<RefreshCw size={14} />
						<span>Refresh</span>
					</button>
					{terminalLaunch && folder.value?.terminalDirectoryProof && (
						<button
							type="button"
							disabled={terminalLaunch.pending}
							aria-busy={terminalLaunch.pending}
							onClick={() =>
								terminalLaunch.open(
									path,
									folder.value!.terminalDirectoryProof!,
								)
							}
						>
							<SquareTerminal size={14} />
							<span>Open terminal here</span>
						</button>
					)}
				</div>
				<nav className="files-breadcrumb" aria-label="Folder breadcrumb">
					<button
						type="button"
						aria-label="Parent directory"
						disabled={!path}
						onClick={() => directory(parts.slice(0, -1).join("/"))}
					>
						<ArrowLeft size={14} />
					</button>
					<button
						type="button"
						onClick={() => directory("")}
						aria-current={!path ? "location" : undefined}
					>
						{rootLabel}
					</button>
					{parts.map((part, index) => (
						<span key={parts.slice(0, index + 1).join("/")}>
							<ChevronRight size={12} />
							<button
								type="button"
								aria-current={
									index === parts.length - 1 ? "location" : undefined
								}
								onClick={() => directory(parts.slice(0, index + 1).join("/"))}
							>
								{displayFilePath(part)}
							</button>
						</span>
					))}
				</nav>
			</div>
			{terminalLaunch?.pending && (
				<p className="files-message files-launch-status" role="status">
					Opening terminal…
				</p>
			)}
			{terminalLaunch?.error && (
				<div className="files-message files-error" role="alert">
					<p>{terminalLaunch.error}</p>
					<button type="button" onClick={terminalLaunch.onRetry}>
						Retry opening
					</button>
					<button type="button" onClick={onRefresh}>
						Refresh files
					</button>
				</div>
			)}
			<div
				className="files-content"
				data-tree-open={treeOpen}
				data-project-search={scope === "project"}
				data-selected={!!selected}
				data-has-slots={stripItems.length > 0}
			>
				<nav
					className="files-directory"
					id={listId}
					aria-label={source === "project" ? "Project files" : "Granted files"}
					aria-busy={folder.pending}
				>
					{projectSearch && (
						<div className="files-search-scope">
							<Select
								aria-label="Search scope"
								value={scope}
								onValueChange={setScope}
								options={[
									{ value: "folder", label: "This folder" },
									{
										value: "project",
										label: projectSearch.available
											? "Project"
											: "Project (unavailable)",
										disabled: !projectSearch.available,
									},
								]}
							/>
							{!projectSearch.available && (
								<small>
									Project search is unavailable until the search service is
									connected.
								</small>
							)}
						</div>
					)}
					{projectSearch && scope === "project" ? (
						projectSearch.body(openPreview)
					) : (
						<>
							<label className="files-filter" htmlFor={filterId}>
								<span>Filter this folder</span>
								<div>
									<Search size={14} />
									<input
										id={filterId}
										type="search"
										value={filter}
										onChange={(event) => setFilter(event.target.value)}
										placeholder="File or folder name"
										title="Filters only entries returned for this folder"
									/>
								</div>
							</label>
							<div
								className="files-list"
								tabIndex={0}
								aria-label="Folder entries"
							>
								{folder.pending && (
									<p className="files-message" role="status">
										{folder.value ? "Refreshing…" : "Loading…"}
									</p>
								)}
								{folder.error && (
									<div className="files-message files-error" role="status">
										<p>{folder.error}</p>
										<button type="button" onClick={onRetryFolder}>
											Retry
										</button>
									</div>
								)}
								{!folder.value && folder.pending && (
									<FilesSkeleton />
								)}
								<ul>
									{visible.map((entry) => (
										<li key={entry.path}>
											<button
												type="button"
												title={displayFilePath(entry.path)}
												aria-current={
													selected?.path === entry.path ? "true" : undefined
												}
												aria-haspopup={actions ? "menu" : undefined}
												data-menu-open={
													rowMenu?.entry.path === entry.path || undefined
												}
												onContextMenu={
													actions
														? (event) => openRowMenu(event, entry)
														: undefined
												}
												onKeyDown={
													actions
														? (event) => {
															if (
																event.key === "ContextMenu" ||
																(event.key === "F10" && event.shiftKey)
															)
																openRowMenu(event, entry);
														}
														: undefined
												}
												onClick={() => {
													if (entry.kind === "directory") directory(entry.path);
													else {
														onSelect(entry);
														openPreview();
													}
												}}
											>
												{entry.kind === "directory" ? (
													<Folder size={15} />
												) : (
													<File size={15} />
												)}
												<span>{displayFilePath(entry.name)}</span>{entry.kind === "file" && /\.(ts|tsx|md|mdx)$/i.test(entry.name) && <span className={`file-type file-type-${/\.mdx?$/i.test(entry.name) ? "md" : "ts"}`}>{/\.mdx?$/i.test(entry.name) ? "MD" : "TS"}</span>}
												{entry.path === dirtyPath && (
													<span
														className="files-dirty-dot"
														title="Unsaved changes"
														aria-label="Unsaved changes"
													/>
												)}
												{entry.kind === "directory" ? (
													<ChevronRight size={12} />
												) : entry.bytes !== undefined ? (
													<small title={formatExactBytes(entry.bytes)}>
														{formatFileSize(entry.bytes)}
													</small>
												) : null}
												<span className="sr-only">{entry.kind === "directory" ? "folder" : "file"}</span>
											</button>
											{terminalLaunch && entry.terminalDirectoryProof && (
												<button
													type="button"
													className="files-entry-action"
													title={`Open terminal here: ${displayFilePath(entry.name)}`}
													aria-label={`Open terminal here: ${displayFilePath(entry.name)}`}
													disabled={terminalLaunch.pending}
													aria-busy={terminalLaunch.pending}
													onClick={() =>
														terminalLaunch.open(
															entry.path,
															entry.terminalDirectoryProof!,
														)
													}
												>
													<SquareTerminal size={13} />
												</button>
											)}
										</li>
									))}
								</ul>
								{folder.value &&
									!folder.pending &&
									!folder.error &&
									visible.length === 0 && (
										<p className="files-message">
											{filter
												? "No matches."
												: "Folder is empty."}
										</p>
									)}
								{limitNote && (
									<p className="files-message files-limit">{limitNote}</p>
								)}
							</div>
						</>
					)}
				</nav>
				<section
					className="files-preview"
					aria-label="File content"
					aria-busy={preview.pending}
					onKeyDown={onPreviewKeyDown}
				>
					{projectPreviews && (
						<FilesPreviewStrip
							projectPreviews={projectPreviews}
							openPreview={openPreview}
							emptyFocusRef={emptyFocusRef}
						/>
					)}
					{selected ? (
						<>
							<header>
								<strong title={displayFilePath(selected.path)}>
									{displayFilePath(selected.name)}
								</strong>
								{preview.controls}
								{lineAttribution?.action}
								{projectPreviews && slots && (
									<FilesPinControl
										selected={selected}
										projectPreviews={projectPreviews}
									/>
								)}
								{headerActions}
								<span className="files-preview-actions">
									{previewActions}
									{download && (
										<a href={download} download={selected.name}>
											Download
										</a>
									)}
									{source === "project" && copyTarget && (
										<CopyButton
											text={copyTarget.text}
											label={copyTarget.label}
											failureMessage="Copy failed. Try again."
										/>
									)}
									{source === "project" && contentCopy && (
										<CopyButton
											text={contentCopy.text}
											label={contentCopy.label}
											failureMessage="Copy failed. Try again."
										/>
									)}
								</span>
								{actions && selected && (
									<ActionMenu
										iconOnly
										label="File actions"
										icon={<MoreHorizontal size={15} />}
										open={headerMenuOpen}
										onOpenChange={setHeaderMenuOpen}
										items={fileMenuItems(selected).map((item) => ({
											id: item.id,
											label: item.label,
											icon: item.icon,
											title: item.title,
											disabled: item.disabled,
											onSelect: () => {
												void actions.run(selected, item.id);
											},
										}))}
									/>
								)}
							</header>
							{previewNote}
							{lineAttribution?.inspector}
							<div
								className="files-preview-content"
								ref={previewContentElement}
								tabIndex={0}
								aria-label="File preview"
							>
								{preview.pending && (
									<p className="files-message" role="status">
										{preview.value ? "Refreshing…" : "Loading…"}
									</p>
								)}
								{preview.error && (
									<div className="files-message files-error" role="status">
										<p>{preview.error}</p>
										<button type="button" onClick={onRetryFile}>
											Retry
										</button>
									</div>
								)}
								{!preview.value && preview.pending && (
									<FilesSkeleton />
								)}
								{preview.body}
							</div>
						</>
					) : (
						<div
							className="files-message files-unselected"
							ref={emptyFocusRef}
							tabIndex={-1}
						>
							<File size={22} />
							<strong>Choose a file</strong>
							{source === "project" && <p>Shows current working copy content.</p>}
						</div>
					)}
				</section>
			</div>
			{actions && rowMenu && (
				<FileContextMenu
					entry={rowMenu.entry}
					anchor={menuAnchor}
					getAnchorRect={
						rowMenu.point
							? () => ({
									left: rowMenu.point!.x,
									right: rowMenu.point!.x,
									top: rowMenu.point!.y,
									bottom: rowMenu.point!.y,
								})
							: undefined
					}
					open
					onClose={() => setRowMenu(null)}
					run={(action) => {
						void actions.run(rowMenu.entry, action);
					}}
				/>
			)}
		</div>
	);
}
