import {
	useCallback,
	useEffect,
	useId,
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
import { parseSourceLines, ProjectTextPreview } from "./ProjectTextPreview";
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
import { Link2 } from "lucide-react";
import { authenticated, read } from "../api";
import { CopyButton } from "../CopyButton";
import type { GitHubFileLink } from "../../../../packages/contracts/github-file-link.ts";
import { useGitHubFileLink } from "./useGitHubFileLink";
import { FilesView, type FilesEntry } from "./FilesView";
import { ProjectSearch } from "./ProjectSearch";
import {
	DEFAULT_PREFERENCES,
	type UiPreferences,
} from "../../../../packages/contracts/preferences";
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
	preferences?: UiPreferences;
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
	preferences = DEFAULT_PREFERENCES,
}: ProjectFilesProps) {
	const [path, setPath] = useState(""),
		[slots, setSlots] = useState<PreviewSlots>(emptySlots),
		[bindingId, setBindingId] = useState<string | undefined>(),
		[selectedMatch, setSelectedMatch] = useState<ProjectSearchMatch | null>(
			null,
		),
		[wrapOverride, setWrapOverride] = useState<boolean | null>(null),
		[matchSeq, setMatchSeq] = useState(0),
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
	const wrap = wrapOverride ?? preferences.wordWrap;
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
	const [note, setNote] = useState<
		| {
				kind: "success" | "unavailable" | "check-failed" | "copy-failed";
				link?: GitHubFileLink;
				leaving?: boolean;
		  }
		| null
	>(null);
	const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
		noteId = useId();
	// The note belongs to the selected file: a new selection replaces it.
	useEffect(() => {
		setNote(null);
		if (noteTimer.current) {
			clearTimeout(noteTimer.current);
			noteTimer.current = null;
		}
	}, [selected?.path, path]);
	const dismissNote = () => {
		setNote((current) => (current ? { ...current, leaving: true } : null));
		noteTimer.current = setTimeout(() => {
			noteTimer.current = null;
			setNote(null);
		}, 140);
	};
	const accepted = !!(
		selected &&
		file &&
		!file.binary &&
		!preview.pending &&
		!preview.error
	);
	const link = useGitHubFileLink(
		base,
		query,
		accepted && selected
			? {
					projectId: owner.projectId,
					threadId: owner.threadId,
					path: selected.path,
					sha256: file!.sha256,
				}
			: null,
	);
	const checking = accepted && link.pending,
		ready = link.value?.state === "ready" ? link.value : null,
		unavailable = link.value?.state === "unavailable" ? link.value : null,
		checkFailed = !!link.error,
		hiddenReason = !!unavailable &&
			["no-origin", "origin-not-github"].includes(unavailable.reason);
	const reasonText = (
		data: Extract<GitHubFileLink, { state: "unavailable" }>,
	): string => {
		switch (data.reason) {
			case "detached-head":
				return "No GitHub link: HEAD is detached. Check out a branch.";
			case "unborn-head":
				return "No GitHub link: this branch has no commits yet.";
			case "no-upstream":
				return `No GitHub link: no fetched origin branch for ${data.detail?.branch ?? ""}.`;
			case "upstream-not-origin":
				return "No GitHub link: this branch tracks a remote other than origin.";
			case "not-on-upstream":
				return `No GitHub link: commit ${(data.detail?.commit ?? "").slice(0, 7)} isn’t on ${data.detail?.upstream ?? ""} yet. Push, then fetch.`;
			case "untracked":
				return "No GitHub link: this file isn’t committed.";
			case "not-regular-file":
				return "No GitHub link: links are only available for regular files.";
			case "changed":
				return "No GitHub link: this file differs from the committed version.";
			case "binary":
			case "not-utf8":
				return "No GitHub link: only text files can be linked.";
			case "preview-stale":
			case "changed-during-check":
				return "No GitHub link: the file changed. Refresh and try again.";
			default:
				return "Couldn’t check the GitHub link.";
		}
	};
	const showSuccessNote = (data: GitHubFileLink) => {
		setNote({ kind: "success", link: data });
		if (noteTimer.current) clearTimeout(noteTimer.current);
		noteTimer.current = setTimeout(() => {
			noteTimer.current = null;
			dismissNote();
		}, 6000);
	};
	const reasonNote = (data: Extract<GitHubFileLink, { state: "unavailable" }>) => {
		switch (data.reason) {
			case "detached-head":
				return "No GitHub link: HEAD is detached. Check out a branch.";
			case "unborn-head":
				return "No GitHub link: this branch has no commits yet.";
			case "no-upstream":
				return (
					<>
						No GitHub link: no fetched origin branch for{" "}
						<code>{data.detail?.branch ?? ""}</code>.
					</>
				);
			case "upstream-not-origin":
				return "No GitHub link: this branch tracks a remote other than origin.";
			case "not-on-upstream":
				return (
					<>
						No GitHub link: commit{" "}
						<code>{(data.detail?.commit ?? "").slice(0, 7)}</code> isn’t on{" "}
						<code>{data.detail?.upstream ?? ""}</code> yet. Push, then
						fetch.
					</>
				);
			case "untracked":
				return "No GitHub link: this file isn’t committed.";
			case "not-regular-file":
				return "No GitHub link: links are only available for regular files.";
			case "changed":
				return "No GitHub link: this file differs from the committed version.";
			case "binary":
			case "not-utf8":
				return "No GitHub link: only text files can be linked.";
			case "preview-stale":
			case "changed-during-check":
				return "No GitHub link: the file changed. Refresh and try again.";
			default:
				return "Couldn’t check the GitHub link.";
		}
	};
	const stale = !!(
		selectedMatch &&
		file &&
		file.sha256.toLowerCase() !== selectedMatch.sha256.toLowerCase()
	);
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
	const logical = file?.text !== null && file?.text !== undefined ? parseSourceLines(file.text).length : 0;
	const missing = !!line && line > logical;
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
				!missing
				? {
						text: `${selected.path}:${line}`,
						label: "Copy file reference",
					}
				: { text: selected.path, label: "Copy relative path" }
			: undefined;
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
				{missing && (
					<p className="files-message" role="status">
						The matching line is no longer available. Refresh the search.
					</p>
				)}
				{line !== undefined && !missing && (
					<p className="files-message files-limit">Matching line {line}</p>
				)}
				{file.binary ? (
					<p className="files-message">Binary file; no text preview.</p>
				) : (
					<>
						{file.text === "" && (
							<p className="files-message">Empty text file</p>
						)}
						<ProjectTextPreview
							text={file.text ?? ""}
							wrap={wrap}
							pending={preview.pending}
							onToggleWrap={() =>
								setWrapOverride((value) =>
									value === null ? !wrap : !value,
								)
							}
							preferences={preferences}
							targetLine={missing ? undefined : line ?? undefined}
							targetSeq={matchSeq}
						/>
					</>
				)}
				<small className="files-checksum">SHA-256 {file.sha256}</small>
			</>
		)
	) : null;
	const openEntry = (entry: FilesEntry, match: ProjectSearchMatch | null = null) => {
		const open = () => {
			setSelectedMatch(match);
			if (match) setMatchSeq((value) => value + 1);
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
				previewActions={
					accepted && !link.hidden && !hiddenReason ? (
						<span
							className={`files-permalink-wrap${
								checking
									? " files-permalink-checking"
									: !ready
										? " files-permalink-unavailable"
										: ""
							}`}
						>
						<CopyButton
							text={ready?.url ?? ""}
							label="Copy GitHub permalink"
							icon={Link2}
							copiedLabel="Copied GitHub link"
							srLabel=""
							failureMessage="Copy failed. Try again."
							disabled={!ready}
							busy={checking}
							tooltip={
								checking
									? "Checking GitHub link…"
									: unavailable
										? reasonText(unavailable)
										: checkFailed
											? "Couldn’t check the GitHub link."
											: undefined
							}
							describedBy={note ? noteId : undefined}
							onCopied={() => ready && showSuccessNote(ready)}
							onFailure={() => setNote({ kind: "copy-failed" })}
							onDisabledPress={() => {
								if (checking) return;
								if (checkFailed || unavailable?.reason === "check-failed")
									setNote({ kind: "check-failed", link: link.value! });
								else if (unavailable) setNote({ kind: "unavailable", link: unavailable });
							}}
						/>
						</span>
					) : null
				}
				previewNote={
					note ? (
						<p
							id={noteId}
							className={`files-permalink-note${note.kind === "check-failed" || note.kind === "copy-failed" ? " files-permalink-danger" : ""}${note.leaving ? " files-permalink-leaving" : ""}`}
							role="status"
						>
							{note.kind === "success" && note.link?.state === "ready" ? (
								<>
									Copied link to <code>{note.link.commit.slice(0, 7)}</code>{" "}
									on <code>{note.link.upstream}</code> (last fetch). People
									need access to <code>{note.link.repository}</code> to open
									it.
								</>
							) : note.kind === "unavailable" && note.link?.state === "unavailable" ? (
								reasonNote(note.link)
							) : note.kind === "check-failed" ? (
								<>
									Couldn’t check the GitHub link.{" "}
									<button
										type="button"
										className="files-permalink-retry"
										onClick={() => {
											setNote(null);
											link.refresh();
										}}
									>
										Retry
									</button>
								</>
							) : (
								"Copy failed. Try again."
							)}
						</p>
					) : null
				}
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
