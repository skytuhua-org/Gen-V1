import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ArchitectureBlock } from '../apps/web/src/ArchitectureBlock';
import { planArcs, routeEdges, type Box } from '../apps/web/src/ArchitectureView';
import { parseArchitecture } from '../packages/ui-catalog/architecture-text';
import { WORK_OBJECT_DATA_SCHEMAS } from '../packages/ui-catalog/work-objects';
import { ARCHITECTURE_GUIDANCE } from '../packages/runtime-pi/presentation-policy';
import { hostSystemPrompt } from '../packages/runtime-pi/tool-definitions';

const TEXT = `title: How the shop works
[In the browser]
- **Shop page** (app): Shows products: and prices
[On the server]
Orders (service): Checks stock
Core (Fastify)
[Outside]
Bank (external)
Shop page -> Orders: Places an order
orders → Bank: Asks for payment
Shop page --> Nobody
Shop page -> Orders`;
const parts = (text: string) => parseArchitecture(text).data.nodes.map(node => [node.label, node.kind, node.detail]);
const lines = (text: string) => {
  const { nodes, edges } = parseArchitecture(text).data, name = (id: string) => nodes.find(node => node.id === id)!.label;
  return edges.map(edge => `${name(edge.from)} > ${name(edge.to)}${edge.label ? ': ' + edge.label : ''}`);
};

it('reads the parts, rows and lines of an architecture block', () => {
  const { data, drawable } = parseArchitecture(TEXT);
  expect(drawable).toBe(true);
  expect(data.title).toBe('How the shop works');
  expect(data.layers.map(layer => layer.label)).toEqual(['In the browser', 'On the server', 'Outside']);
  expect(parts(TEXT)).toEqual([['Shop page', 'client', 'Shows products: and prices'], ['Orders', 'service', 'Checks stock'], ['Core (Fastify)', 'service', undefined], ['Bank', 'external', undefined]]);
  // A line to a part that is not there is left out, and the same line counts once.
  expect(lines(TEXT)).toEqual(['Shop page > Orders: Places an order', 'Orders > Bank: Asks for payment']);
  expect(WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(data).success).toBe(true);
});

it('reads what models write when they do not keep to the format', () => {
  const named = 'A (client)\nB (service)\nC (store)\n';
  expect(lines(named + 'A->B')).toEqual(['A > B']);
  expect(lines(named + 'A ==> B: fast\nB --> C -> A')).toEqual(['A > B: fast', 'B > C', 'C > A']);
  expect(lines(named + 'A <- B: answers')).toEqual(['B > A: answers']);
  expect(lines(named + 'A <-> B: talks')).toEqual(['A > B: talks', 'B > A']);
  expect(lines(named + 'A -->|asks| B\nB ↔ C')).toEqual(['A > B: asks', 'B > C', 'C > B']);
  expect(lines(named + 'A (client) -> B (service): calls\nB -> B: retries')).toEqual(['A > B: calls', 'B > B: retries']);
  // Comments, numbers, markdown, and names with a colon.
  expect(parts('// a comment\n%% another\n1. Web app: Shows it\n2) API: Gateway (service): Checks _every_ call\n[docs](https://x.test) ~~old~~ site')).toEqual([['Web app', 'client', 'Shows it'], ['API: Gateway', 'service', 'Checks every call'], ['docs old site', 'service', undefined]]);
  expect(lines('API: Gateway (service)\nBilling: (service): Bills\nAPI: Gateway -> Billing: sends: totals\nBilling -> API: Gateway: done')).toEqual(['API: Gateway > Billing: sends: totals', 'Billing > API: Gateway: done']);
  // Without a kind, the last word of the name says it.
  expect(parts('[Data]\nOrders Postgres\nBilling worker\nEmail provider\nSomething').map(part => part[1])).toEqual(['store', 'service', 'external', 'service']);
});

