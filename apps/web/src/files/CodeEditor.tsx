import { useEffect, useRef } from "react";
import {
	Compartment,
	EditorState,
	Prec,
	Text,
	type Extension,
} from "@codemirror/state";
import {
	EditorView,
	drawSelection,
	highlightActiveLine,
	highlightActiveLineGutter,
	keymap,
	lineNumbers,
} from "@codemirror/view";
import {
	defaultKeymap,
	history,
	historyKeymap,
	indentWithTab,
} from "@codemirror/commands";
import {
	LanguageDescription,
	bracketMatching,
	indentOnInput,
	syntaxHighlighting,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import {
	closeSearchPanel,
	highlightSelectionMatches,
	search,
	searchKeymap,
	searchPanelOpen,
} from "@codemirror/search";
import { editLineSeparator } from "./manual-edit-state";
import { codeEditorTheme, codeHighlightStyle } from "./code-editor-theme";

/** Imperative surface the edit host uses: the doc the server will receive. */
export interface CodeEditorHandle {
	view: EditorView;
	/** Current document text (joined with the configured separator). */
	document(): string;
	/** Replace the whole document (disk reload, draft restore), keeping the cursor line when possible. */
	replaceAll(text: string): void;
	/** Mark the current document as the clean baseline (after a save). */
	rebase(): void;
	focus(): void;
}

interface CodeEditorProps {
	path: string;
	initialText: string;
	lineSeparator: "lf" | "crlf" | "mixed";
	/** Shell word-wrap preference (`data-word-wrap` on `.app-shell`). */
	wordWrap: boolean;
	readOnly?: boolean;
	/** The file text as loaded from disk; dirty is doc ≠ this baseline. */
	baselineText: string;
	onDirty: (dirty: boolean) => void;
	onSave: () => void;
	onDone: () => void;
	handleRef: { current: CodeEditorHandle | undefined };
}

export default function CodeEditor({
	path,
	initialText,
	lineSeparator,
	wordWrap,
	readOnly = false,
	baselineText,
	onDirty,
	onSave,
	onDone,
	handleRef,
}: CodeEditorProps) {
	const host = useRef<HTMLDivElement>(null);
	// The editor mounts once per open file; reloads flow through the handle.
	const initialProps = useRef({
		path,
		initialText,
		lineSeparator,
		wordWrap,
		readOnly,
		baselineText,
		onDirty,
		onSave,
		onDone,
		handleRef,
	});
	// The loaded-from-disk baseline stays internal so a restored draft still
	// compares dirty against the file it came from.
	const baselineDoc = useRef<Text | undefined>(undefined);
	useEffect(() => {
		const {
			path: editorPath,
			initialText: editorInitialText,
			lineSeparator: editorLineSeparator,
			wordWrap: editorWordWrap,
			readOnly: editorReadOnly,
			baselineText: editorBaselineText,
			onDirty: editorOnDirty,
			onSave: editorOnSave,
			onDone: editorOnDone,
			handleRef: editorHandleRef,
		} = initialProps.current;
		baselineDoc.current = Text.of(editorBaselineText.split("\n"));
		const language = new Compartment(),
			wrap = new Compartment();
		const view = new EditorView({
			parent: host.current!,
			state: EditorState.create({
				doc: editorInitialText,
				extensions: [
					lineNumbers(),
					highlightActiveLine(),
					highlightActiveLineGutter(),
					history(),
					drawSelection(),
					indentOnInput(),
					bracketMatching(),
					highlightSelectionMatches(),
					search({ top: true }),
					EditorState.lineSeparator.of(editLineSeparator(editorLineSeparator)),
					language.of([]),
					wrap.of(editorWordWrap ? EditorView.lineWrapping : []),
					EditorView.updateListener.of((update) => {
						if (update.docChanged)
							editorOnDirty(!(baselineDoc.current && update.state.doc.eq(baselineDoc.current)));
					}),
					Prec.highest(
						keymap.of([
							{
								key: "Mod-s",
								run: () => {
									editorOnSave();
									return true;
								},
							},
							{
								key: "Escape",
								run: () => {
									if (searchPanelOpen(view.state)) {
										closeSearchPanel(view);
										return true;
									}
									editorOnDone();
									return true;
								},
							},
						]),
					),
					keymap.of([
						...defaultKeymap,
						...historyKeymap,
						...searchKeymap,
						indentWithTab,
					]),
					editorReadOnly
						? [
								EditorState.readOnly.of(true),
								EditorView.editable.of(false),
							]
						: [],
					codeEditorTheme,
				syntaxHighlighting(codeHighlightStyle, { fallback: true }),
				],
			}),
		});
		editorHandleRef.current = {
			view,
			document: () => view.state.doc.toString(),
			replaceAll: (text) => {
				const scrollTop = view.scrollDOM.scrollTop;
				view.dispatch({
					changes: { from: 0, to: view.state.doc.length, insert: text },
				});
				baselineDoc.current = view.state.doc;
				view.scrollDOM.scrollTop = scrollTop;
			},
			rebase: () => {
				baselineDoc.current = view.state.doc;
			},
			focus: () => view.focus(),
		};
		let destroyed = false;
		const description = LanguageDescription.matchFilename(languages, editorPath);
		if (description)
			void description
				.load()
				.then((support) => {
					if (!destroyed)
						view.dispatch({
							effects: language.reconfigure(support as Extension),
						});
				})
				.catch(() => {});
		return () => {
			destroyed = true;
			editorHandleRef.current = undefined;
			view.destroy();
		};
	}, []);
	return <div className="gen-code-editor" ref={host} aria-label={`Edit ${path}`} />;
}
