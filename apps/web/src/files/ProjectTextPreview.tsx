import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Popover } from "../../../../packages/ui-shell/Popover";
import {
	DEFAULT_PREFERENCES,
	type UiPreferences,
} from "../../../../packages/contracts/preferences";
import { ariaShortcut, shortcutKeys, shortcutPlatform } from "../keyboard-bindings";
import { matchesShortcut } from "../shell-layout";

/** One logical source line; `end` excludes its separator, which is text[start..end] never contains one. */
interface SourceLine {
	start: number;
	end: number;
}
/** Splits on LF, CRLF or bare CR; every separator delimits exactly one logical line and a trailing separator leaves one empty last line. */
export function parseSourceLines(text: string): SourceLine[] {
	const lines: SourceLine[] = [];
	let at = 0;
	for (const match of text.matchAll(/\r\n|\r|\n/g)) {
		lines.push({ start: at, end: match.index });
		at = match.index + match[0].length;
	}
	lines.push({ start: at, end: text.length });
	return lines;
}
function clamp(value: number, low: number, high: number) {
	return Math.max(low, Math.min(high, value));
}
/** Rows outside the host logical-line model, including the preview's phantom trailing row, are not attribution picks. */
export function canPickLineAttributionRow(row: number, lineCount: number): boolean {
	return Number.isInteger(row) && row >= 1 && row <= lineCount;
}
/** Strict whole-number parse: optional whitespace, optional sign, base-10 digits only; null rejects fractions, exponents, letters and unsafe integers. */
export function parseGoToLine(raw: string): number | null {
	const trimmed = raw.trim();
	if (!/^[+-]?\d+$/.test(trimmed)) return null;
	const value = Number(trimmed);
	return Number.isSafeInteger(value) ? value : null;
}

interface ProjectTextPreviewProps {
	text: string;
	wrap: boolean;
	onToggleWrap: () => void;
	/** True while a replacement read is in flight: the shown text is stale, so navigation stays disabled. */
	pending?: boolean;
	preferences?: UiPreferences;
	/** Fresh search target: line to reveal centrally and highlight. `targetSeq` must increase per new target so repeats re-reveal. */
	targetLine?: number;
	targetSeq?: number;
	/** Line-attribution pick mode and retained logical line highlight. */
	attribution?: { active: boolean; line: number | null; lineCount: number; onPick: (line: number) => void };
	/** True when the target came from a file-reference reveal: the line pulses once on landing. */
	targetPulse?: boolean;
}

