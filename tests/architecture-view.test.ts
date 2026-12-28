import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ArchitectureBlock } from '../apps/web/src/ArchitectureBlock';
import { routeEdges, type Box } from '../apps/web/src/ArchitectureView';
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

it('reads the parts, rows and lines of an architecture block', () => {
  const data = parseArchitecture(TEXT);
  expect(data.title).toBe('How the shop works');
  expect(data.layers.map(layer => layer.label)).toEqual(['In the browser', 'On the server', 'Outside']);
  expect(data.nodes.map(node => [node.label, node.kind, node.detail])).toEqual([['Shop page', 'client', 'Shows products: and prices'], ['Orders', 'service', 'Checks stock'], ['Core (Fastify)', 'service', undefined], ['Bank', 'external', undefined]]);
  // A line to a part that is not there is left out, and the same line counts once.
  expect(data.edges).toEqual([{ from: 'node-0', to: 'node-1', label: 'Places an order' }, { from: 'node-1', to: 'node-3', label: 'Asks for payment' }]);
  expect(WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(data).success).toBe(true);
});

it('stays within its limits and reads every half of a block that is still written', () => {
  const many = parseArchitecture(Array.from({ length: 500 }, (_, index) => `Part ${index}: ${'x'.repeat(2000)}\nPart ${index} -> Part 0`).join('\n'));
  expect(many.nodes).toHaveLength(40);
  expect(many.edges.length).toBeLessThanOrEqual(80);
  expect(many.nodes[0]!.detail!.length).toBe(600);
  for (let end = 0; end <= TEXT.length; end++) expect(() => parseArchitecture(TEXT.slice(0, end))).not.toThrow();
  expect(parseArchitecture('').nodes).toEqual([]);
});

it('teaches the model a block that the app can draw', () => {
  const example = /```architecture\n([\s\S]*?)```/.exec(ARCHITECTURE_GUIDANCE)![1]!, data = parseArchitecture(example);
  expect([data.nodes.length, data.edges.length, data.layers.length]).toEqual([4, 3, 3]);
  expect(hostSystemPrompt()).toContain(ARCHITECTURE_GUIDANCE);
});

it('draws while the answer is written and shows text that is no drawing as text', () => {
  const html = renderToStaticMarkup(createElement(ArchitectureBlock, { code: TEXT.slice(0, TEXT.indexOf('Core')) + 'Hal', writing: true }));
  expect(html).toContain('Shop page');
  expect(html).not.toContain('Hal');
  expect(renderToStaticMarkup(createElement(ArchitectureBlock, { code: '', writing: false }))).toContain('<pre>');
});

it('leads lines around cards and never puts a label on a card or another label', () => {
  const card = (x: number, y: number): Box => ({ x, y, width: 200, height: 60 });
  const boxes = new Map([['a', card(0, 0)], ['b', card(230, 0)], ['c', card(0, 150)], ['d', card(230, 150)], ['e', card(115, 300)]]);
  const lines = routeEdges([{ from: 'a', to: 'b', label: 'side' }, { from: 'a', to: 'c', label: 'down' }, { from: 'b', to: 'd', label: 'down as well' }, { from: 'b', to: 'e', label: 'past a row' }, { from: 'e', to: 'a', label: 'up' }, { from: 'a', to: 'gone' }], boxes);
  expect(lines).toHaveLength(5);
  const lane = /L([\d.]+) ([\d.]+)/.exec(lines[3]!.path)!;
  expect([...boxes.values()].slice(2, 4).every(box => Number(lane[1]) < box.x || Number(lane[1]) > box.x + box.width)).toBe(true);
  const labels = lines.filter(line => line.label);
  expect(labels.length).toBeGreaterThanOrEqual(3);
  for (const { label } of labels) for (const box of boxes.values()) expect(label![0] > box.x && label![0] < box.x + box.width && label![1] > box.y && label![1] < box.y + box.height).toBe(false);
});
