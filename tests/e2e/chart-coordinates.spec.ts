import {test, expect, type Page, type TestInfo} from '@playwright/test';
import {serveTaskFixture, taskFixture, type TaskSpec} from './task-interface-fixture';

type Row = {x: string | number; y: string | number};
async function chart(page: Page, rows: Row[], kind: 'bar' | 'line' | 'scatter', title = 'Coordinate chart') {
  const spec: TaskSpec = {root: 'chart', elements: {chart: {type: 'Chart', props: {kind, rowsBinding: 'series', xKey: 'x', yKey: 'y', title}}}};
  await serveTaskFixture(page, taskFixture(spec, {series: rows}));
  await page.goto('/');
  await expect(page.locator('.chart')).toBeVisible({timeout: 30000});
}

async function geometry(page: Page, info: TestInfo) {
  const result = await page.locator('.chart svg').evaluate(svg => ({
    viewBox: svg.getAttribute('viewBox'),
    points: Array.from(svg.querySelectorAll('circle'), circle => ({x: Number(circle.getAttribute('cx')), y: Number(circle.getAttribute('cy'))})),
    labels: Array.from(svg.querySelectorAll('.chart-name'), label => Number(label.getAttribute('x'))).sort((a, b) => a - b),
    axis: Array.from(svg.querySelectorAll('.chart-tick'), tick => {
      const line = tick.querySelector('line')!, at = (name: string) => Number(line.getAttribute(name));
      return {label: tick.querySelector('text')!.textContent, y: at('y1'), left: at('x1'), right: at('x2')};
    }),
    polyline: svg.querySelector('polyline')?.getAttribute('points') ?? null,
  }));
  await info.attach('chart-geometry', {body: JSON.stringify(result, null, 2), contentType: 'application/json'});
  return result;
}

async function rawRows(page: Page, rows: Row[]) {
  await page.getByText('View chart data', {exact: true}).click();
  const raw = page.locator('.chart details pre');
  await expect(raw).toBeVisible();
  const text = await raw.innerText();
  await test.info().attach('chart-raw-data', {body: text, contentType: 'application/json'});
  expect(JSON.parse(text)).toEqual(rows);
}

