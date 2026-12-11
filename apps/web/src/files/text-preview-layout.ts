/** One logical source line; `end` excludes its separator, so text[start..end] never contains one. */
export interface SourceLine {
	start: number;
	end: number;
}

/** Splits on LF, CRLF or bare CR; every separator delimits exactly one logical line and a trailing separator leaves one empty last line. */
export function parseSourceLines(text: string): SourceLine[] {
	const lines: SourceLine[] = [];
	let at = 0;
	for (const match of text.matchAll(/\r\n|\r|\n/g)) {
		lines.push({ start: at, end: match.index });
		at = match.index + match[0].length;
	}
	lines.push({ start: at, end: text.length });
	return lines;
}

/** Rows outside the host logical-line model, including the preview's phantom trailing row, are not attribution picks. */
export function canPickLineAttributionRow(row: number, lineCount: number): boolean {
	return Number.isInteger(row) && row >= 1 && row <= lineCount;
}

/** Strict whole-number parse: optional whitespace, optional sign, base-10 digits only; null rejects fractions, exponents, letters and unsafe integers. */
export function parseGoToLine(raw: string): number | null {
	const trimmed = raw.trim();
	if (!/^[+-]?\d+$/.test(trimmed)) return null;
	const value = Number(trimmed);
	return Number.isSafeInteger(value) ? value : null;
}

export interface TextPreviewLayoutInput {
	lines: readonly SourceLine[];
	wrap: boolean;
	measured: ReadonlyMap<number, number>;
	widthGuess: number;
	lineHeight: number;
	charWidth: number;
}

/** Estimated height for one row: exact line height no-wrap; in wrap, measured rows win and unmeasured rows use the current character-width guess. */
export function estimateTextLineHeight(input: TextPreviewLayoutInput, index: number): number {
	if (!input.wrap) return input.lineHeight;
	const known = input.measured.get(index);
	if (known !== undefined) return Math.max(input.lineHeight, known);
	const cols = Math.max(1, Math.floor(input.widthGuess / input.charWidth));
	const line = input.lines[index]!;
	return input.lineHeight * Math.max(1, Math.ceil((line.end - line.start) / cols));
}

/** Prefix row heights. prefix[index] is the top of row index and prefix[lineCount] is the full virtual height. */
export function textLineOffsets(lineCount: number, estimate: (index: number) => number): { prefix: Float64Array; fullHeight: number } {
	const prefix = new Float64Array(lineCount + 1);
	for (let index = 0; index < lineCount; index++) prefix[index + 1] = prefix[index]! + estimate(index);
	return { prefix, fullHeight: prefix[lineCount]! };
}

/** First row whose bottom edge is strictly after offset; returns lineCount when the offset is at or beyond the end. */
export function lowerTextLineIndex(prefix: Float64Array, lineCount: number, offset: number): number {
	let low = 0,
		high = lineCount;
	while (low < high) {
		const mid = (low + high) >> 1;
		if (prefix[mid + 1]! <= offset) low = mid + 1;
		else high = mid;
	}
	return low;
}

/** Scroll top that centers a row in a viewport, clamped to the available virtual scroll range. */
export function centeredTextLineTop(prefix: Float64Array, lineCount: number, index: number, rowHeight: number, viewportHeight: number): number {
	const rowTop = prefix[index]!;
	const maximum = Math.max(0, prefix[lineCount]! - viewportHeight);
	return Math.min(maximum, Math.max(0, rowTop + rowHeight / 2 - viewportHeight / 2));
}