export function ProjectTextPreview({
	text,
	wrap,
	onToggleWrap,
	pending = false,
	preferences = DEFAULT_PREFERENCES,
	targetLine,
	targetSeq = 0,
	attribution,
	targetPulse = false,
}: ProjectTextPreviewProps) {
	const lines = useMemo(() => parseSourceLines(text), [text]);
	const scrollRef = useRef<HTMLDivElement>(null);
	const probeRef = useRef<HTMLSpanElement>(null);
	const goButtonRef = useRef<HTMLButtonElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const [view, setView] = useState({ top: 0, height: 0, widthGuess: 400 });
	const [lineHeight, setLineHeight] = useState(20);
	const [charWidth, setCharWidth] = useState(8);
	const [measured, setMeasured] = useState<Map<number, number>>(new Map());
	const [selection, setSelection] = useState<{ a: number; b: number } | null>(
		null,
	);
	const [target, setTarget] = useState<number | null>(null);
	const [gotoOpen, setGotoOpen] = useState(false);
	const [gotoError, setGotoError] = useState("");
	const [status, setStatus] = useState("");
	const dragRef = useRef<{ active: boolean; anchor: number }>({
		active: false,
		anchor: 0,
	});
	const anchorRef = useRef<{ line: number; delta: number } | null>(null);
	const pendingReveal = useRef<number | null>(null);
	const measureQueue = useRef<Map<number, number>>(new Map());

	const total = lines.length;
	// Estimated height for an unmeasured row: one line no-wrap; in wrap guess by character count per row width.
	const estimate = useCallback(
		(index: number) => {
			if (!wrap) return lineHeight;
			const known = measured.get(index);
			if (known !== undefined) return Math.max(lineHeight, known);
			const cols = Math.max(1, Math.floor((view.widthGuess ?? 1) / charWidth));
			return (
				lineHeight *
				Math.max(1, Math.ceil((lines[index]!.end - lines[index]!.start) / cols))
			);
		},
		[wrap, measured, lineHeight, charWidth, lines, view],
	);
	const { prefix, fullHeight } = useMemo(() => {
		const prefix = new Float64Array(total + 1);
		for (let i = 0; i < total; i++) prefix[i + 1] = prefix[i]! + estimate(i);
		return { prefix, fullHeight: prefix[total]! };
	}, [estimate, total]);
	const lower = useCallback(
		(offset: number) => {
			let low = 0,
				high = total;
			while (low < high) {
				const mid = (low + high) >> 1;
				if (prefix[mid + 1]! <= offset) low = mid + 1;
				else high = mid;
			}
			return low;
		},
		[prefix, total],
	);
	// Latest layout values for event handlers registered once.
	const lowerRef = useRef(lower);
	lowerRef.current = lower;
	const prefixRef = useRef(prefix);
	prefixRef.current = prefix;
	const revealRef = useRef<(line: number) => void>(() => {});
	const overscan = Math.max(view.height, 200);
	const first = lower(Math.max(0, view.top - overscan));
	const last = Math.min(
		total - 1,
		lower(view.top + view.height + overscan - 1),
	);
	const digits = String(total).length;
	const gutterCh = Math.max(4, digits + 2);
	// Centers a logical line, when the scroller has a real height. Returns false before layout so callers can retry.
	const scrollTo = useCallback(
		(index: number) => {
			const scroller = scrollRef.current;
			if (!scroller || scroller.clientHeight === 0) return false;
			const prefix = prefixRef.current,
				rowTop = prefix[index]!,
				rowHeight = Math.max(lineHeight, estimate(index));
			const top = clamp(
				rowTop + rowHeight / 2 - scroller.clientHeight / 2,
				0,
				Math.max(0, prefix[total]! - scroller.clientHeight),
			);
			scroller.scrollTop = top;
			anchorRef.current = { line: index, delta: top - rowTop };
			return true;
		},
		[estimate, lineHeight, total],
	);
	const reveal = useCallback(
		(line: number) => {
			const index = clamp(line, 1, total) - 1;
			setTarget(index);
			setStatus(`Line ${index + 1} of ${total}`);
			pendingReveal.current = index;
			scrollTo(index);
		},
		[scrollTo, total],
	);
	revealRef.current = reveal;
	// A file/owner change clears the navigation highlight, selection and dialog; must precede the reveal effect.
	useEffect(() => {
		setTarget(null);
		setSelection(null);
		setGotoOpen(false);
		setStatus("");
	}, [text]);
	useEffect(() => {
		if (targetLine !== undefined && targetSeq) revealRef.current(targetLine);
	}, [targetLine, targetSeq]);
	// Never navigate stale content while a replacement read is in flight.
	useEffect(() => {
		if (pending) setGotoOpen(false);
	}, [pending]);
	// Opening the dialog pre-fills and selects the current target (or top visible line).
	const prefillGo = useCallback(() => {
		const input = inputRef.current, scroller = scrollRef.current;
		if (!input || !scroller) return;
		const top = scroller.getBoundingClientRect().top;
		const visible = Array.from(scroller.querySelectorAll<HTMLElement>(".files-text-row"))
			.find(row => row.getBoundingClientRect().bottom > top);
		input.value = String((target ?? Number(visible?.dataset.line ?? 0)) + 1);
		input.select();
	}, [target]);
	// Retries a pending reveal until the target row is mounted and measured, then recenters once.
	useLayoutEffect(() => {
		const pending = pendingReveal.current;
		if (pending === null || view.height === 0) return;
		if (!(first <= pending && pending <= last)) {
			scrollTo(pending);
			return;
		}
		if (wrap && !measured.has(pending)) return;
		pendingReveal.current = null;
		if (wrap) scrollTo(pending);
	}, [view, measured, wrap, first, last, scrollTo]);
	// Restore the logical-line anchor after heights shift so the view does not jump.
	useLayoutEffect(() => {
		const anchor = anchorRef.current,
			scroller = scrollRef.current;
		if (anchor && scroller && pendingReveal.current === null) {
			scroller.scrollTop = prefix[anchor.line]! + anchor.delta;
		}
	}, [prefix]);

	useEffect(() => {
		const probe = probeRef.current;
		if (probe) {
			setLineHeight(probe.offsetHeight || 20);
			setCharWidth(probe.offsetWidth / 10 || 8);
		}
	}, []);
	useEffect(() => {
		const scroller = scrollRef.current;
		if (!scroller) return;
		const update = () =>
			setView((current) => {
				const next = {
					top: scroller.scrollTop,
					height: scroller.clientHeight,
					widthGuess: scroller.clientWidth - gutterCh * charWidth - 20,
				};
				return current.top === next.top &&
					current.height === next.height &&
					current.widthGuess === next.widthGuess
					? current
					: next;
			});
		update();
		const observer = new ResizeObserver(update);
		observer.observe(scroller);
		let frame = 0;
		const onScroll = () => {
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				if (pendingReveal.current === null) {
					const line = lowerRef.current(scroller.scrollTop);
					anchorRef.current = {
						line,
						delta: scroller.scrollTop - prefixRef.current[line]!,
					};
				}
				update();
			});
		};
		scroller.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			observer.disconnect();
			scroller.removeEventListener("scroll", onScroll);
			if (frame) cancelAnimationFrame(frame);
		};
	}, [gutterCh, charWidth]);
	const rowObserver = useRef<ResizeObserver | null>(null);
	useEffect(() => {
		rowObserver.current = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const element = entry.target as HTMLElement,
					index = Number(element.dataset.line);
				if (!Number.isNaN(index) && entry.target.clientHeight > 0)
					measureQueue.current.set(index, entry.target.clientHeight);
			}
			if (measureQueue.current.size) {
				const batch = new Map(measureQueue.current);
				measureQueue.current.clear();
				setMeasured((current) => {
					const next = new Map(current);
					let changed = false;
					for (const [index, height] of batch)
						if (next.get(index) !== height) {
							next.set(index, height);
							changed = true;
						}
					return changed ? next : current;
				});
			}
		});
		return () => rowObserver.current?.disconnect();
	}, []);
	const observeRow = useCallback(
		(element: HTMLElement | null) => {
			if (!element || !rowObserver.current || !wrap) return;
			rowObserver.current.observe(element);
		},
		[wrap],
	);

	// Pointer -> source offset via the caret position inside a rendered row.
	const offsetAt = useCallback(
		(clientX: number, clientY: number): number | null => {
			const caret = (
				document as Document & {
					caretRangeFromPoint?: (
						x: number,
						y: number,
					) => Range | null;
				}
			).caretRangeFromPoint?.(clientX, clientY);
			if (!caret) return null;
			const cell = (
				caret.startContainer.nodeType === Node.ELEMENT_NODE
					? (caret.startContainer as HTMLElement)
					: caret.startContainer.parentElement
			)?.closest(".files-text-cell");
			if (!cell || !scrollRef.current?.contains(cell)) return null;
			const row = cell.closest<HTMLElement>("[data-line]");
			const index = Number(row?.dataset.line),
				line = lines[index];
			if (!line) return null;
			const walker = document.createTreeWalker(
				cell,
				NodeFilter.SHOW_TEXT,
			);
			let offset = 0,
				node: Node | null;
			while ((node = walker.nextNode())) {
				if (node === caret.startContainer) {
					offset += caret.startOffset;
					break;
				}
				offset += node.textContent!.length;
			}
			return clamp(line.start + offset, line.start, line.end);
		},
		[lines],
	);
	const onPointerDown = useCallback(
		(event: React.PointerEvent<HTMLDivElement>) => {
			const offset = offsetAt(event.clientX, event.clientY);
			if (offset === null) return;
			dragRef.current = { active: true, anchor: offset };
			setSelection({ a: offset, b: offset });
			event.currentTarget.setPointerCapture(event.pointerId);
		},
		[offsetAt],
	);
	const onPointerMove = useCallback(
		(event: React.PointerEvent<HTMLDivElement>) => {
			if (!dragRef.current.active) return;
			const scroller = scrollRef.current;
			if (scroller) {
				const rect = scroller.getBoundingClientRect();
				if (event.clientY < rect.top + 24) scroller.scrollTop -= 24;
				else if (event.clientY > rect.bottom - 24) scroller.scrollTop += 24;
			}
			const offset = offsetAt(event.clientX, event.clientY);
			if (offset !== null)
				setSelection({ a: dragRef.current.anchor, b: offset });
		},
		[offsetAt],
	);
	const endDrag = useCallback(() => {
		dragRef.current.active = false;
		setSelection((current) =>
			current && current.a === current.b ? null : current,
		);
	}, []);
	const onCopy = useCallback(
		(event: React.ClipboardEvent<HTMLDivElement>) => {
			if (!selection) return;
			const [low, high] =
				selection.a <= selection.b
					? [selection.a, selection.b]
					: [selection.b, selection.a];
			event.clipboardData.setData("text/plain", text.slice(low, high));
			event.preventDefault();
		},
		[selection, text],
	);
	const selectedRange =
		selection &&
		(selection.a <= selection.b
			? ([selection.a, selection.b] as const)
			: ([selection.b, selection.a] as const));

	const goChord = preferences.keybindings.filesGoToLine;
	const onKeyDown = useCallback(
		(event: React.KeyboardEvent<HTMLDivElement>) => {
			if (event.nativeEvent.isComposing) return;
			if (matchesShortcut(event.nativeEvent, goChord)) {
				if (pending) return;
				event.preventDefault();
				setGotoError("");
				setGotoOpen(true);
				return;
			}
			if (
				event.nativeEvent.key === "a" &&
				(event.nativeEvent.ctrlKey || event.nativeEvent.metaKey)
			) {
				event.preventDefault();
				setSelection({ a: 0, b: text.length });
			}
		},
		[goChord, text, pending],
	);
	const submitGo = useCallback(
		(raw: string) => {
			const value = parseGoToLine(raw);
			if (value === null) {
				setGotoError("Enter a whole line number.");
				inputRef.current?.focus();
				return;
			}
			const line = clamp(value, 1, total);
			reveal(line);
			setGotoOpen(false);
			scrollRef.current?.focus();
		},
		[reveal, total],
	);

	const rows = [];
	for (let index = first; index <= last; index++) {
		const line = lines[index]!,
			content = text.slice(line.start, line.end),
			sel =
				selectedRange &&
				line.end >= selectedRange[0] &&
				line.start <= selectedRange[1]
					? ([
							Math.max(line.start, selectedRange[0]) - line.start,
							Math.min(line.end, selectedRange[1]) - line.start,
						] as const)
					: null;
		rows.push(
			<div
				key={index}
				ref={wrap ? observeRow : undefined}
				className="files-text-row"
				data-line={index}
				data-attribution={attribution?.line === index + 1 ? "true" : undefined}
				onClick={attribution?.active && canPickLineAttributionRow(index + 1, attribution.lineCount) ? () => attribution.onPick(index + 1) : undefined}
				data-target={target === index ? "true" : undefined}
			>
				<span className="files-text-gutter" aria-hidden="true">
					{index + 1}
					{"\u00a0"}
				</span>
				<span
					className={
						target === index
							? `files-text-cell files-matching-line${attribution?.line === index + 1 ? " files-attribution-line" : ""}`
							: attribution?.line === index + 1
								? "files-text-cell files-attribution-line"
								: "files-text-cell"
					}
				>
					{sel ? (
						<>
							{content.slice(0, sel[0])}
							<mark className="files-text-selection">
								{content.slice(sel[0], sel[1])}
							</mark>
							{content.slice(sel[1])}
						</>
					) : targetPulse && target === index ? (
						<mark className="files-reveal-line" key={`reveal-${targetSeq}`}>{content}</mark>
					) : (
						content
					)}
					{content === "" ? "\u00a0" : null}
				</span>
			</div>,
		);
	}
	return (
		<div
			className="files-text-preview"
			data-wrap={wrap ? "true" : "false"}
			onKeyDown={onKeyDown}
			onCopy={onCopy}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={endDrag}
		>
			<div className="files-text-toolbar">
				<button
					type="button"
					aria-label="Wrap lines"
					aria-pressed={wrap}
					onClick={onToggleWrap}
				>
					Wrap
				</button>
				<button
					type="button"
					ref={goButtonRef}
					aria-label="Go to line"
					aria-keyshortcuts={ariaShortcut(goChord)}
					title={`Go to line (${shortcutKeys(goChord, shortcutPlatform())})`}
					disabled={pending}
					onClick={() => {
						setGotoError("");
						setGotoOpen((open) => !open);
					}}
				>
					Go to line
				</button>
			</div>
			<div
				ref={scrollRef}
				className="files-text-lines"
				role="region"
				aria-label="Numbered file text"
				tabIndex={0}
				style={{ "--files-gutter-ch": `${gutterCh}ch` } as React.CSSProperties}
			>
				<span
					ref={probeRef}
					className="files-text-probe"
					aria-hidden="true"
				>
					0000000000
				</span>
				<div style={{ height: prefix[first]! }} aria-hidden="true" />
				{rows}
				<div
					style={{ height: Math.max(0, fullHeight - prefix[last + 1]!) }}
					aria-hidden="true"
				/>
			</div>
			<span className="sr-only" role="status" aria-live="polite">
				{status}
			</span>
			<Popover
				anchor={goButtonRef}
				initialFocus={inputRef}
				onReady={prefillGo}
				open={gotoOpen}
				width={240}
				height={gotoError ? 190 : 164}
				preferredSide="below"
				align="end"
				onDismiss={() => setGotoOpen(false)}
				className="ui-control-popup files-goto-popover"
				onKeyDown={(event) => {
					if (
						!event.nativeEvent.isComposing &&
						matchesShortcut(event.nativeEvent, goChord)
					) {
						event.preventDefault();
						setGotoOpen(false);
					}
				}}
			>
				<form
					key={`${gotoOpen ? "open" : "closed"}-${target ?? -1}`}
					onSubmit={(event) => {
						event.preventDefault();
						submitGo(inputRef.current?.value ?? "");
					}}
				>
					<strong>Go to line</strong>
					<label htmlFor="files-goto-input">Line number</label>
					<input
						id="files-goto-input"
						ref={inputRef}
						inputMode="numeric"
						autoComplete="off"
						defaultValue={target !== null ? String(target + 1) : undefined}
						aria-describedby="files-goto-helper files-goto-error"
					/>
					<small id="files-goto-helper">Line 1 to {total}</small>
					{gotoError && (
						<small id="files-goto-error" role="alert">
							{gotoError}
						</small>
					)}
					<footer>
						<button type="button" onClick={() => setGotoOpen(false)}>
							Cancel
						</button>
						<button type="submit">Go</button>
					</footer>
				</form>
			</Popover>
		</div>
	);
}
