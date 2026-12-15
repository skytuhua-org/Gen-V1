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
import { toast } from "../../../../packages/ui-shell/Toast";
import { Modal } from "../../../../packages/ui-shell/Modal";
import { Spinner } from "../../../../packages/ui-shell/Feedback";
import { ActionMenu } from "../../../../packages/ui-shell/ActionMenu";
import { matchesShortcut } from "../shell-layout";
import { chordFor } from "../keyboard-bindings";
import { FilesView, displayFilePath, type FilesEntry } from "./FilesView";
import type { FileMenuAction } from "./FileContextMenu";
import { FilesMarkdownPreview } from "./MarkdownPreview";
import { isMarkdownFileName } from "./markdown-references";
import { ProjectTextPreview } from "./ProjectTextPreview";
import { parseSourceLines } from "./text-preview-layout";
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
import { CopyButton } from "../CopyButton";
import type { GitHubFileLink } from "../../../../packages/contracts/github-file-link.ts";
import { useGitHubFileLink } from "./useGitHubFileLink";
import { ProjectSearch } from "./ProjectSearch";
import { referenceFolder, referenceName } from "../file-references";
import type { FileRevealRequest } from "./file-reveal";
import {
	DEFAULT_PREFERENCES,
	type UiPreferences,
} from "../../../../packages/contracts/preferences";
import {
	unavailableProjectSearch,
	type ProjectSearchAdapter,
	type ProjectSearchMatch,
} from "./project-search-api";
import {
	lookupLineAttribution,
	useLineAttribution,
} from "./line-attribution";
import { lineAttributionTextLineCount } from "../../../../packages/contracts/file-line-attribution.ts";
import { useFilesRead } from "./useFilesRead";
import { readEditCapability } from "./manual-edit-api";
import { editDisabledReason } from "./manual-edit-state";
import { checkedResponse } from "../response-validation";
import { projectFileResponseSchema, projectFolderResponseSchema, type ProjectFileResponse } from "../../../../packages/contracts/project-files";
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

type ProjectFile = ProjectFileResponse;
type ProjectPreview =
	| { kind: "text"; file: ProjectFile }
	| { kind: "image"; image: ProjectImage };
