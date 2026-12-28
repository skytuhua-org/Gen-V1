// Inline Markdown as a small tree. One pass over the text, with bounded nesting
// and bounded link targets, so hostile input stays linear.
export type Inline =
  | string
  | { type: 'strong' | 'em' | 'del'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; target: string; children: Inline[]; raw: string }
  | { type: 'image'; target: string; alt: string; raw: string }
  | { type: 'note'; id: string };

const MAX_OPEN = 16, MAX_TARGET = 2048, MAX_DEPTH = 32;
const ESCAPED = /[*_~`[\]#>!|<$]/;
const WORD = /[\p{L}\p{N}]/u;
const WINDOWS_PATH = /^["'([]{0,3}(?:[A-Za-z]:\\|\\\\)/;
/** Private-use marks stand for formulas; no address contains one. */
const ADDRESS = /https?:\/\/[^\s<>"`|\ue000-\uf8ff]+/iy;
const TITLE_END = /[ \t]+(?:"[^"\n]{0,300}"|'[^'\n]{0,300}')[ \t]*\)/y;
const isSpace = (character: string | undefined) => character === undefined || /\s/.test(character);

/** The only addresses an answer may open. */
export const isWebAddress = (target: string) => /^(?:https?:\/\/|mailto:)[^\s\ue000-\uf8ff]+$/i.test(target);

/** For each `[` its matching `]`, and for each run of backticks the next run of the same length. */
function pairs(text: string) {
  const brackets = new Map<number, number>(), runs: { start: number; length: number }[] = [], open: number[] = [];
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    // An escaped backtick cannot open code, but a backslash is ordinary text inside code.
    if (character === '\\' && text[index + 1] !== '`') index++;
    else if (character === '[') open.push(index);
    else if (character === ']' && open.length) brackets.set(open.pop()!, index);
    else if (character === '`') {
      const start = index;
      while (text[index + 1] === '`') index++;
      runs.push({ start, length: index - start + 1 });
    }
  }
  const code = new Map<number, number>(), next = new Map<number, number>();
  for (const run of runs.reverse()) {
    const close = next.get(run.length);
    if (close !== undefined) code.set(run.start, close);
    next.set(run.length, run.start);
  }
  return { brackets, code };
}

/** Reads `(target "title")` from its opening parenthesis; parentheses inside the target may be balanced. */
function linkTarget(text: string, start: number): { target: string; end: number } | null {
  let index = start + 1, depth = 0;
  const limit = Math.min(text.length, start + MAX_TARGET);
  for (; index < limit; index++) {
    const character = text.charCodeAt(index);
    if (character === 40) { if (++depth > MAX_DEPTH) return null; }
    else if (character === 41) { if (!depth) break; depth--; }
    else if (character <= 32 || character === 160) break;
  }
  if (index >= limit || index === start + 1) return null;
  const target = text.slice(start + 1, index);
  if (text[index] === ')') return { target, end: index + 1 };
  TITLE_END.lastIndex = index;
  return TITLE_END.test(text) ? { target, end: TITLE_END.lastIndex } : null;
}

