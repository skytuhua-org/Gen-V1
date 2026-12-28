import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AppWindow, Cloud, Database, Layers, Server, type LucideIcon } from 'lucide-react';
import type { ArchitectureData } from '../../../packages/ui-catalog/work-objects';
import './architecture-view.css';

type Node = ArchitectureData['nodes'][number];
type Edge = ArchitectureData['edges'][number];
export interface Box { x: number; y: number; width: number; height: number }
/** An arrow key only moves along the parts; a click, Enter or Space picks one. */
export type SelectCause = 'pointer' | 'keyboard' | 'arrow';

const PART_ICONS: Record<Node['kind'], LucideIcon> = { client: AppWindow, service: Server, store: Database, queue: Layers, external: Cloud };
const LABEL_HEIGHT = 20, LABEL_WIDTH = 240, ARC_HEIGHT = 24;
/** Chinese, Japanese and Korean letters are about twice as wide. */
const labelWidth = (text: string) => Math.min(LABEL_WIDTH, [...text].reduce((width, letter) => width + (letter.codePointAt(0)! > 0x2e7f ? 11.5 : 6.1), 16));
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const edgeKey = (edge: Edge) => `${edge.from} ${edge.to}`;

/** Lines within a row that need room: past a card, with words, or both ways. They run in an arc under the cards, and the
 * way back over them. `level` keeps arcs that overlap apart. */
export interface Arc { over: boolean; level: number }
export function planArcs(data: Pick<ArchitectureData, 'nodes' | 'edges'>) {
  const arcs = new Map<string, Arc>(), layerOf = new Map(data.nodes.map(node => [node.id, node.layerId])), place = new Map<string, number>(), counts = new Map<string, number>();
  for (const node of data.nodes) { const index = counts.get(node.layerId) ?? 0; place.set(node.id, index); counts.set(node.layerId, index + 1); }
  const placed: (Arc & { layer: string; left: number; right: number })[] = [], span = (edge: Edge) => Math.abs((place.get(edge.from) ?? 0) - (place.get(edge.to) ?? 0));
  // Short arcs first, so that a longer one runs around them.
  for (const edge of data.edges.toSorted((a, b) => span(a) - span(b))) {
    const layer = layerOf.get(edge.from);
    if (!layer || layer !== layerOf.get(edge.to) || edge.from === edge.to) continue;
    const left = Math.min(place.get(edge.from)!, place.get(edge.to)!), right = Math.max(place.get(edge.from)!, place.get(edge.to)!);
    const back = data.edges.find(other => other.from === edge.to && other.to === edge.from), over = Boolean(back && arcs.has(edgeKey(back)));
    if (!edge.label && !back && right - left < 2) continue;
    let level = 0;
    while (placed.some(arc => arc.layer === layer && arc.over === over && arc.level === level && arc.left < right && left < arc.right)) level++;
    placed.push({ layer, left, right, over, level });
    arcs.set(edgeKey(edge), { over, level });
  }
  const room = (layer: string, over: boolean) => Math.max(0, ...placed.filter(arc => arc.layer === layer && arc.over === over).map(arc => arc.level + 1)) * ARC_HEIGHT;
  return { arcs, room };
}

type Point = [x: number, y: number];
/** Vertical curves through the points, and the places on them where a label may stand. */
function curve(points: Point[]) {
  let path = `M${points[0]}`;
  const places: Point[] = [];
  for (let index = 1; index < points.length; index++) {
    const [x0, y0] = points[index - 1]!, [x1, y1] = points[index]!, middle = (y0 + y1) / 2;
    path += x0 === x1 ? ` L${x1} ${y1}` : ` C${x0} ${middle} ${x1} ${middle} ${x1} ${y1}`;
    for (const t of [.5, .4, .6, .3, .7]) places.push([x0 + (x1 - x0) * t * t * (3 - 2 * t), y0 + (y1 - y0) * (1.5 * t * (1 - t) + t ** 3)]);
  }
  return { path, places };
}

