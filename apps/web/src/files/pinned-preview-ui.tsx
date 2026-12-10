import {
	useLayoutEffect,
	useRef,
	type RefObject,
} from "react";
import { File, Pin, PinOff, X } from "lucide-react";
import { displayFilePath, type FilesEntry } from "./files-entry";
import {
	slotItems,
	slotLabels,
	type PreviewSlots,
	type SlotResult,
} from "./pinned-previews";

export interface ProjectPreviews {
	slots: PreviewSlots;
	busy: boolean;
	failed: boolean;
	status: string;
	capped: boolean;
	capLimit: number;
	onActivate: (entry: FilesEntry) => void;
	onPinActive: (entry: FilesEntry) => void;
	onUnpinActive: (entry: FilesEntry) => void;
	onClose: (entry: FilesEntry) => SlotResult["focus"];
}

export function FilesPreviewStrip({
	projectPreviews,
	openPreview,
	emptyFocusRef,
}: {
	projectPreviews: ProjectPreviews;
	openPreview: () => void;
	emptyFocusRef: RefObject<HTMLDivElement | null>;
}) {
	const slots = projectPreviews.slots,
		stripItems = slotItems(slots),
		stripLabels = slotLabels(slots);
	const selectRefs = useRef<(HTMLButtonElement | null)[]>([]),
		lastFocusedPath = useRef<string | null>(null),
		pendingSlotFocus = useRef<SlotResult["focus"]>(null);
	const rovingIndex = (() => {
		const active = stripItems.findIndex(
			(item) => item.entry.path === slots.activePath,
		);
		if (active >= 0) return active;
		const last = stripItems.findIndex(
			(item) => item.entry.path === lastFocusedPath.current,
		);
		return last >= 0 ? last : 0;
	})();
	useLayoutEffect(() => {
		const focus = pendingSlotFocus.current;
		pendingSlotFocus.current = null;
		if (!focus) return;
		if (focus.kind === "empty") {
			// The empty preview is a later sibling owned by the parent; this child
			// layout effect can run before that ref is attached in the same commit.
			queueMicrotask(() => emptyFocusRef.current?.focus({ preventScroll: true }));
			return;
		}
		const target = selectRefs.current[focus.index];
		target?.focus({ preventScroll: true });
		target?.scrollIntoView({ block: "nearest", inline: "nearest" });
	});
	const moveRoving = (from: number, delta: number | "first" | "last") => {
		const count = stripItems.length;
		if (!count) return;
		const index =
			delta === "first"
				? 0
				: delta === "last"
					? count - 1
					: (from + delta + count) % count;
		const target = selectRefs.current[index];
		target?.focus({ preventScroll: true });
		target?.scrollIntoView({ block: "nearest", inline: "nearest" });
	};
	const stripKeyDown = (index: number) => (event: React.KeyboardEvent) => {
		if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey)
			return;
		if (event.key === "ArrowLeft") {
			event.preventDefault();
			moveRoving(index, -1);
		} else if (event.key === "ArrowRight") {
			event.preventDefault();
			moveRoving(index, 1);
		} else if (event.key === "Home") {
			event.preventDefault();
			moveRoving(index, "first");
		} else if (event.key === "End") {
			event.preventDefault();
			moveRoving(index, "last");
		} else if (event.key === "Delete") {
			event.preventDefault();
			const item = stripItems[index];
			if (item)
				pendingSlotFocus.current = projectPreviews.onClose(item.entry);
		}
	};
	if (!stripItems.length) return null;
	return (
		<div
			className="files-preview-strip"
			role="toolbar"
			aria-label="Open project file previews"
		>
			{stripItems.map((item, index) => {
				const label = stripLabels.get(item.entry.path),
					isActive = item.entry.path === slots.activePath;
				return (
					<div
						key={item.entry.path}
						className={`files-preview-slot${item.pinned ? "" : " files-preview-slot-transient"}`}
						data-active={isActive || undefined}
					>
						{!item.pinned && !!slots.pins.length && (
							<i
								className="files-preview-separator"
								aria-hidden="true"
							/>
						)}
						<button
							type="button"
							className="files-preview-slot-select"
							ref={(element) => {
								selectRefs.current[index] = element;
							}}
							tabIndex={rovingIndex === index ? 0 : -1}
							aria-current={isActive || undefined}
							aria-busy={
								isActive && projectPreviews.busy ? true : undefined
							}
							aria-label={
								"Open " +
								displayFilePath(item.entry.path) +
								(item.pinned ? ", pinned" : ", preview")
							}
							title={displayFilePath(item.entry.path)}
							onClick={() => {
								projectPreviews.onActivate(item.entry);
								openPreview();
							}}
							onKeyDown={stripKeyDown(index)}
							onFocus={() => {
								lastFocusedPath.current = item.entry.path;
							}}
						>
							{item.pinned ? (
								<Pin size={14} aria-hidden="true" />
							) : (
								<File size={14} aria-hidden="true" />
							)}
							<span className="files-preview-slot-name">
								{displayFilePath(label?.primary ?? item.entry.name)}
								{label?.parent !== null &&
									label?.parent !== undefined && (
										<small>
											{" · " + displayFilePath(label.parent)}
										</small>
									)}
							</span>
							{isActive && projectPreviews.failed && (
								<small className="files-slot-error">Unavailable</small>
							)}
						</button>
						<button
							type="button"
							className="files-preview-slot-close"
							aria-label={
								"Close " + displayFilePath(item.entry.path)
							}
							onClick={() => {
								pendingSlotFocus.current = projectPreviews.onClose(
									item.entry,
								);
							}}
						>
							<X size={14} aria-hidden="true" />
						</button>
					</div>
				);
			})}
			<p className="files-slot-status" role="status" aria-live="polite" aria-atomic="true">
				{projectPreviews.status}
			</p>
		</div>
	);
}

export function FilesPinControl({
	selected,
	projectPreviews,
}: {
	selected: FilesEntry;
	projectPreviews: ProjectPreviews;
}) {
	const slots = projectPreviews.slots;
	const activePinned = slots.pins.some(
		(entry) => entry.path === slots.activePath,
	);
	return (
		<>
			<button
				type="button"
				className="files-pin-toggle"
				aria-pressed={activePinned}
				aria-disabled={
					!activePinned &&
					slots.pins.length >= projectPreviews.capLimit
						? true
						: undefined
				}
				aria-label={
					(activePinned ? "Unpin " : "Pin ") +
					displayFilePath(selected.path)
				}
				aria-describedby={
					projectPreviews.capped ? "files-pin-cap" : undefined
				}
				onClick={() =>
					activePinned
						? projectPreviews.onUnpinActive(selected)
						: projectPreviews.onPinActive(selected)
				}
			>
				{activePinned ? (
					<PinOff size={14} aria-hidden="true" />
				) : (
					<Pin size={14} aria-hidden="true" />
				)}
				<span>{activePinned ? "Unpin" : "Pin"}</span>
			</button>
			<small className="files-pin-count">
				{slots.pins.length + "/" + projectPreviews.capLimit + " pinned"}
			</small>
			{projectPreviews.capped && (
				<small id="files-pin-cap" className="files-pin-cap">
					Six files are pinned. Unpin or close one to pin
					another.
				</small>
			)}
		</>
	);
}
