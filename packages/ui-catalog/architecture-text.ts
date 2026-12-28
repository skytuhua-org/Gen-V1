import type { ArchitectureData } from './work-objects.ts';

type Kind = ArchitectureData['nodes'][number]['kind'];
const LIMITS = { lines: 400, line: 1000, layers: 8, nodes: 40, edges: 80, text: 200, detail: 600 };
/** Words a model may use for a kind. */
const KINDS: Record<string, Kind> = {
  client: 'client', app: 'client', ui: 'client', screen: 'client', user: 'client', frontend: 'client',
  service: 'service', server: 'service', module: 'service', library: 'service', engine: 'service', backend: 'service',
  store: 'store', database: 'store', db: 'store', data: 'store', storage: 'store', file: 'store', files: 'store',
  queue: 'queue', events: 'queue', job: 'queue', jobs: 'queue', stream: 'queue',
  external: 'external', outside: 'external', cloud: 'external', provider: 'external',
};

const key = (label: string) => label.toLowerCase().replace(/[`*_"]/g, '').replace(/\s+/g, ' ').trim();
const plain = (text: string, limit = LIMITS.text) => text.replace(/[`*]/g, '').trim().slice(0, limit);
const splitDetail = (line: string): [string, string] => {
  const at = line.search(/:\s|:$/);
  return at < 0 ? [line, ''] : [line.slice(0, at), line.slice(at + 1).trim()];
};

/** Reads the lines of an architecture block. A part that is still being written, or a line that says nothing, is left out. */
export function parseArchitecture(text: string): ArchitectureData {
  const data: ArchitectureData = { revision: 'text', layers: [], nodes: [], edges: [] };
  const nodes = new Map<string, string>(), arrows: { from: string; to: string; label: string }[] = [];
  for (const raw of text.split('\n', LIMITS.lines)) {
    const line = raw.slice(0, LIMITS.line).trim().replace(/^[-*•]\s+/, '');
    if (!line) continue;
    const title = /^title:\s*(.*)$/i.exec(line);
    if (title) { if (title[1]) data.title = plain(title[1]); continue; }
    const layer = /^\[(.+)\]$/.exec(line) ?? /^#{1,6}\s+(.+)$/.exec(line);
    if (layer) {
      if (data.layers.length < LIMITS.layers) data.layers.push({ id: `layer-${data.layers.length}`, label: plain(layer[1]!) });
      continue;
    }
    if (/\s(?:-+>|→|=+>)\s/.test(line)) {
      const [path, label] = splitDetail(line), parts = path.split(/\s(?:-+>|→|=+>)\s/);
      if (arrows.length < LIMITS.edges * 2) parts.slice(1).forEach((to, index) => arrows.push({ from: key(parts[index]!), to: key(to), label: plain(label) }));
      continue;
    }
    const [head, detail] = splitDetail(line), named = /^(.*\S)\s*\(([\w -]+)\)$/.exec(head), kind = named && KINDS[named[2]!.toLowerCase()];
    const label = plain(kind ? named[1]! : head);
    if (!label || nodes.has(key(label)) || data.nodes.length >= LIMITS.nodes) continue;
    if (!data.layers.length) data.layers.push({ id: 'layer-0', label: '' });
    const id = `node-${data.nodes.length}`;
    nodes.set(key(label), id);
    data.nodes.push({ id, layerId: data.layers.at(-1)!.id, label, kind: kind || 'service', ...(detail ? { detail: plain(detail, LIMITS.detail) } : {}) });
  }
  const known = new Set<string>();
  for (const arrow of arrows) {
    const from = nodes.get(arrow.from), to = nodes.get(arrow.to);
    if (!from || !to || from === to || known.has(`${from} ${to}`) || data.edges.length >= LIMITS.edges) continue;
    known.add(`${from} ${to}`);
    data.edges.push({ from, to, ...(arrow.label ? { label: arrow.label } : {}) });
  }
  data.layers = data.layers.filter(layer => data.nodes.some(node => node.layerId === layer.id));
  return data;
}
