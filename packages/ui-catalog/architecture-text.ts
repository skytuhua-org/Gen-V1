import type { ArchitectureData } from './work-objects.ts';

type Kind = ArchitectureData['nodes'][number]['kind'];
const LIMITS = { lines: 400, line: 1000, layers: 8, nodes: 40, edges: 80, text: 200, detail: 600 };
/** Words a model may use for a kind, in brackets or as the last word of a name. */
const KINDS = new Map(Object.entries({
  client: 'client app ui screen page user frontend browser web mobile ios android desktop cli game website dashboard',
  service: 'service server module library engine backend api gateway worker function lambda scheduler cron compiler parser',
  store: 'store database db data storage file files cache bucket table disk warehouse postgres postgresql mysql sqlite redis mongodb s3',
  queue: 'queue events job jobs stream topic bus kafka rabbitmq',
  external: 'external outside cloud provider third-party thirdparty saas partner vendor bank llm',
}).flatMap(([kind, words]) => words.split(' ').map(word => [word, kind as Kind] as const)));
/** `->`, `-->`, `==>`, `→`, `<->`, `<-` and their like, with the words mermaid puts on an arrow. */
const ARROW = /\s*(<[-=]+>|<[-=]+|[-=]+>|[→⇒⟶➜]|[↔⇔⟷]|[←⇐⟵])\s*(?:\|([^|]*)\|)?\s*/;

const plain = (text: string, limit = LIMITS.text) => text
  .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1').replace(/<\/?[a-z][^>]*>/gi, '').replace(/[`*]|~~/g, '').replace(/(^|\W)_([^_]+)_(?=\W|$)/g, '$1$2')
  .replace(/\s+/g, ' ').trim().slice(0, limit);
const key = (label: string) => plain(label).toLowerCase();

/** `Name (kind): what it does`. The name may hold a colon or other brackets; a known kind in brackets ends it. */
function readPart(line: string): { label: string; kind?: Kind; detail: string } {
  for (const group of line.matchAll(/\(([^()]{1,30})\)/g)) {
    const kind = KINDS.get(group[1]!.trim().toLowerCase());
    if (kind) return { label: plain(line.slice(0, group.index).replace(/:\s*$/, '')), kind, detail: plain(line.slice(group.index + group[0].length).replace(/^\s*[:–—-]?\s*/, ''), LIMITS.detail) };
  }
  const at = line.search(/:\s|:$/);
  return at < 0 ? { label: plain(line), detail: '' } : { label: plain(line.slice(0, at)), detail: plain(line.slice(at + 1), LIMITS.detail) };
}
const guessKind = (label: string) => label.toLowerCase().split(/[^\p{L}\d-]+/u).findLast(word => KINDS.has(word));

export interface ArchitectureText {
  data: ArchitectureData;
  /** False for text that only looks like a block: neither places, kinds nor lines between the parts. */
  drawable: boolean;
}

/** Reads the lines of an architecture block, also when a model did not keep to the format. */
export function parseArchitecture(text: string): ArchitectureText {
  const data: ArchitectureData = { revision: 'text', layers: [], nodes: [], edges: [] };
  const nodes = new Map<string, string>(), arrows: { from: string; to: string; label?: string; back: boolean }[] = [];
  let kinds = 0;
  for (const raw of text.split('\n', LIMITS.lines)) {
    const line = raw.slice(0, LIMITS.line).trim().replace(/^(?:[-*•+]|\d{1,2}[.)])\s+/, '');
    if (!line || /^(?:\/\/|%%|<!--|```)/.test(line)) continue;
    const title = /^(?:title|name):\s*(.*)$/i.exec(line);
    if (title) { if (title[1]) data.title = plain(title[1]); continue; }
    const layer = /^\[([^\]]+)\]:?$/.exec(line) ?? /^#{1,6}\s+(.+)$/.exec(line);
    if (layer) {
      if (data.layers.length < LIMITS.layers) data.layers.push({ id: `layer-${data.layers.length}`, label: plain(layer[1]!) });
      continue;
    }
    // Pieces come as part, arrow, words on the arrow, part, and so on.
    const pieces = line.split(ARROW);
    if (pieces.length > 1 && pieces[0]) {
      for (let at = 1; at + 2 < pieces.length && arrows.length < LIMITS.edges * 2; at += 3) {
        const arrow = pieces[at]!, left = pieces[at - 1]!, right = pieces[at + 2]!, back = /^[<←⇐⟵]/.test(arrow) && !/[>↔⇔⟷]$/.test(arrow);
        const both = /^<.*>$|[↔⇔⟷]/.test(arrow), label = pieces[at + 1] ?? '';
        arrows.push({ from: left, to: right, label, back });
        // The words belong to the way there.
        if (both) arrows.push({ from: left, to: right, back: true });
      }
      continue;
    }
    const part = readPart(line);
    if (!part.label || nodes.has(key(part.label)) || data.nodes.length >= LIMITS.nodes) continue;
    if (part.kind) kinds++;
    if (!data.layers.length) data.layers.push({ id: 'layer-0', label: '' });
    const id = `node-${data.nodes.length}`, guessed = guessKind(part.label);
    nodes.set(key(part.label), id);
    data.nodes.push({ id, layerId: data.layers.at(-1)!.id, label: part.label, kind: part.kind ?? (guessed ? KINDS.get(guessed)! : 'service'), ...(part.detail ? { detail: part.detail } : {}) });
  }
  const known = new Set<string>();
  // On a line, a part may still carry its kind in brackets.
  const find = (name: string) => nodes.get(key(name)) ?? nodes.get(key(name.replace(/\s*\([^()]{1,30}\)\s*$/, '')));
  for (const { from: start, to: end, label, back } of arrows) {
    // Words after the last part follow a colon; the name itself may hold one too.
    const cut = [end.length, ...[...end.matchAll(/:(?=\s|$)/g)].map(match => match.index).reverse()].find(at => find(end.slice(0, at)));
    const a = find(start), b = cut === undefined ? undefined : find(end.slice(0, cut));
    if (!a || !b) continue;
    const [from, to] = back ? [b, a] : [a, b], words = label === undefined ? '' : plain(label || end.slice(cut! + 1));
    if (known.has(`${from} ${to}`) || data.edges.length >= LIMITS.edges) continue;
    known.add(`${from} ${to}`);
    data.edges.push({ from, to, ...(words ? { label: words } : {}) });
  }
  data.layers = data.layers.filter(layer => data.nodes.some(node => node.layerId === layer.id));
  return { data, drawable: data.nodes.length > 0 && (data.edges.length > 0 || kinds > 0 || data.layers.some(layer => layer.label)) };
}
