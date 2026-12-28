import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AppWindow, Cloud, Database, Layers, Server, type LucideIcon } from 'lucide-react';
import type { ArchitectureData } from '../../../packages/ui-catalog/work-objects';
import './architecture-view.css';

type Node = ArchitectureData['nodes'][number];
type Edge = ArchitectureData['edges'][number];
export interface Box { x: number; y: number; width: number; height: number }
export type SelectCause = 'pointer' | 'keyboard';

const PART_KINDS: Record<Node['kind'], { icon: LucideIcon; label: string }> = {
  client: { icon: AppWindow, label: 'What you see' },
  service: { icon: Server, label: 'Does the work' },
  store: { icon: Database, label: 'Keeps data' },
  queue: { icon: Layers, label: 'Waits in line' },
  external: { icon: Cloud, label: 'Outside' },
};
const LABEL_HEIGHT = 20, LABEL_WIDTH = 240;
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const edgeKey = (edge: Edge) => `${edge.from} ${edge.to}`;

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

/** Lines between the measured cards: down to a lower row, up to a higher one, and sideways within a row. A line that
 * passes other rows takes the free lane between their cards. A label only stands where it covers neither a card nor
 * another label; `first` edges choose their place first. */
export function routeEdges(edges: readonly Edge[], boxes: ReadonlyMap<string, Box>, first: (edge: Edge) => boolean = () => false) {
  const centre = (id: string) => { const box = boxes.get(id)!; return box.x + box.width / 2; };
  const known = edges.filter(edge => boxes.has(edge.from) && boxes.has(edge.to)), cards = [...boxes.values()];
  const sameRow = (edge: Edge) => { const a = boxes.get(edge.from)!, b = boxes.get(edge.to)!; return a.y < b.y + b.height && b.y < a.y + a.height; };
  // Lines that share a side of a card leave it next to each other, in the order of where they go.
  const port = (id: string, edge: Edge) => {
    const below = (item: Edge) => boxes.get(item.from === id ? item.to : item.from)!.y > boxes.get(id)!.y;
    const peers = known.filter(item => (item.from === id || item.to === id) && !sameRow(item) && below(item) === below(edge))
      .toSorted((a, b) => centre(a.from === id ? a.to : a.from) - centre(b.from === id ? b.to : b.from));
    const gap = Math.min(22, (boxes.get(id)!.width - 36) / Math.max(1, peers.length));
    return centre(id) + (peers.indexOf(edge) - (peers.length - 1) / 2) * gap;
  };
  const lanes = new Map<number, number>();
  const lane = (between: Box[], wanted: number) => {
    const free = (x: number) => between.every(card => x < card.x - 8 || x > card.x + card.width + 8);
    const sides = between.flatMap(card => [card.x - 13, card.x + card.width + 13]);
    const x = [wanted, ...sides].filter(free).toSorted((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted))[0] ?? wanted;
    // Two lines in one lane run side by side.
    const used = lanes.get(Math.round(x)) ?? 0;
    lanes.set(Math.round(x), used + 1);
    return x + used * 5;
  };
  const lines = known.map(edge => {
    const from = boxes.get(edge.from)!, to = boxes.get(edge.to)!;
    if (sameRow(edge)) {
      const right = to.x > from.x, startX = right ? from.x + from.width : from.x, endX = right ? to.x : to.x + to.width, startY = from.y + from.height / 2, endY = to.y + to.height / 2, middle = (startX + endX) / 2;
      return { edge, path: `M${startX} ${startY} C${middle} ${startY} ${middle} ${endY} ${endX} ${endY}`, places: [[middle, (startY + endY) / 2]] as Point[], label: undefined as Point | undefined };
    }
    const down = to.y > from.y, start: Point = [port(edge.from, edge), down ? from.y + from.height : from.y], end: Point = [port(edge.to, edge), down ? to.y : to.y + to.height];
    const top = Math.min(start[1], end[1]), bottom = Math.max(start[1], end[1]);
    const between = cards.filter(card => card.y >= top && card.y + card.height <= bottom);
    const points = [start, end];
    if (between.length) {
      const x = lane(between, (start[0] + end[0]) / 2), high = Math.min(...between.map(card => card.y)) - 4, low = Math.max(...between.map(card => card.y + card.height)) + 4;
      points.splice(1, 0, ...(down ? [[x, high], [x, low]] : [[x, low], [x, high]]) as Point[]);
    }
    return { edge, ...curve(points), label: undefined as Point | undefined };
  });
  const taken = [...cards];
  for (const line of lines.toSorted((a, b) => Number(first(b.edge)) - Number(first(a.edge)))) {
    if (!line.edge.label) continue;
    const width = Math.min(LABEL_WIDTH, line.edge.label.length * 6.1 + 16);
    const box = ([x, y]: Point) => ({ x: x - width / 2, y: y - LABEL_HEIGHT / 2, width, height: LABEL_HEIGHT });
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
  const lines = useMemo(() => routeEdges(data.edges, boxes, touches), [data, boxes, current]);
  const near = new Set(current ? [current, ...data.edges.flatMap(edge => touches(edge) ? [edge.from, edge.to] : [])] : []);
  const dims = Boolean(current && (dimOthers || pointed));
  const nodeById = new Map(data.nodes.map(node => [node.id, node]));
  const order = data.layers.flatMap(layer => data.nodes.filter(node => node.layerId === layer.id));
  const keyboard = (event: KeyboardEvent, index: number) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? order.length - 1 : Math.max(0, Math.min(order.length - 1, index + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1)));
    if (next === index) return;
    onSelect(order[next]!.id, 'keyboard');
    stage.current?.querySelector<HTMLElement>(`[data-architecture-node="${CSS.escape(order[next]!.id)}"]`)?.focus({ preventScroll: true });
  };
  return <div className="architecture-scroll">
    <div className="architecture-stage" ref={stage}>
      {data.layers.map(layer => <section key={layer.id} className="architecture-layer" aria-label={layer.label || undefined}>
        {layer.label && <span className="architecture-layer-label">{layer.label}</span>}
        <div className="architecture-row">{order.map((node, index) => {
          if (node.layerId !== layer.id) return null;
          const Icon = PART_KINDS[node.kind].icon;
          return <button key={node.id} type="button" className="architecture-node" data-part={node.kind} data-architecture-node={node.id}
            data-dimmed={dims && !near.has(node.id) ? 'true' : 'false'} aria-pressed={selectedId === node.id} aria-labelledby={`${prefix}-${node.id}-kind ${prefix}-${node.id}-label`} aria-describedby={node.detail ? `${prefix}-${node.id}-note` : undefined}
            onPointerEnter={event => { if (event.pointerType === 'mouse') setPointed(node.id); }} onPointerLeave={() => setPointed(undefined)}
            onClick={event => onSelect(node.id, event.detail > 0 ? 'pointer' : 'keyboard')} onKeyDown={event => keyboard(event, index)}>
            <span className="architecture-icon" aria-hidden="true"><Icon size={16} /></span>
            <span className="architecture-words">
              <small id={`${prefix}-${node.id}-kind`} className="sr-only">{node.kind}</small>{' '}
              <strong id={`${prefix}-${node.id}-label`}>{node.label}</strong>
              {node.detail && <span className="architecture-note" id={`${prefix}-${node.id}-note`}>{node.detail}</span>}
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
      {lines.map(({ edge, label }) => label && <span key={edgeKey(edge)} className="architecture-edge-label" aria-hidden="true" title={edge.label} style={{ left: label[0], top: label[1] }}
        data-focused={Boolean(current) && touches(edge)} data-dimmed={dims && !touches(edge) ? 'true' : 'false'}>{edge.label}</span>)}
    </div>
  </div>;
}

/** What the colours mean, for the kinds that are on the drawing. */
export function ArchitectureLegend({ data }: { data: ArchitectureData }) {
  return <ul className="architecture-legend" aria-label="Colours">
    {Object.entries(PART_KINDS).filter(([kind]) => data.nodes.some(node => node.kind === kind)).map(([kind, { label }]) => <li key={kind} data-part={kind}><i />{label}</li>)}
  </ul>;
}