// Bound on rendered Markdown; larger documents stay in source view.
const MARKDOWN_RENDER_LIMIT = 256 * 1024;
interface ProjectFilesProps {
	base: string;
	query: string;
	active: boolean;
	fallback: ReactNode;
	searchAdapter?: ProjectSearchAdapter;
	preferences?: UiPreferences;
	/** One-shot host reveal request; consumed exactly once via onRevealHandled. */
	reveal?: FileRevealRequest | null;
	onRevealHandled?: (id: number) => void;
	onOpenTerminalIn?: (dir: { path: string; proof: string }) => Promise<void>;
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
	onOpenTerminalIn,
	searchAdapter = unavailableProjectSearch,
	preferences = DEFAULT_PREFERENCES,
	reveal = null,
	onRevealHandled,
}: ProjectFilesProps) {
	const [path, setPath] = useState(""),
		[slots, setSlots] = useState<PreviewSlots>(emptySlots),
		[bindingId, setBindingId] = useState<string | undefined>(),
		[launching, setLaunching] = useState(false),
		[launchError, setLaunchError] = useState<string | null>(null),
		[lastAttempt, setLastAttempt] = useState<{
			path: string;
			proof: string;
		} | null>(null),
		[selectedMatch, setSelectedMatch] = useState<ProjectSearchMatch | null>(
			null,
		),
		[wrapOverride, setWrapOverride] = useState<boolean | null>(null),
		[matchSeq, setMatchSeq] = useState(0),
		[revealLine, setRevealLine] = useState<number>(),
		[revealVersion, setRevealVersion] = useState(0),
		[imageMode, setImageMode] = useState<FilesMode>("fit"),
		[capReason, setCapReason] = useState(false),
		[slotStatus, setSlotStatus] = useState(""),
		[searchRefresh, setSearchRefresh] = useState(0),
		[attributionLine, setAttributionLine] = useState<number | null>(null),
		[editing, setEditing] = useState(false),
		[editorUi, setEditorUi] = useState<EditorUiState | null>(null),
		[moreOpen, setMoreOpen] = useState(false),
		[savedFlash, setSavedFlash] = useState(false),
		[slowSave, setSlowSave] = useState(false),
		[confirm, setConfirm] = useState<{
			name: string;
			action: () => void;
		} | null>(null),
		[modeOverride, setModeOverride] = useState<"preview" | "source" | null>(
			null,
		),
		[pendingFragment, setPendingFragment] = useState<{
			path: string;
			fragment: string;
		} | null>(null),
		[previewFocusNonce, setPreviewFocusNonce] = useState(0);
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
	const inFlight = useRef(false);
	const bridge =
		typeof window !== "undefined" ? window.harnessDesktop : undefined;
	const fileActions = bridge?.projectPath
		? {
				run: async (entry: FilesEntry, action: FileMenuAction) => {
					if (inFlight.current) return;
					inFlight.current = true;
					try {
						await Promise.race([
							bridge.projectPath!({
								projectId: owner.projectId,
								...(owner.threadId
									? { threadId: owner.threadId }
									: {}),
								path: entry.path,
								action,
							}),
							new Promise<never>((_resolve, reject) =>
								setTimeout(() => reject(Error("timeout")), 15000),
							),
						]);
					} catch (cause) {
						const message =
							cause instanceof Error && cause.message === "timeout"
								? "Gen could not reach the local host. Try again."
								: cause instanceof Error && cause.message
									? cause.message
									: "Gen could not reach the local host. Try again.";
						toast(message, { tone: "error" });
					} finally {
						inFlight.current = false;
					}
				},
			}
		: undefined;
	const readFolder = useCallback(
		(signal: AbortSignal) => {
			const params = new URLSearchParams(query);
			if (path) params.set("path", path);
			if (onOpenTerminalIn) params.set("terminalLaunch", "1");
			return authenticated(() =>
				fetch(base + "/files?" + params, {
					credentials: "same-origin",
					cache: "no-store",
					signal,
				}),
			)
				.then(read<unknown>).then(value=>checkedResponse(projectFolderResponseSchema,value,"The project folder response is invalid."))
				.then((data) => {
					adoptBinding(data.bindingId, true);
					return data;
				});
		},
		[base, query, path, onOpenTerminalIn],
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
				.then(read<unknown>).then(value=>checkedResponse(projectFileResponseSchema,value,"The project file response is invalid."))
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
	const launchTerminal = (dirPath: string, proof: string) => {
		if (launching || !onOpenTerminalIn) return;
		setLaunching(true);
		setLaunchError(null);
		setLastAttempt({ path: dirPath, proof });
		onOpenTerminalIn({ path: dirPath, proof })
			.catch((error: unknown) =>
				setLaunchError(
					error instanceof Error
						? error.message
						: "The terminal could not be opened in this folder.",
				),
			)
			.finally(() => setLaunching(false));
	};
	const openTerminalIn = onOpenTerminalIn
		? {
				pending: launching,
				error: launchError,
				onRetry: () => {
					if (lastAttempt)
						launchTerminal(lastAttempt.path, lastAttempt.proof);
				},
				open: launchTerminal,
			}
		: undefined;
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
	const editorLinkClean = !!(
		!editing ||
		(editorUi &&
			!editorUi.dirty &&
			!editorUi.saving &&
			!editorUi.conflict &&
			!editorUi.unavailable)
	);
	const linkSha256 = editing ? editorUi?.sha256 : file?.sha256;
	const accepted = !!(
		selected &&
		file &&
		linkSha256 &&
		editorLinkClean &&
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
					sha256: linkSha256!,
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
	const line =
		selectedMatch?.kind === "text" && !stale
			? selectedMatch.line
			// R8: binary, unreadable AND EMPTY text files show their existing preview
			// messages and ignore the line - an empty file has no line 1 to highlight.
			: file?.binary || file?.text === null || file?.text === "" ? undefined : revealLine;
	const attribution = file?.lineAttribution,
		logicalLines = file?.text != null ? lineAttributionTextLineCount(file.text) : 0,
		attributionEligible = attribution?.kind === "eligible" && attribution.lineCount === logicalLines,
		attributionProof = attribution?.kind === "eligible" ? attribution.previewProof : "";
	const attributionControl = useLineAttribution({
		eligible: attributionEligible,
		reason: attribution?.kind === "unavailable" ? attribution.reason : "unavailable",
		lineCount: attribution?.kind === "eligible" ? attribution.lineCount : 0,
		fence: [active, owner.projectId, owner.threadId, bindingId, selected?.path, file?.sha256, attributionProof, preview.pending].join("|"),
		preferredLine: line ?? undefined,
		lookup: (selectedLine, signal) =>
			lookupLineAttribution(
				base,
				owner.threadId,
				{
					path: selected!.path,
					previewSha256: file!.sha256,
					previewProof: attributionProof,
					line: selectedLine,
				},
				signal,
			),
		onLine: setAttributionLine,
		onRefreshPreview: preview.refresh,
	});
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
	// A new file resets the default view mode; a pending heading target survives
	// only while it still names the selected document.
	useEffect(() => {
		setModeOverride(null);
		setPendingFragment((current) =>
			current && current.path !== selected?.path ? null : current,
		);
	}, [selected?.path]);
	const markdown = !!selected && isMarkdownFileName(selected.name),
		effectiveMode: "preview" | "source" =
			selectedMatch?.kind === "text" || revealLine !== undefined
				? "source"
				: (modeOverride ?? (markdown ? "preview" : "source"));
	const changeMode = (next: "preview" | "source") => {
		if (next === "preview") { setSelectedMatch(null); setRevealLine(undefined); }
		setModeOverride(next);
	};
	// Markdown links navigate through the same Files selection path; the target
	// keeps the existing read authority, and a fragment resolves after render.
	const navigateMarkdown = useCallback(
		(target: string, fragment: string | null) => {
			setSelectedMatch(null);
			setRevealLine(undefined);
			setPendingFragment(fragment ? { path: target, fragment } : null);
			if (target !== selected?.path) {
				const open = () => {
					// The clicked reference unmounts with this document; without a
					// heading target, request the host focus handoff so keyboard
					// users land in the preview instead of losing their place.
					if (!fragment) setPreviewFocusNonce((nonce) => nonce + 1);
					apply({
						kind: "open",
						entry: {
							name: target.split("/").at(-1)!,
							path: target,
							kind: "file",
						},
					});
				};
				if (editing && editorApi.current?.isDirty())
					setConfirm({ name: selected?.name ?? "file", action: open });
				else open();
			}
		},
		[selected?.path, apply, editing],
	);
	// Reveal requests arrive from assistant file references; one-shot per id.
	useEffect(() => {
		if (
			!active ||
			!reveal ||
			reveal.projectId !== owner.projectId ||
			(reveal.threadId !== null && reveal.threadId !== owner.threadId)
		)
			return;
		setSelectedMatch(null);
		setPendingFragment(null);
		setPath(referenceFolder(reveal.path));
		const entry = {
			name: referenceName(reveal.path),
			path: reveal.path,
			kind: "file" as const,
		};
		if (selected?.path === reveal.path) preview.refresh();
		else if (editing && editorApi.current?.isDirty())
			setConfirm({ name: selected?.name ?? "file", action: () => apply({ kind: "open", entry }) });
		else {
			if (selected?.path !== entry.path) setEditing(false);
			apply({ kind: "open", entry });
		}
		setRevealLine(reveal.line);
		setRevealVersion((value) => value + 1);
		setMatchSeq((value) => value + 1);
		onRevealHandled?.(reveal.id);
	}, [reveal, active]);
	if (folder.errorCode === "PROJECT_NOT_CONNECTED") return fallback;
	const referenceTarget = revealLine !== undefined;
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
	const exitEdit = () => {
		setEditing(false);
		// Leaving the editor unmounts the focused CodeMirror surface; without a
		// handoff keyboard users drop to the document body. Land in the preview
		// through the same host mechanism as in-document navigation.
		setPreviewFocusNonce((nonce) => nonce + 1);
		preview.refresh();
	};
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
	const renderTextPreview = (text: string | null | undefined) => (
		<ProjectTextPreview
			text={text ?? ""}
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
			attribution={{ active: attributionControl.open && attributionEligible, line: attributionLine, lineCount: attribution?.kind === "eligible" ? attribution.lineCount : 0, onPick: attributionControl.pick }}
			targetPulse={revealLine !== undefined && selectedMatch === null}
		/>
	);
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
			<div key={effectiveMode} className="files-mode-enter">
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
						{referenceTarget
							? `Line ${line} is past the end of this file.`
							: "The matching line is no longer available. Refresh the search."}
					</p>
				)}
				{line !== undefined && !missing && (
					<p className="files-message files-limit" role={referenceTarget ? "status" : undefined}>
						{referenceTarget ? `Line ${line}` : `Matching line ${line}`}
					</p>
				)}
				{file.binary || file.text === null ? (
					<p className="files-message">Binary file; no text preview.</p>
				) : effectiveMode === "preview" && markdown ? (
					new Blob([file.text]).size > MARKDOWN_RENDER_LIMIT ? (
						<>
							<p className="files-message" role="status">
								Too large to render. Showing source.
							</p>
							{renderTextPreview(file.text)}
						</>
					) : (
						<FilesMarkdownPreview
							key={selected!.path}
							text={file.text}
							path={selected!.path}
							base={base}
							query={query}
							revision={file}
							pendingFragment={
								pendingFragment?.path === selected!.path
									? pendingFragment.fragment
									: null
							}
							onFragmentHandled={(found) => {
								if (found) setPendingFragment(null);
							}}
							onNavigate={navigateMarkdown}
						/>
					)
				) : (
					<>
						{file.text === "" && (
							<p className="files-message">Empty text file</p>
						)}
						{renderTextPreview(file.text)}
					</>
				)}
				<small className="files-checksum">SHA-256 {file.sha256}</small>
			</div>
		)
	) : null;
	const openEntry = (entry: FilesEntry, match: ProjectSearchMatch | null = null) => {
		const open = () => {
			setSelectedMatch(match);
			setRevealLine(undefined);
			if (match) setPendingFragment(null);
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
				terminalLaunch={openTerminalIn}
				source="project"
				previewFocusNonce={previewFocusNonce}
				rootLabel="Project files"
				path={path}
				folder={folder}
				selected={selected}
				headerActions={headerActions}
				lineAttribution={attribution && selected ? { action: attributionControl.action, inspector: attributionControl.inspector } : undefined}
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
					controls:
						markdown && file && !file.binary && file.text !== null && !editing ? (
							<span
								className="files-mode"
								role="group"
								aria-label="Preview mode"
							>
								<button
									type="button"
									aria-pressed={effectiveMode === "preview"}
									onClick={() => changeMode("preview")}
								>
									Preview
								</button>
								<button
									type="button"
									aria-pressed={effectiveMode === "source"}
									onClick={() => changeMode("source")}
								>
									Source
								</button>
							</span>
						) : undefined,
					body: previewBody,
				}}
				copyTarget={copyTarget}
				revealVersion={revealVersion}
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
				fileActions={fileActions}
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
