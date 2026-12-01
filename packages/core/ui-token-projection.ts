import { z } from 'zod';
import { HarnessError, type SurfaceSpec } from '../contracts/index.ts';
import { SURFACE_LIMITS, validateSurface } from '../ui-catalog/index.ts';

const alias = z.string().min(1).max(128);
const compactChart = z.strictObject({
  v: z.literal(1), type: z.literal('chart'), id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  kind: z.enum(['bar', 'line', 'scatter']), binding: alias, x: alias, y: alias,
  title: z.string().max(SURFACE_LIMITS.bytes).optional(),
});
type CompactChartV1 = z.infer<typeof compactChart>;

function jsonObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Reflect.ownKeys(value).every(key => {
    if (typeof key !== 'string' || key === '__proto__') return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable === true && Object.hasOwn(field, 'value');
  });
}

function readCompact(value: Record<string, unknown>): CompactChartV1 | null {
  if (Object.hasOwn(value, 'title') && typeof value.title !== 'string') return null;
  const parsed = compactChart.safeParse(value);
  return parsed.success && Buffer.byteLength(JSON.stringify(parsed.data), 'utf8') <= SURFACE_LIMITS.bytes ? parsed.data : null;
}

function buildSurface({ id, kind, binding, x, y, title }: CompactChartV1): SurfaceSpec | null {
  const spec = { root: id, elements: { [id]: { type: 'Chart', props: {
    rowsBinding: binding, kind, xKey: x, yKey: y, ...(title === undefined ? {} : { title }),
  } } } };
  try { validateSurface(spec); }
  catch (error) {
    if (error instanceof HarnessError && error.code === 'INVALID_SURFACE') return null;
    throw error;
  }
  return spec;
}

/** Expands one trusted Chart. The binding names an existing artifact-local alias;
 * the host still admits the data reference, actions, revisions and user state. */
export function expandCompactChart(value: unknown): SurfaceSpec | null {
  if (!jsonObject(value)) return null;
  const parsed = readCompact(value);
  return parsed ? buildSurface(parsed) : null;
}

/** Returns a compact form only when it preserves the whole canonical spec. */
export function compressChartSurface(value: unknown): CompactChartV1 | null {
  if (!jsonObject(value) || Object.keys(value).length !== 2 || typeof value.root !== 'string'
    || !jsonObject(value.elements) || Object.keys(value.elements).length !== 1 || !Object.hasOwn(value.elements, value.root)) return null;
  const node = value.elements[value.root];
  if (!jsonObject(node) || Object.keys(node).length !== 2 || node.type !== 'Chart' || !jsonObject(node.props)) return null;
  const { props } = node, hasTitle = Object.hasOwn(props, 'title');
  if (Object.keys(props).length !== (hasTitle ? 5 : 4)) return null;
  const chart = readCompact({ v: 1, type: 'chart', id: value.root, kind: props.kind, binding: props.rowsBinding,
    x: props.xKey, y: props.yKey, ...(hasTitle ? { title: props.title } : {}) });
  return chart && buildSurface(chart) ? chart : null;
}