/** Expected places are written for a plot from 30 to 570 and from 210 up to 30; the drawing sets its own edges. */
function coordinates({points: actual, axis}: Awaited<ReturnType<typeof geometry>>, plotX: number[], plotY: number[]) {
  expect(actual).toHaveLength(plotX.length);
  expect(axis.length).toBeGreaterThanOrEqual(3);
  expect(axis.length).toBeLessThanOrEqual(5);
  const {left, right, y: bottom} = axis[0]!, top = axis.at(-1)!.y;
  const xs = plotX.map(x => left + (x - 30) / 540 * (right - left)), ys = plotY.map(y => bottom - (210 - y) / 180 * (bottom - top));
  for (const [index, point] of actual.entries()) {
    expect.soft(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
    expect.soft(point.x).toBeGreaterThanOrEqual(left);
    expect.soft(point.x).toBeLessThanOrEqual(right);
    expect.soft(point.y).toBeGreaterThanOrEqual(top);
    expect.soft(point.y).toBeLessThanOrEqual(bottom);
    expect.soft(point.x).toBeCloseTo(xs[index], 5);
    expect.soft(point.y).toBeCloseTo(ys[index], 5);
  }
}

test.beforeEach(async ({browser, context}, info) => {
  // Retain a synthetic response while page-scoped routes are torn down.
  await context.route('**/api/**', route => route.fulfill({status: 404}));
  await info.attach('browser', {body: JSON.stringify({name: browser.browserType().name(), version: browser.version(), headless: true, channel: 'unset'}), contentType: 'application/json'});
});

test('signed scatter retains every point and numeric spacing', async ({page}, info) => {
  const rows = [{x: 0, y: -10}, {x: 1, y: 0}, {x: 100, y: 10}];
  await chart(page, rows, 'scatter', 'Signed scatter');
  const result = await geometry(page, info);
  expect(result.viewBox).toBe('0 0 600 250');
  coordinates(result, [30, 35.4, 570], [210, 120, 30]);
  expect(result.axis.map(tick => tick.label)).toEqual(['-10', '-5', '0', '5', '10']);
  expect.soft(result.points[0].y).toBeGreaterThan(result.points[1].y);
  expect.soft(result.points[1].y).toBeGreaterThan(result.points[2].y);
  // Names that would lie on each other are left out.
  expect.soft(result.labels).toEqual([result.points[0].x, result.points[2].x]);
  await expect(page.locator('.chart polyline')).toHaveCount(0);
  await rawRows(page, rows);
});

test('line uses the same signed y transform with categorical x', async ({page}, info) => {
  const rows = [{x: 'A', y: -10}, {x: 'B', y: 0}, {x: 'C', y: 10}];
  await chart(page, rows, 'line');
  const result = await geometry(page, info);
  coordinates(result, [30, 300, 570], [210, 120, 30]);
  expect(result.polyline).toBe(result.points.map(point => `${point.x},${point.y}`).join(' '));
  expect(result.labels).toEqual(result.points.map(point => point.x));
  await rawRows(page, rows);
});

const cases: {name: string; kind: 'line' | 'scatter'; rows: Row[]; xs: number[]; ys: number[]}[] = [
  {name: 'all-negative y includes zero', kind: 'scatter', rows: [{x: 0, y: -10}, {x: 100, y: -5}], xs: [30, 570], ys: [210, 120]},
  {name: 'all-zero y stays on baseline', kind: 'scatter', rows: [{x: 0, y: 0}, {x: 1, y: 0}], xs: [30, 570], ys: [210, 210]},
  {name: 'one numeric row centers x', kind: 'scatter', rows: [{x: 7, y: 6}], xs: [300], ys: [30]},
  {name: 'one categorical row centers x', kind: 'line', rows: [{x: 'A', y: 0}], xs: [300], ys: [210]},
  {name: 'repeated numeric x shares one position', kind: 'scatter', rows: [{x: 1, y: 0}, {x: 1, y: 5}, {x: 3, y: 10}], xs: [30, 30, 570], ys: [210, 120, 30]},
  {name: 'zero-width numeric x domain centers every point', kind: 'scatter', rows: [{x: 7, y: -10}, {x: 7, y: 10}], xs: [300, 300], ys: [210, 30]},
  {name: 'numeric strings retain categorical spacing', kind: 'scatter', rows: [{x: '0', y: -10}, {x: '1', y: 0}, {x: '100', y: 10}], xs: [30, 300, 570], ys: [210, 120, 30]},
  {name: 'mixed numeric and categorical x retains index spacing for every row', kind: 'scatter', rows: [{x: 0, y: 0}, {x: 'B', y: 5}, {x: 100, y: 10}], xs: [30, 300, 570], ys: [210, 120, 30]},
  {name: 'numeric line x retains categorical spacing', kind: 'line', rows: [{x: 0, y: 0}, {x: 1, y: 5}, {x: 100, y: 10}], xs: [30, 300, 570], ys: [210, 120, 30]},
  {name: 'extreme finite signed endpoints do not overflow', kind: 'scatter', rows: [{x: -Number.MAX_VALUE, y: -Number.MAX_VALUE}, {x: 0, y: 0}, {x: Number.MAX_VALUE, y: Number.MAX_VALUE}], xs: [30, 300, 570], ys: [210, 120, 30]},
  // JSON cannot represent NaN or numeric infinities. These transported strings
  // exercise invalid/nonfinite Number coercion while preserving the source rows.
  {name: 'invalid and nonfinite y values are left out', kind: 'scatter', rows: [{x: 0, y: 'not numeric'}, {x: 1, y: 'Infinity'}, {x: 2, y: '-Infinity'}, {x: 3, y: '6'}], xs: [570], ys: [30]},
];

for (const entry of cases) test(entry.name, async ({page}, info) => {
  await chart(page, entry.rows, entry.kind);
  const result = await geometry(page, info);
  coordinates(result, entry.xs, entry.ys);
  if (entry.kind === 'line' && entry.rows.length > 1) expect(result.polyline).toBe(result.points.map(point => `${point.x},${point.y}`).join(' '));
  await rawRows(page, entry.rows);
});

test('empty series retains its no-data state', async ({page}) => {
  await chart(page, [], 'scatter');
  await expect(page.getByText('No data yet.', {exact: true})).toBeVisible();
  await expect(page.locator('.chart svg, .chart details')).toHaveCount(0);
});

test('positive bars and raw data remain unchanged', async ({page}, info) => {
  const rows = [{x: 'Before', y: 3}, {x: 'After', y: 8}];
  await chart(page, rows, 'bar');
  const widths = await page.locator('.chart rect').evaluateAll(rects => rects.map(rect => Number(rect.getAttribute('width'))));
  await info.attach('bar-widths', {body: JSON.stringify(widths), contentType: 'application/json'});
  expect(widths[0]! / widths[1]!).toBeCloseTo(3 / 8, 5);
  await expect(page.locator('.chart svg')).toHaveAttribute('viewBox', '0 0 600 72');
  await expect(page.locator('.chart svg g > text').nth(1)).toHaveText('3');
  await expect(page.locator('.chart svg g > text').nth(3)).toHaveText('8');
  await expect(page.locator('.chart circle, .chart polyline')).toHaveCount(0);
  await rawRows(page, rows);
});