/** Lines between the measured cards: down to a lower row, up to a higher one, and within a row straight or in an arc.
 * A line that passes other rows takes a free lane between their cards. A label only stands where it covers neither a
 * card nor another label; `first` edges choose their place first. */
export function routeEdges(edges: readonly Edge[], boxes: ReadonlyMap<string, Box>, arcs: ReadonlyMap<string, Arc>, first: (edge: Edge) => boolean = () => false) {
  const centre = (id: string) => { const box = boxes.get(id)!; return box.x + box.width / 2; };
  const known = edges.filter(edge => boxes.has(edge.from) && boxes.has(edge.to)), cards = [...boxes.values()];
  const level = (a: Box, b: Box) => a.y < b.y + b.height && b.y < a.y + a.height;
  const sameRow = (edge: Edge) => level(boxes.get(edge.from)!, boxes.get(edge.to)!);
  // Lines that share a side of a card leave it next to each other, in the order of where they go.
  const port = (id: string, edge: Edge) => {
    const below = (item: Edge) => boxes.get(item.from === id ? item.to : item.from)!.y > boxes.get(id)!.y;
    const peers = known.filter(item => (item.from === id || item.to === id) && !sameRow(item) && below(item) === below(edge))
      .toSorted((a, b) => centre(a.from === id ? a.to : a.from) - centre(b.from === id ? b.to : b.from));
    const gap = Math.min(22, (boxes.get(id)!.width - 36) / Math.max(1, peers.length));
    return centre(id) + (peers.indexOf(edge) - (peers.length - 1) / 2) * gap;
  };
  const left = Math.min(...cards.map(card => card.x)) - 12, right = Math.max(...cards.map(card => card.x + card.width)) + 12;
  const lanes: { x: number; top: number; bottom: number }[] = [];
  const lane = (between: Box[], wanted: number, top: number, bottom: number) => {
    const free = (x: number) => x >= left && x <= right && between.every(card => x < card.x - 5 || x > card.x + card.width + 5)
      && lanes.every(used => Math.abs(used.x - x) >= 6 || used.bottom <= top || used.top >= bottom);
    const beside = between.flatMap(card => [13, 6, 20, 27, 34, 41].flatMap(gap => [card.x - gap, card.x + card.width + gap]));
    const x = [wanted, ...beside].filter(free).toSorted((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted))[0] ?? wanted;
    lanes.push({ x, top, bottom });
    return x;
  };
  const lines = known.map((edge): { edge: Edge; path: string; places: Point[]; label?: Point } => {
    const from = boxes.get(edge.from)!, to = boxes.get(edge.to)!;
    if (edge.from === edge.to) {
      const x = from.x + from.width, top = from.y + from.height * .3, bottom = from.y + from.height * .7;
      return { edge, path: `M${x} ${top} C${x + 26} ${top - 8} ${x + 26} ${bottom + 8} ${x} ${bottom}`, places: [] };
    }
    if (sameRow(edge)) {
      const forward = to.x > from.x ? 1 : -1, arc = arcs.get(edgeKey(edge));
      if (!arc) {
        const start = forward > 0 ? from.x + from.width : from.x, end = forward > 0 ? to.x : to.x + to.width, middle = (start + end) / 2, startY = from.y + from.height / 2, endY = to.y + to.height / 2;
        return { edge, path: `M${start} ${startY} C${middle} ${startY} ${middle} ${endY} ${end} ${endY}`, places: [] };
      }
      const passed = cards.filter(card => level(card, from) && card.x >= Math.min(from.x, to.x) && card.x <= Math.max(from.x, to.x)), side = arc.over ? -1 : 1;
      const base = arc.over ? Math.min(...passed.map(card => card.y)) : Math.max(...passed.map(card => card.y + card.height)), depth = (ARC_HEIGHT * (arc.level + 1) - 4) * side;
      const inward = Math.max(.08, .3 - arc.level * .1), start = centre(edge.from) + forward * from.width * inward, end = centre(edge.to) - forward * to.width * inward, bend = base + depth / .75, edgeOf = (box: Box) => arc.over ? box.y : box.y + box.height;
      return { edge, path: `M${start} ${edgeOf(from)} C${start} ${bend} ${end} ${bend} ${end} ${edgeOf(to)}`, places: [[(start + end) / 2, base + depth]] };
    }
    const down = to.y > from.y, start: Point = [port(edge.from, edge), down ? from.y + from.height : from.y], end: Point = [port(edge.to, edge), down ? to.y : to.y + to.height];
    const top = Math.min(start[1], end[1]), bottom = Math.max(start[1], end[1]);
    const between = cards.filter(card => card.y >= top && card.y + card.height <= bottom);
    const points = [start, end];
    if (between.length) {
      const high = Math.min(...between.map(card => card.y)) - 4, low = Math.max(...between.map(card => card.y + card.height)) + 4, x = lane(between, (start[0] + end[0]) / 2, high, low);
      points.splice(1, 0, ...(down ? [[x, high], [x, low]] : [[x, low], [x, high]]) as Point[]);
    }
    return { edge, ...curve(points) };
  });
  const taken = [...cards];
  // An arc has one place for its words, so it goes before the lines that can choose.
  for (const line of lines.toSorted((a, b) => Number(first(b.edge)) - Number(first(a.edge)) || a.places.length - b.places.length)) {
    if (!line.edge.label) continue;
    const width = labelWidth(line.edge.label), box = ([x, y]: Point) => ({ x: x - width / 2, y: y - LABEL_HEIGHT / 2, width, height: LABEL_HEIGHT });
    line.label = line.places.find(place => !taken.some(other => overlaps(box(place), other)));
    if (line.label) taken.push(box(line.label));
  }
  return lines;
}