it('stays within its limits, reads every half of a block that is still written, and knows text that is no drawing', () => {
  const many = parseArchitecture(Array.from({ length: 500 }, (_, index) => `Part ${index}: ${'x'.repeat(2000)}\nPart ${index} -> Part 0`).join('\n')).data;
  expect(many.nodes).toHaveLength(40);
  expect(many.edges.length).toBeLessThanOrEqual(80);
  expect(many.nodes[0]!.detail!.length).toBe(600);
  for (let end = 0; end <= TEXT.length; end++) expect(() => parseArchitecture(TEXT.slice(0, end))).not.toThrow();
  const started = Date.now();
  for (const hostile of ['->'.repeat(500), '('.repeat(1000), 'a -> '.repeat(200), '_a'.repeat(500), '<'.repeat(1000), '[a]('.repeat(250)]) parseArchitecture(Array.from({ length: 400 }, () => hostile).join('\n'));
  expect(Date.now() - started).toBeLessThan(2000);
  expect([parseArchitecture('').drawable, parseArchitecture('some words\nmore words, and more').drawable]).toEqual([false, false]);
});

it('teaches the model a block that the app can draw', () => {
  const example = /```architecture\n([\s\S]*?)```/.exec(ARCHITECTURE_GUIDANCE)![1]!, { data } = parseArchitecture(example);
  expect([data.nodes.length, data.edges.length, data.layers.length]).toEqual([4, 3, 3]);
  expect(hostSystemPrompt()).toContain(ARCHITECTURE_GUIDANCE);
});

it('draws while the answer is written, says when it was cut off, and shows other text as text', () => {
  const block = (props: Parameters<typeof ArchitectureBlock>[0]) => renderToStaticMarkup(createElement(ArchitectureBlock, props));
  const half = TEXT.slice(0, TEXT.indexOf('Core')) + 'Half a na', written = block({ code: half, writing: true, cut: true });
  expect(written).toContain('Shop page');
  expect(written).not.toContain('Half a na');
  expect(block({ code: half, writing: false, cut: true })).toMatch(/Half a na[\s\S]*parts may be missing/);
  expect(block({ code: 'just some words', writing: false })).toContain('<pre>');
  expect(block({ code: ' \n', writing: false })).toBe('');
});

it('leads lines around cards and never puts a label on a card or another label', () => {
  const card = (x: number, y: number): Box => ({ x, y, width: 200, height: 60 });
  const boxes = new Map([['a', card(0, 0)], ['b', card(230, 0)], ['f', card(460, 0)], ['c', card(0, 150)], ['d', card(230, 150)], ['e', card(115, 300)]]);
  const nodes = [...boxes.keys()].map(id => ({ id, label: id, kind: 'service' as const, layerId: { a: '1', b: '1', f: '1', c: '2', d: '2' }[id] ?? '3' }));
  const edges = [{ from: 'a', to: 'b', label: 'side' }, { from: 'b', to: 'a', label: 'and back' }, { from: 'a', to: 'f', label: 'past the middle' }, { from: 'a', to: 'c', label: 'down' }, { from: 'b', to: 'd', label: 'down as well' }, { from: 'b', to: 'e', label: 'past a row' }, { from: 'e', to: 'a', label: 'up' }, { from: 'c', to: 'd' }];
  const { arcs, room } = planArcs({ nodes, edges });
  // One way under the cards, the way back over them, and a longer arc below the short one. A plain neighbour needs none.
  expect([arcs.get('a b'), arcs.get('b a'), arcs.get('a f'), arcs.get('c d')]).toEqual([{ over: false, level: 0 }, { over: true, level: 0 }, { over: false, level: 1 }, undefined]);
  expect([room('1', false), room('1', true), room('2', false)]).toEqual([48, 24, 0]);
  const routed = routeEdges([...edges, { from: 'a', to: 'gone' }], boxes, arcs);
  expect(routed).toHaveLength(edges.length);
  const lane = Number(/L([\d.]+) /.exec(routed[5]!.path)![1]);
  expect(['c', 'd'].every(id => lane < boxes.get(id)!.x || lane > boxes.get(id)!.x + 200)).toBe(true);
  expect(routed.slice(0, 3).every(line => line.label)).toBe(true);
  expect(routed[2]!.label![1]).toBeGreaterThan(60);
  for (const { label } of routed) if (label) for (const box of boxes.values()) expect(label[0] > box.x && label[0] < box.x + box.width && label[1] > box.y && label[1] < box.y + box.height).toBe(false);
});
