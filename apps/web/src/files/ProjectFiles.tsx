import {
	Fragment,
	useCallback,
	useEffect,
	useRef,
	useState,
	type ReactNode,
} from "react";
import { Check, Pencil } from "lucide-react";
import { authenticated, read } from "../api";
import { Modal } from "../../../../packages/ui-shell/Modal";
import { Spinner } from "../../../../packages/ui-shell/Feedback";
import { ActionMenu } from "../../../../packages/ui-shell/ActionMenu";
import { matchesShortcut } from "../shell-layout";
import { chordFor } from "../keyboard-bindings";
import { FilesView, displayFilePath, type FilesEntry } from "./FilesView";
import {
	FilesModeToggle,
	imageModeOptions,
	ProjectImagePreview,
	type FilesMode,
} from "./ImagePreview";
import {
	imageKindFor,
	readProjectImage,
	type ProjectImage,
} from "./project-image";
import { ProjectSearch } from "./ProjectSearch";
import {
	unavailableProjectSearch,
	type ProjectSearchAdapter,
	type ProjectSearchMatch,
} from "./project-search-api";
import { useFilesRead } from "./useFilesRead";
import { readEditCapability } from "./manual-edit-api";
import { editDisabledReason } from "./manual-edit-state";
import {
	ProjectFileEditor,
	type EditorApi,
	type EditorUiState,
} from "./ProjectFileEditor";
import {
	emptySlots,
	transitionSlots,
	PIN_LIMIT,
	type PreviewSlots,
} from "./pinned-previews";

interface ProjectFile {
	text: string | null;
	binary: boolean;
	sha256: string;
	bindingId?: string;
	edit?: {
		editable: boolean;
		reason?: "binary" | "not_utf8" | "too_large" | "protected" | "not_regular";
		bom: boolean;
		lineSeparator: "lf" | "crlf" | "mixed";
	};
}
type ProjectPreview =
	| { kind: "text"; file: ProjectFile }
	| { kind: "image"; image: ProjectImage };
interface ProjectFolder {
	entries: FilesEntry[];
	bindingId?: string;
}
interface ProjectFilesProps {
	base: string;
	query: string;
	active: boolean;
	fallback: ReactNode;
	searchAdapter?: ProjectSearchAdapter;
}
// Copy uses the raw path; only ordinary single-line relative paths are eligible.
const copyablePath = (path: string) =>
	!!path &&
	!/[\\:\x00-\x1f\x7f\u2028\u2029]/.test(path) &&
	path
		.split("/")
		.every(
			(segment) => segment !== "" && segment !== "." && segment !== "..",
		);