function bareAddress(text: string, start: number): string | null {
  ADDRESS.lastIndex = start;
  const address = ADDRESS.exec(text)?.[0];
  if (!address) return null;
  let extra = address.split(')').length - address.split('(').length, end = address.length;
  for (; end > 0; end--) {
    const last = address[end - 1]!;
    if (last === ')' && extra > 0) extra--;
    else if (!/[.,;:!?*_~'\]}]/.test(last)) break;
  }
  const trimmed = address.slice(0, end);
  return /^https?:\/\/./i.test(trimmed) ? trimmed : null;
}

export function parseInline(text: string, links = true): Inline[] {
  const { brackets, code } = pairs(text);
  const root: Inline[] = [], open: { mark: string; children: Inline[]; at: number }[] = [];
  const add = (item: Inline) => {
    const target = open.at(-1)?.children ?? root;
    if (typeof item === 'string' && typeof target.at(-1) === 'string') target[target.length - 1] += item;
    else if (item !== '') target.push(item);
  };
  /** A mark that never closed is ordinary text. */
  const drop = () => { const last = open.pop()!; add(last.mark); for (const child of last.children) add(child); };
  const canOpen = (mark: string, before: string | undefined, after: string | undefined, end: number) => {
    if (isSpace(after)) return false;
    if (mark[0] === '_') return isSpace(before) || /[([{"'*~>]/.test(before!);
    if (mark[0] === '~') return true;
    // Paths and globs (src/**/*.ts, *.md) and products (2*3) keep their stars.
    if (before === '/' || after === '/' && text[end + 1] === '*') return false;
    // x**2 is a power.
    if (/[A-Za-z0-9)]/.test(before ?? ' ') && /\d/.test(after!)) return false;
    return mark === '**' || !WORD.test(before ?? ' ') && !/[./,;:)\]}]/.test(after!);
  };
  const canClose = (mark: string, before: string | undefined, after: string | undefined) =>
    !isSpace(before) && (mark === '**' || mark === '~~' || !WORD.test(after ?? ' '));
  const toggle = (mark: string, start: number, end: number) => {
    const before = text[start - 1], after = text[end], match = open.findLastIndex(item => item.mark === mark);
    if (match >= 0 && canClose(mark, before, after) && open[match]!.at < start
      // __init__ is a name in code, not bold text.
      && !(mark === '__' && /^\w+$/.test(text.slice(open[match]!.at, start)))) {
      while (open.length > match + 1) drop();
      const { children } = open.pop()!;
      add({ type: mark === '~~' ? 'del' : mark.length === 2 ? 'strong' : 'em', children });
    } else if (open.length < MAX_OPEN && canOpen(mark, before, after, end)) open.push({ mark, children: [], at: end });
    else add(mark);
  };
  let index = 0, plain = 0;
  const flush = () => { if (plain < index) add(text.slice(plain, index)); };
  const skipTo = (end: number) => { index = end; plain = end; };
  let word = 0, seen = 0;
  /** Whether the word at the index is a Windows path, where a backslash separates folders. */
  const inPath = () => {
    for (; seen < index; seen++) if (isSpace(text[seen])) word = seen + 1;
    return WINDOWS_PATH.test(text.slice(word, word + 8));
  };
  while (index < text.length) {
    const character = text[index]!;
    if (character === '\\' && ESCAPED.test(text[index + 1] ?? '')) {
      if (inPath()) { index += 2; continue; }
      flush(); add(text[index + 1]!); skipTo(index + 2); continue;
    }
    if (character === '`') {
      let end = index;
      while (text[end] === '`') end++;
      const close = code.get(index);
      if (close === undefined) { index = end; continue; }
      flush();
      const content = text.slice(end, close);
      // Two or more backticks allow a space on both sides, so code can start with a backtick.
      add({ type: 'code', text: end - index > 1 && content.startsWith(' ') && content.endsWith(' ') && content.trim() ? content.slice(1, -1) : content });
      skipTo(close + end - index); continue;
    }
    if (character === '*' || character === '_' || character === '~') {
      let end = index;
      while (text[end] === character) end++;
      const length = end - index;
      if (length > 3 || character === '~' && length !== 2) { index = end; continue; }
      flush();
      if (length < 3) toggle(character.repeat(length), index, end);
      else {
        // ***both***: the outer mark opens first and closes last.
        const closes = open.at(-1)?.mark === character + character;
        for (const mark of closes ? [character + character, character] : [character, character + character]) toggle(mark, index, end);
      }
      skipTo(end); continue;
    }
    const image = character === '!' && text[index + 1] === '[';
    if (character === '[' || image) {
      const bracket = image ? index + 1 : index, close = brackets.get(bracket), label = close === undefined ? '' : text.slice(bracket + 1, Math.min(close, bracket + MAX_TARGET));
      if (close !== undefined && (label || image)) {
        const found = (links || image) && text[close + 1] === '(' ? linkTarget(text, close + 1) : null;
        if (found && close - bracket < MAX_TARGET) {
          flush();
          const raw = text.slice(index, found.end);
          // A picture that is itself a link reads as its name.
          add(image && !links ? label || 'Image' : image ? { type: 'image', target: found.target, alt: label, raw } : { type: 'link', target: found.target, children: parseInline(label, false), raw });
          skipTo(found.end); continue;
        }
        if (!image && /^\^\d{1,3}$/.test(label)) { flush(); add({ type: 'note', id: label.slice(1) }); skipTo(close + 1); continue; }
      }
    }
    if (links && (character === 'h' || character === 'H' || character === '<') && !WORD.test(text[index - 1] ?? ' ')) {
      const start = character === '<' ? index + 1 : index, address = bareAddress(text, start);
      if (address && (character !== '<' || text[start + address.length] === '>')) {
        flush();
        const end = start + address.length + (character === '<' ? 1 : 0);
        add({ type: 'link', target: address, children: [address], raw: text.slice(index, end) });
        skipTo(end); continue;
      }
    }
    index++;
  }
  flush();
  while (open.length) drop();
  return root;
}

/** What a reader sees, without the marks. */
export const inlineText = (nodes: Inline[]): string => nodes.map(node =>
  typeof node === 'string' ? node : node.type === 'code' ? node.text : node.type === 'image' ? node.alt : node.type === 'note' ? '' : inlineText(node.children)).join('');

/** Completes the last line of an answer that is still arriving, so its marks do not appear and vanish. */
export function mendTail(text: string): string {
  let fence = '';
  for (const line of text.split('\n')) {
    const mark = /^ *(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark?.startsWith(fence) && fence) fence = '';
  }
  if (fence) return text;
  const start = text.lastIndexOf('\n') + 1, head = text.slice(0, start);
  let line = text.slice(start);
  if (line.length > 8000) return text;
  // The first line of a table is a table from the start.
  const previous = head.slice(head.lastIndexOf('\n', start - 2) + 1, Math.max(0, start - 1)), first = /^[\s|:-]*$/.test(line) ? previous : line;
  if (/^\s*\|\s*[^\s|]/.test(first) && (first !== line || !previous.includes('|'))) {
    const before = head.slice(0, Math.max(0, start - 1 - previous.length)), row = first === line ? head + line : before + previous;
    if (first === line || !/\|/.test(before.trimEnd().split('\n').at(-1) ?? '')) return `${row}\n|${' --- |'.repeat(first.split('|').length - 1 - (/\|\s*$/.test(first) ? 1 : 0))}`;
  }
  if (/^\s*(?:[-*_+>]{1,2}|\||#{1,6}|`{1,2}|~{1,2}|[-*+] \[[ xX]?\]?)\s*$/.test(line)) return head;
  // A link whose address is still arriving reads as its name.
  line = line.replace(/!?\[([^[\]]{1,300})(?:\]\([^()\s]{0,2048})?$/, (whole: string, label: string, at: number, all: string) => label.startsWith('^') || WORD.test(all[at - 1] ?? ' ') && !/\]\(https?:/i.test(whole) ? whole : label)
    .replace(/(^|\s)[*~`]{1,3}$/, '$1');
  const { code } = pairs(line);
  let prose = '';
  for (let index = 0; index < line.length; index++) {
    if (line[index] === '\\') { index++; continue; }
    if (line[index] !== '`') { prose += line[index]; continue; }
    let end = index;
    while (line[end] === '`') end++;
    const close = code.get(index);
    if (close === undefined) return head + line + (end - index === 1 && end < line.length ? '`' : '');
    prose += 'x'; index = close + end - index - 1;
  }
  for (const mark of ['**', '~~']) {
    let open = false;
    for (let at = prose.indexOf(mark); at >= 0; at = prose.indexOf(mark, at + 2)) open = open ? isSpace(prose[at - 1]) : !WORD.test(prose[at - 1] ?? ' ') && /[^\s/]/.test(prose[at + 2] ?? ' ');
    if (open) line = line.trimEnd() + (line.endsWith(mark[0]!) ? mark[0] : mark);
  }
  return head + line;
}
