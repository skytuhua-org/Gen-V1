import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type {
	CSSProperties,
	KeyboardEvent as ReactKeyboardEvent,
	PointerEvent as ReactPointerEvent,
} from "react";
import type { DiagramDocument } from "./contracts";
import { diagramLayout, nodeColors } from "./diagram";

const edgeDisplayLabel = (label: string) => {
	const characters = Array.from(label);
	return characters.length > 48 ? `${characters.slice(0, 47).join("")}…` : label;
};
export function VisualCanvas({
	document,
	selected,
	select,
}: {
	document: DiagramDocument;
	selected: string;
	select: (id: string) => void;
}) {
	const layout = useMemo(() => diagramLayout(document), [document]),
		viewportRef = useRef<HTMLDivElement>(null),
		autoFit = useRef(true),
		[view, setView] = useState({ x: 12, y: 12, zoom: 1 });
	const viewRef = useRef(view);
	viewRef.current = view;
	const fit = useCallback(() => {
		const rect = viewportRef.current?.getBoundingClientRect();
		if (rect && rect.width > 0 && rect.height > 0) {
			const narrow = rect.width < 700;
			setView({
				x: 16,
				y: 16,
				zoom: Math.max(
					narrow ? 0.6 : 0.2,
					Math.min(
						1.5,
						(rect.width - 32) / layout.width,
						(rect.height - 32) / layout.height,
					),
				),
			});
		}
	}, [layout.width, layout.height]);
	useLayoutEffect(() => {
		autoFit.current = true;
		fit();
		const observer = new ResizeObserver(() => {
			if (autoFit.current) fit();
		});
		if (viewportRef.current) observer.observe(viewportRef.current);
		return () => observer.disconnect();
	}, [fit, document]);
	useEffect(() => {
		const element = viewportRef.current;
		if (!element) return;
		const wheel = (event: WheelEvent) => {
			event.preventDefault();
			autoFit.current = false;
			const rect = element.getBoundingClientRect(),
				x = event.clientX - rect.left,
				y = event.clientY - rect.top;
			setView((value) => {
				const zoom = Math.max(
					0.2,
					Math.min(2.5, value.zoom * Math.exp(-event.deltaY * 0.001)),
				);
				return {
					zoom,
					x: x - ((x - value.x) * zoom) / value.zoom,
					y: y - ((y - value.y) * zoom) / value.zoom,
				};
			});
		};
		element.addEventListener("wheel", wheel, { passive: false });
		return () => element.removeEventListener("wheel", wheel);
	}, []);
	function viewportKey(event: ReactKeyboardEvent<HTMLDivElement>) {
		if (event.target !== event.currentTarget) return;
		const distance = event.shiftKey ? 120 : 40;
		let handled = true;
		if (event.key === "ArrowLeft") {
			autoFit.current = false;
			setView((value) => ({ ...value, x: value.x + distance }));
		} else if (event.key === "ArrowRight") {
			autoFit.current = false;
			setView((value) => ({ ...value, x: value.x - distance }));
		} else if (event.key === "ArrowUp") {
			autoFit.current = false;
			setView((value) => ({ ...value, y: value.y + distance }));
		} else if (event.key === "ArrowDown") {
			autoFit.current = false;
			setView((value) => ({ ...value, y: value.y - distance }));
		} else if (event.key === "Home" || event.key === "0") {
			autoFit.current = true;
			fit();
		} else if (event.key === "+" || event.key === "=") {
			autoFit.current = false;
			setView((value) => ({
				...value,
				zoom: Math.min(2.5, value.zoom + 0.1),
			}));
		} else if (event.key === "-" || event.key === "_") {
			autoFit.current = false;
			setView((value) => ({
				...value,
				zoom: Math.max(0.2, value.zoom - 0.1),
			}));
		} else handled = false;
		if (handled) {
			event.preventDefault();
			event.stopPropagation();
		}
	}
	function pan(event: ReactPointerEvent<HTMLDivElement>) {
		if (
			event.button !== 0 ||
			(event.target as Element).closest('button,[role="button"]')
		)
			return;
		const element = event.currentTarget,
			initial = viewRef.current,
			start = { x: event.clientX, y: event.clientY };
		autoFit.current = false;
		element.setPointerCapture(event.pointerId);
		const move = (next: PointerEvent) =>
			setView({
				...initial,
				x: initial.x + next.clientX - start.x,
				y: initial.y + next.clientY - start.y,
			});
		const end = () => {
			element.removeEventListener("pointermove", move);
			element.removeEventListener("pointerup", end);
			element.removeEventListener("pointercancel", cancel);
			element.removeEventListener("lostpointercapture", cancel);
		};
		const cancel = () => {
			setView(initial);
			end();
		};
		element.addEventListener("pointermove", move);
		element.addEventListener("pointerup", end);
		element.addEventListener("pointercancel", cancel);
		element.addEventListener("lostpointercapture", cancel);
	}
	return (
		<section className="pv-canvas" aria-label={document.title}>
			<div className="pv-canvas-tools">
				<span>
					{document.kind === "dependencies"
						? "Dependency map"
						: document.kind === "flow"
							? "System flow"
							: document.kind === "timeline"
								? "Timeline"
								: "Architecture"}
				</span>
				<button
					onClick={() => {
						autoFit.current = true;
						fit();
					}}
				>
					Fit
				</button>
				<button
					aria-label="Zoom out diagram"
					onClick={() => {
						autoFit.current = false;
						setView((value) => ({
							...value,
							zoom: Math.max(0.2, value.zoom - 0.1),
						}));
					}}
				>
					−
				</button>
				<span>{Math.round(view.zoom * 100)}%</span>
				<span className="pv-canvas-keys">Arrows pan · 0 fits</span>
				<button
					aria-label="Zoom in diagram"
					onClick={() => {
						autoFit.current = false;
						setView((value) => ({
							...value,
							zoom: Math.min(2.5, value.zoom + 0.1),
						}));
					}}
				>
					+
				</button>
			</div>
			<div
				className="pv-canvas-viewport"
				ref={viewportRef}
				role="group"
				tabIndex={0}
				aria-label="Diagram canvas. Arrow keys pan. Press 0 to fit."
				onKeyDown={viewportKey}
				onPointerDown={pan}
			>
				<div
					className="pv-world"
					style={{
						width: layout.width,
						height: layout.height,
						transform: `translate(${view.x}px,${view.y}px) scale(${view.zoom})`,
					}}
				>
					<svg
						width={layout.width}
						height={layout.height}
						className="pv-connections"
						aria-label="Diagram relationships"
					>
						<defs>
							<marker
								id="pv-arrow"
								viewBox="0 0 10 10"
								refX="9"
								refY="5"
								markerWidth="7"
								markerHeight="7"
								orient="auto-start-reverse"
							>
								<path d="M0 0 10 5 0 10Z" fill="currentColor" />
							</marker>
						</defs>
						{layout.timeRange && (
							<g className="pv-time-axis">
								<path d="M130 28H930" />
								<text x="130" y="18">
									{layout.timeRange.start} {document.timeUnit ?? "units"}
								</text>
								<text x="930" y="18" textAnchor="end">
									{layout.timeRange.end} {document.timeUnit ?? "units"}
								</text>
							</g>
						)}
						{document.edges.map((edge) => {
							const a = layout.nodes[edge.from],
								b = layout.nodes[edge.to],
								displayLabel = edgeDisplayLabel(edge.label),
								labelClamped = displayLabel !== edge.label,
								path = `M${a.x + a.width},${a.y + a.height / 2} C${a.x + a.width + 50},${a.y + a.height / 2} ${b.x - 50},${b.y + b.height / 2} ${b.x},${b.y + b.height / 2}`;
							return (
								<g
									key={edge.id}
									className={
										selected === "edge:" + edge.id ? "is-selected" : ""
									}
								>
									<path d={path} markerEnd="url(#pv-arrow)" />
									<path
										className="pv-edge-hit"
										d={path}
										role="button"
										tabIndex={0}
										aria-label={`${document.nodes.find((node) => node.id === edge.from)?.label} ${edge.label || "connects to"} ${document.nodes.find((node) => node.id === edge.to)?.label}`}
										onClick={() => select("edge:" + edge.id)}
										onKeyDown={(event) => {
											if (event.key === "Enter" || event.key === " ") {
												event.preventDefault();
												select("edge:" + edge.id);
											}
										}}
									/>
									{edge.label && (
										<>
											{labelClamped && <title>{edge.label}</title>}
											<text
												x={(a.x + a.width + b.x) / 2}
												y={(a.y + a.height / 2 + b.y + b.height / 2) / 2 - 8}
											>
												{displayLabel}
											</text>
										</>
									)}
								</g>
							);
						})}
					</svg>
					{document.nodes.map((node) => {
						const rect = layout.nodes[node.id];
						return (
							<button
								key={node.id}
								className={
									"pv-node" +
									(document.kind === "timeline" ? " pv-timeline-node" : "") +
									(selected === "node:" + node.id ? " is-selected" : "")
								}
								style={
									{
										left: rect.x,
										top: rect.y,
										width: rect.width,
										height: rect.height,
										"--node-color": nodeColors[node.kind],
									} as CSSProperties
								}
								onClick={() => select("node:" + node.id)}
								aria-pressed={selected === "node:" + node.id}
								title={node.label}
							>
								<span className="pv-node-kind" aria-hidden="true">
									{node.kind === "data"
										? "▱"
										: node.kind === "actor"
											? "◉"
											: node.kind === "event"
												? "◆"
												: "◇"}
								</span>
								<strong>{node.label}</strong>
								{document.kind !== "timeline" && <small>{node.kind}</small>}
							</button>
						);
					})}
				</div>
			</div>
			<div className="pv-legend">
				{[...new Set(document.nodes.map((node) => node.kind))].map((kind) => (
					<span key={kind}>
						<i style={{ background: nodeColors[kind] }} />
						{kind}
					</span>
				))}
				<small>Structure and supplied sources · no live status inferred</small>
			</div>
		</section>
	);
}