export function ProjectFiles(props: ProjectFilesProps) {
	return <ProjectFilesReader key={props.base + "?" + props.query} {...props} />;
}
function ProjectFilesReader({
	base,
	query,
	active,
	fallback,
	searchAdapter = unavailableProjectSearch,
}: ProjectFilesProps) {
	const [path, setPath] = useState(""),
		[slots, setSlots] = useState<PreviewSlots>(emptySlots),
		[bindingId, setBindingId] = useState<string | undefined>(),
		[selectedMatch, setSelectedMatch] = useState<ProjectSearchMatch | null>(
			null,
		),
		[imageMode, setImageMode] = useState<FilesMode>("fit"),
		[capReason, setCapReason] = useState(false),
		[slotStatus, setSlotStatus] = useState(""),
		[searchRefresh, setSearchRefresh] = useState(0),
		[editing, setEditing] = useState(false),
		[editorUi, setEditorUi] = useState<EditorUiState | null>(null),
		[moreOpen, setMoreOpen] = useState(false),
		[savedFlash, setSavedFlash] = useState(false),
		[slowSave, setSlowSave] = useState(false),
		[confirm, setConfirm] = useState<{
			name: string;
			action: () => void;
		} | null>(null);
	const activeEntry =
		slots.transient?.path === slots.activePath
			? slots.transient
			: (slots.pins.find((entry) => entry.path === slots.activePath) ?? null);
	const selected = activeEntry;
	const imageKind = selected ? imageKindFor(selected.name) : null,
		useImage = imageKind !== null && imageMode !== "source";
	const bindingRef = useRef(bindingId);
	const adoptBinding = useCallback(
		(observed: string | undefined, folderResponse: boolean) => {
			if (typeof observed !== "string" || !observed)
				throw new Error("Checkout binding is unavailable.");
			if (bindingRef.current === undefined) {
				bindingRef.current = observed;
				setBindingId(observed);
				return;
			}
			if (bindingRef.current !== observed) {
				bindingRef.current = observed;
				setBindingId(observed);
				setSlots(emptySlots());
				setSelectedMatch(null);
				setEditing(false);
				setEditorUi(null);
				setConfirm(null);
				if (!folderResponse)
					throw new Error("Checkout binding changed.");
			}
		},
			[],
	);
	const matchLine = useRef<HTMLElement>(null);
	const editorApi = useRef<EditorApi | undefined>(undefined);
	const owner = {
		projectId: decodeURIComponent(base.split("/").at(-1) ?? ""),
		threadId: new URLSearchParams(query).get("threadId") ?? null,
	};
	const readFolder = useCallback(
		(signal: AbortSignal) => {
			const params = new URLSearchParams(query);
			if (path) params.set("path", path);
			return authenticated(() =>
				fetch(base + "/files?" + params, {
					credentials: "same-origin",
					cache: "no-store",
					signal,
				}),
			)
				.then(read<ProjectFolder>)
				.then((data) => {
					adoptBinding(data.bindingId, true);
					return data;
				});
		},
		[base, query, path],
	);
	const readFile = useCallback(
		(signal: AbortSignal) => {
			const params = new URLSearchParams(query);
			params.set("path", selected!.path);
			return authenticated(() =>
				fetch(base + "/file?" + params, {
					credentials: "same-origin",
					cache: "no-store",
					signal,
				}),
			)
				.then(read<ProjectFile>)
				.then((data): ProjectPreview => {
					adoptBinding(data.bindingId, false);
					return { kind: "text", file: data };
				});
		},
		[base, query, selected?.path],
	);
	const readImage = useCallback(
		(signal: AbortSignal): Promise<ProjectPreview> =>
			readProjectImage(base, query, selected!.path, signal).then(
				(image) => ({ kind: "image", image }),
			),
		[base, query, selected?.path],
	);
	const readCapability = useCallback(
		(signal: AbortSignal) => readEditCapability(base, query, signal),
		[base, query],
	);
	const folder = useFilesRead(
			(bindingId ?? "") + "|" + path,
			active,
			readFolder,
		),
		preview = useFilesRead<ProjectPreview>(
			(bindingId ?? "") +
				"|" +
				(selected?.path ?? "") +
				(useImage ? "#image" : "#text"),
			active && !!selected,
			useImage ? readImage : readFile,
		),
		capability = useFilesRead(
			"edit-capability",
			active,
			readCapability,
		);
	const apply = useCallback(
		(transition: Parameters<typeof transitionSlots>[1]) => {
			const result = transitionSlots(slots, transition);
			setSlots(result.state);
			setCapReason(result.capped);
			if (result.refresh && result.state.activePath === slots.activePath)
				preview.refresh();
			return result;
		},
		[slots, preview],
	);
	const announce = useCallback(
		(transition: Parameters<typeof transitionSlots>[1], verb: string, path: string) => {
			const result = apply(transition);
			setSlotStatus(
				result.capped
					? "Six files are pinned. Unpin or close one to pin another."
					: verb + " " + displayFilePath(path),
			);
			return result;
		},
		[apply],
	);
	const previewValue = preview.value,
		file = previewValue?.kind === "text" ? previewValue.file : null;
	const canEdit = capability.value?.available === true;
	const stale = !!(
		selectedMatch &&
		file &&
		file.sha256.toLowerCase() !== selectedMatch.sha256.toLowerCase()
	);
	useEffect(() => {
		if (!stale && !preview.pending)
			matchLine.current?.scrollIntoView({
				block: "center",
				behavior: "instant",
			});
	}, [file, selectedMatch, stale, preview.pending]);
	// Leaving edit mode clears the header toolbar copy for the next open.
	useEffect(() => {
		if (!editing) setEditorUi(null);
	}, [editing]);
	// §8.4: "Saved" flashes for 1,200 ms; the spinner shows only past 200 ms.
	useEffect(() => {
		if (!editorUi?.saved) return;
		setSavedFlash(true);
		const timer = setTimeout(() => setSavedFlash(false), 1200);
		return () => clearTimeout(timer);
	}, [editorUi?.saved]);
	useEffect(() => {
		if (!editorUi?.saving) {
			setSlowSave(false);
			return;
		}
		const timer = setTimeout(() => setSlowSave(true), 200);
		return () => clearTimeout(timer);
	}, [editorUi?.saving]);
	if (folder.errorCode === "PROJECT_NOT_CONNECTED") return fallback;
	const line =
		selectedMatch?.kind === "text" && !stale ? selectedMatch.line : undefined;
	const lines =
		line && file?.text ? file.text.split(/(\r\n|\r|\n)/) : undefined;
	const lineIndex = line ? (line - 1) * 2 : -1;
	const contentCopy =
		active &&
		selected &&
		file &&
		!editing &&
		!stale &&
		!preview.pending &&
		!preview.error &&
		!file.binary &&
		!!file.text
			? { text: file.text, label: "Copy file contents" }
			: undefined;
	const copyTarget =
		active &&
		selected &&
		file &&
		!preview.pending &&
		!preview.error &&
		copyablePath(selected.path)
			? selectedMatch?.kind === "text" &&
				selectedMatch.path === selected.path &&
				!stale &&
				!file.binary &&
				!!file.text &&
				line &&
				lines &&
				lineIndex >= 0 &&
				lineIndex < lines.length
				? {
						text: `${selected.path}:${line}`,
						label: "Copy file reference",
					}
				: { text: selected.path, label: "Copy relative path" }
			: undefined;
	// DOM carriage returns need an explicit visual break; retain the source text.
	const renderParts = (parts: string[]) =>
		parts.map((part, index) =>
			part === "\r" ? (
				<Fragment key={index}>
					{part}
					<br aria-hidden="true" />
				</Fragment>
			) : (
				part
			),
		);
	/** R13: run an action now when clean, or after the unsaved-changes dialog. */
	const guarded = (action: () => void) => {
		if (editing && editorApi.current?.isDirty())
			setConfirm({ name: selected?.name ?? "file", action });
		else action();
	};
	const exitEdit = () => setEditing(false);
	const requestExit = () => {
		if (editorApi.current?.isDirty())
			setConfirm({ name: selected?.name ?? "file", action: exitEdit });
		else exitEdit();
	};
	const editable =
		canEdit && !!file?.edit?.editable && !!file && file.text !== null;
	const editReason = file?.edit?.editable
		? ""
		: editDisabledReason(file?.edit?.reason);
	const headerActions = editing ? (
		<div className="files-edit-toolbar">
			{editorUi?.dirty && (
				<span className="files-edit-dirty">
					<i className="files-dirty-dot" aria-hidden="true" />
					{" "}
					Edited
				</span>
			)}
			{editorUi?.conflict && (
				<small className="files-edit-conflict">Conflict</small>
			)}
			<button
				type="button"
				className="primary files-edit-save"
				disabled={
					!editorUi?.dirty || editorUi.saving || editorUi.unavailable
				}
				onClick={() => void editorApi.current?.save()}
			>
				{editorUi?.saving && slowSave ? (
					<Spinner size={12} />
				) : savedFlash ? (
					<span className="files-edit-saved">
						<Check size={13} /> Saved
					</span>
				) : (
					"Save"
				)}
			</button>
			<button
				type="button"
				className="files-edit-done"
				onClick={requestExit}
			>
				Done
			</button>
			<span className="files-edit-more">
				<ActionMenu
					label="More"
					open={moreOpen}
					onOpenChange={setMoreOpen}
					items={[
						{ id: "done", label: "Done", onSelect: requestExit },
					]}
				/>
			</span>
		</div>
	) : canEdit && file ? (
		<button
			type="button"
			className="files-edit-open"
			disabled={!editable}
			title={editable ? `Edit ${selected?.name} (E)` : editReason}
			aria-label={editable ? "Edit file" : `Edit file: ${editReason}`}
			onClick={() => editable && setEditing(true)}
		>
			<Pencil size={14} />
			<span>Edit</span>
		</button>
	) : undefined;
	const previewKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
		const target = event.target as HTMLElement;
		if (
			target.closest("input,textarea,[contenteditable=true],.cm-editor") ||
			!matchesShortcut(event, chordFor('files.edit'))
		)
			return;
		if (canEdit && editable && !editing) {
			event.preventDefault();
			setEditing(true);
		}
	};
	const previewBody =
		previewValue?.kind === "image" ? (
			<>
				<ProjectImagePreview
					name={selected!.name}
					image={previewValue.image}
					svg={imageKind === "svg"}
					mode={imageMode}
					onMode={setImageMode}
				/>
				<small className="files-checksum">
					SHA-256 {previewValue.image.sha256}
				</small>
			</>
		) : file ? (
		editing ? (
			<ProjectFileEditor
				base={base}
				query={query}
				projectId={owner.projectId}
				threadId={owner.threadId}
				path={selected!.path}
				name={selected!.name}
				initial={file}
				active={active}
				apiRef={editorApi}
				onState={setEditorUi}
				onRequestExit={requestExit}
				onForceExit={exitEdit}
			/>
		) : (
			<>
				{imageKind === "svg" && imageMode === "source" && (
					<div className="files-image-bar">
						<FilesModeToggle
							options={imageModeOptions(true)}
							value="source"
							onChange={setImageMode}
						/>
					</div>
				)}
				{stale && (
					<p className="files-message" role="status">
						This file changed since the search. Showing current content;
						refresh search results before using the matching line.
					</p>
				)}
				{line !== undefined && lines && lineIndex >= lines.length && (
					<p className="files-message" role="status">
						The matching line is no longer available. Refresh the search.
					</p>
				)}
				{line !== undefined && lines && lineIndex < lines.length && (
					<p className="files-message files-limit">Matching line {line}</p>
				)}
				{file.binary ? (
					<p className="files-message">Binary file; no text preview.</p>
				) : file.text === "" ? (
					<p className="files-message">Empty text file</p>
				) : (
					<pre>
						{lines && line !== undefined && lineIndex < lines.length ? (
							<>
								{renderParts(lines.slice(0, lineIndex))}
								<mark className="files-matching-line" ref={matchLine}>
									{lines[lineIndex]}
								</mark>
								{renderParts(lines.slice(lineIndex + 1))}
							</>
						) : (
							file.text
						)}
					</pre>
				)}
				<small className="files-checksum">SHA-256 {file.sha256}</small>
			</>
		)
	) : null;
	const openEntry = (entry: FilesEntry, match: ProjectSearchMatch | null = null) => {
		const open = () => {
			setSelectedMatch(match);
			setImageMode(
				match?.kind === "text" && imageKindFor(entry.name) === "svg"
					? "source"
					: "fit",
			);
			if (selected?.path !== entry.path) setEditing(false);
			apply({ kind: "open", entry });
		};
		if (selected?.path === entry.path) open();
		else guarded(open);
	};
	const closeEntry = (entry: FilesEntry) => {
		const action = () => {
			if (entry.path === selected?.path) {
				setEditing(false);
				setSelectedMatch(null);
			}
			return announce({ kind: "close", path: entry.path }, "Closed", entry.path)
				.focus;
		};
		if (editing && editorApi.current?.isDirty() && entry.path === selected?.path) {
			setConfirm({
				name: selected?.name ?? "file",
				action: () => void action(),
			});
			return null;
		}
		return action();
	};
	return (
		<>
			<FilesView
				source="project"
				rootLabel="Project files"
				path={path}
				folder={folder}
				selected={selected}
				headerActions={headerActions}
				dirtyPath={editing && editorUi?.dirty ? selected?.path : undefined}
				onPreviewKeyDown={previewKeyDown}
				projectSearch={{
					available: searchAdapter.available,
					body: (openPreview) => (
						<ProjectSearch
							adapter={searchAdapter}
							owner={owner}
							active={active}
							refreshVersion={searchRefresh}
							selected={selectedMatch}
							onSelect={(match) => {
								openEntry(
									{
										name: match.path.split("/").at(-1)!,
										path: match.path,
										kind: "file",
									},
									match,
								);
								openPreview();
							}}
						/>
					),
				}}
				preview={{
					...preview,
					body: previewBody,
				}}
				copyTarget={copyTarget}
				contentCopy={contentCopy}
				limitNote={
					(folder.value?.entries.length ?? 0) >= 500
						? "Showing up to 500 entries; more files may exist."
						: undefined
				}
				onDirectory={(next) => {
					guarded(() => {
						setSelectedMatch(null);
						setImageMode("fit");
						setEditing(false);
						setPath(next);
						apply({ kind: "directory" });
					});
				}}
				onSelect={openEntry}
				projectPreviews={{
					slots,
					busy: preview.pending,
					failed: !!preview.error,
					status: slotStatus,
					capped: capReason,
					capLimit: PIN_LIMIT,
					onActivate: openEntry,
					onPinActive: (entry) => {
						announce({ kind: "pin", entry }, "Pinned", entry.path);
					},
					onUnpinActive: (entry) => {
						announce({ kind: "unpin", path: entry.path }, "Unpinned", entry.path);
					},
					onClose: closeEntry,
				}}
				onRefresh={() => {
					setSearchRefresh((value) => value + 1);
					folder.refresh();
					if (!editing) preview.refresh();
				}}
				onRetryFolder={folder.refresh}
				onRetryFile={preview.refresh}
			/>
			<Modal
				open={!!confirm}
				title={confirm ? `Save changes to ${confirm.name}?` : ""}
				onClose={() => setConfirm(null)}
			>
				{confirm && (
					<>
						<p>Your unsaved edits will be kept in the editor draft.</p>
						<footer className="dialog-actions">
							<button
								type="button"
								className="primary"
								onClick={() => {
									const pending = confirm;
									setConfirm(null);
									void editorApi.current
										?.save()
										.then((saved) => {
											if (saved) pending.action();
										});
								}}
							>
								Save
							</button>
							<button
								type="button"
								onClick={() => {
									const pending = confirm;
									setConfirm(null);
									editorApi.current?.discardDraft();
									pending.action();
								}}
							>
								Don't save
							</button>
							<button type="button" onClick={() => setConfirm(null)} autoFocus>
								Cancel
							</button>
						</footer>
					</>
				)}
			</Modal>
		</>
	);
}