/** The parts of a system in rows, from what the user sees down to what it depends on, with lines for who talks to whom. */
export function ArchitectureView({ data, selectedId, dimOthers, onSelect }: {
  data: ArchitectureData;
  selectedId?: string;
  /** Fade what the selected part has nothing to do with. */
  dimOthers: boolean;
  onSelect: (id: string, cause: SelectCause) => void;
}) {
  const stage = useRef<HTMLDivElement>(null), prefix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [boxes, setBoxes] = useState<ReadonlyMap<string, Box>>(new Map()), [pointed, setPointed] = useState<string>();
  useLayoutEffect(() => {
    const root = stage.current;
    if (!root) return;
    const cards = [...root.querySelectorAll<HTMLElement>('[data-architecture-node]')];
    const measure = () => {
      const next = new Map(cards.map(card => [card.dataset.architectureNode!, { x: card.offsetLeft, y: card.offsetTop, width: card.offsetWidth, height: card.offsetHeight }]));
      setBoxes(old => JSON.stringify([...old]) === JSON.stringify([...next]) ? old : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const card of cards) observer.observe(card);
    return () => observer.disconnect();
  }, [data]);
  const current = pointed ?? selectedId, touches = (edge: Edge) => edge.from === current || edge.to === current;
  const { arcs, room } = useMemo(() => planArcs(data), [data]);
  const lines = useMemo(() => routeEdges(data.edges, boxes, arcs, touches), [data, boxes, arcs, current]);
  const near = new Set(current ? [current, ...data.edges.flatMap(edge => touches(edge) ? [edge.from, edge.to] : [])] : []);
  const dims = Boolean(current && (dimOthers || pointed));
  const nodeById = new Map(data.nodes.map(node => [node.id, node]));
  const order = data.layers.flatMap(layer => data.nodes.filter(node => node.layerId === layer.id));
  // One stop for Tab; the arrow keys move between the parts.
  const [stop, setStop] = useState<string>(), tabStop = [stop, selectedId].find(id => order.some(node => node.id === id)) ?? order[0]?.id;
  const keyboard = (event: KeyboardEvent, index: number) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? order.length - 1 : Math.max(0, Math.min(order.length - 1, index + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1)));
    if (next === index) return;
    onSelect(order[next]!.id, 'arrow');
    stage.current?.querySelector<HTMLElement>(`[data-architecture-node="${CSS.escape(order[next]!.id)}"]`)?.focus({ preventScroll: true });
  };
  return <div className="architecture-scroll">
    <div className="architecture-stage" ref={stage}>
      {data.layers.map(layer => <section key={layer.id} className="architecture-layer" aria-label={layer.label || undefined}>
        {layer.label && <span className="architecture-layer-label" dir="auto">{layer.label}</span>}
        <div className="architecture-row" style={{ marginTop: room(layer.id, true) || undefined, marginBottom: room(layer.id, false) || undefined, rowGap: room(layer.id, false) + 30 }}>{order.map((node, index) => {
          if (node.layerId !== layer.id) return null;
          const Icon = PART_ICONS[node.kind];
          return <button key={node.id} type="button" className="architecture-node" data-part={node.kind} data-architecture-node={node.id}
            data-dimmed={dims && !near.has(node.id) ? 'true' : 'false'} aria-pressed={selectedId === node.id} aria-labelledby={`${prefix}-${node.id}-kind ${prefix}-${node.id}-label`} aria-describedby={node.detail ? `${prefix}-${node.id}-note` : undefined}
            onPointerEnter={event => { if (event.pointerType === 'mouse') setPointed(node.id); }} onPointerLeave={() => setPointed(undefined)}
            tabIndex={tabStop === node.id ? 0 : -1} onFocus={event => { setStop(node.id); if (event.currentTarget.matches(':focus-visible')) setPointed(node.id); }} onBlur={() => setPointed(undefined)}
            onClick={event => onSelect(node.id, event.detail > 0 ? 'pointer' : 'keyboard')} onKeyDown={event => keyboard(event, index)}>
            <span className="architecture-icon" aria-hidden="true"><Icon size={16} /></span>
            <span className="architecture-words">
              <small id={`${prefix}-${node.id}-kind`} className="sr-only">{node.kind}</small>{' '}
              <strong id={`${prefix}-${node.id}-label`} dir="auto">{node.label}</strong>
              {node.detail && <span className="architecture-note" id={`${prefix}-${node.id}-note`} dir="auto">{node.detail}</span>}
            </span>
          </button>;
        })}</div>
      </section>)}
      <ul className="sr-only" aria-label="Connections">{data.edges.map(edge => <li key={edgeKey(edge)}>{nodeById.get(edge.from)?.label} to {nodeById.get(edge.to)?.label}{edge.label ? `: ${edge.label}` : ''}</li>)}</ul>
      <svg aria-hidden="true">
        <defs>{['', '-on'].map(suffix => <marker key={suffix} id={`${prefix}-arrow${suffix}`} className={`architecture-arrow${suffix}`} markerWidth="8" markerHeight="8" refX="6.5" refY="4" orient="auto"><path d="M1 1 L7 4 L1 7 Z" /></marker>)}</defs>
        {lines.map(({ edge, path }) => {
          const on = Boolean(current) && touches(edge);
          return <g key={edgeKey(edge)} data-focused={on} data-dimmed={dims && !on ? 'true' : 'false'}>
            <path className="architecture-edge" d={path} markerEnd={`url(#${prefix}-arrow${on ? '-on' : ''})`} />
          </g>;
        })}
      </svg>
      {lines.map(({ edge, label }) => label && <span key={edgeKey(edge)} className="architecture-edge-label" dir="auto" aria-hidden="true" title={edge.label} style={{ left: label[0], top: label[1] }}
        data-focused={Boolean(current) && touches(edge)} data-dimmed={dims && !touches(edge) ? 'true' : 'false'}>{edge.label}</span>)}
    </div>
  </div>;
}
