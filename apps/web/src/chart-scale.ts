/** A value to draw, or null when the row has none: a missing value is not zero. */
export function chartValue(raw: unknown): number | null {
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : Number.NaN;
  return Number.isFinite(value) ? value : null;
}

/** Three to five round values that cover the data and zero. */
export function axisTicks(values: number[]): number[] {
  const low = values.reduce((a, b) => Math.min(a, b), 0), high = values.reduce((a, b) => Math.max(a, b), 0), range = high - low;
  if (!range) return [0, 0.5, 1];
  if (!Number.isFinite(range)) return [low, 0, high];
  const size = 10 ** Math.floor(Math.log10(range / 4));
  // The smallest numbers a computer holds have no round fraction.
  if (!size || !Number.isFinite(size)) return [...new Set([low, 0, high])];
  for (const factor of [1, 2, 2.5, 5, 10, 20, 25, 50]) {
    const step = factor * size, first = Math.floor(low / step), last = Math.ceil(high / step);
    if (last - first <= 4) return Array.from({ length: Math.max(3, last - first + 1) }, (_, index) => Number(((first + index) * step).toPrecision(12)));
  }
  return [low, 0, high];
}

const plain = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }), small = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });
const short = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
export const chartNumber = (value: number) => Math.abs(value) >= 1e15 ? value.toExponential(2) : value && Math.abs(value) < 1e-6 ? value.toExponential(2) : Math.abs(value) < 1 ? small.format(value) : plain.format(value);
export const axisNumber = (value: number) => Math.abs(value) >= 1e15 ? value.toExponential(0) : Math.abs(value) >= 10_000 ? short.format(value) : chartNumber(value);
