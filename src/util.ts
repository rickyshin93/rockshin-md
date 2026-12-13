import type { ChangeDesc, Text } from '@codemirror/state';
import { closedMathLine } from './syntax';

const drivePath = /^[a-z]:[\\/]/i;
const separator = (path: string) => drivePath.test(path) ? path[2] : '/';
export function parentDirectory(path: string) {
  if (!path) return '';
  const rootLength = drivePath.test(path) ? 3 : 1;
  return path.slice(0, Math.max(rootLength, path.lastIndexOf(separator(path))));
}
export function withinDirectory(dir: string, path: string) {
  const sep = separator(dir);
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

// Compare complete lines first. Offsets count a line break as one character,
// as the editor does even when the file uses CRLF.
function commonText(a: Text, b: Text, limit: number, dir: 1 | -1): number {
  const left = a.iter(dir), right = b.iter(dir);
  let matched = 0;
  while (matched < limit) {
    const x = left.next().value, y = right.next().value;
    if (left.lineBreak !== right.lineBreak) break;
    if (x === y) {
      matched += x.length;
      continue;
    }
    const end = Math.min(x.length, y.length, limit - matched);
    for (let i = 0; i < end; i++, matched++) {
      if (x[dir === 1 ? i : x.length - 1 - i] !== y[dir === 1 ? i : y.length - 1 - i]) return matched;
    }
    break;
  }
  return Math.min(matched, limit);
}

export function changedText(before: Text, after: Text) {
  const shorter = Math.min(before.length, after.length);
  const from = commonText(before, after, shorter, 1);
  const suffix = commonText(before, after, shorter - from, -1);
  return { from, to: before.length - suffix, insert: after.slice(from, after.length - suffix) };
}

let baseDir = '';
export const currentDirectory = () => baseDir;

/** Sets the folder that relative image paths are resolved against. */
export const setBaseDir = (dir: string) => { baseDir = dir; };

/** A relative filename in a Markdown destination. Keep separators but escape literal parentheses and fragments. */
export const imagePath = (path: string) => path.split('/').map(encodeURIComponent).join('/').replaceAll('(', '%28').replaceAll(')', '%29');

/** A local image path for both the preview and native file commands. */
export function imageFile(src: string) {
  return decodeLink(src.replace(/^file:\/\//i, '')).replace(/^\/(?=[a-z]:[\\/])/i, '');
}

/** Turns an image reference of a document into a URL the page can load. */
export function resolveSrc(src: string, dir = baseDir): string {
  if (/^(https?|data|blob|img):/i.test(src)) return src;
  if (src.startsWith('//')) return 'https:' + src;
  let path = imageFile(src);
  if (drivePath.test(path)) path = '/' + path.replaceAll('\\', '/');
  if (!path.startsWith('/')) {
    if (!dir) return src;
    if (/^[a-z]:/i.test(dir)) {
      dir = dir.replaceAll('\\', '/');
      path = path.replaceAll('\\', '/');
    }
    path = dir.endsWith('/') ? dir + path : `${dir}/${path}`;
  }
  return 'img://localhost/' + path.replace(/^\//, '').split('/').map(encodeURIComponent).join('/');
}

export interface Heading { level: number; text: string; line: number }

const plain = (text: string) => unescapeAttr(text.replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
  .replace(/<\/?[a-z][\w-]*(?:\s[^>]*)?\/?>/gi, '')
  .replace(/(?<![\p{L}\p{N}_])(_{1,2})(\S(?:.*?\S)?)\1(?![\p{L}\p{N}_])/gu, '$2')
  .replace(/[*`~]|\\(?=[^\w\s])/g, '').trim());
const mathOpen = /^ {0,3}\$\$/;
const fenceMark = /^ {0,3}(`{3,}|~{3,})/;
const atxHeading = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const setextUnderline = /^ {0,3}(=+|-+)[ \t]*$/;

/** Lists the headings of a document, skipping fenced code. */
export function headings(lines: Iterable<string>): Heading[] {
  const out: Heading[] = [];
  let fence = '', math = false, line = 0, text = '';
  for (const next of lines) {
    const prev = text;
    text = next;
    line++;
    if (math || (!fence && mathOpen.test(text))) {
      math = math ? !text.trimEnd().endsWith('$$') : !closedMathLine(text.trimStart());
      text = '';
      continue;
    }
    const f = fenceMark.exec(text);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !text.slice(f[0].length).trim()) fence = '';
      text = '';
      continue;
    }
    if (fence) continue;
    const h = atxHeading.exec(text);
    if (h && h[2] && !/^#+$/.test(h[2])) out.push({ level: h[1].length, line, text: plain(h[2]) });
    // Setext: a line of = or - under a line of text, which a list, a quote or a table is not.
    else if (setextUnderline.test(text) && prev.trim() && !/^(?: {4}|\t| {0,3}(?:[>|]|(?:[-*+]|#{1,6}|\d+[.)])(?:\s|$)))/.test(prev) &&
        !setextUnderline.test(prev) && out.at(-1)?.line !== line - 1)
      out.push({ level: text.includes('=') ? 1 : 2, line: line - 1, text: plain(prev) });
  }
  return out;
}

const headingCache = new WeakMap<Text, Heading[]>();
export function documentHeadings(doc: Text): readonly Heading[] {
  const cached = headingCache.get(doc);
  if (cached) return cached;
  const result = headings(doc.iterLines());
  headingCache.set(doc, result);
  return result;
}

/** Reuses the outline when edits leave line numbers and heading syntax intact. */
export function reuseDocumentHeadings(before: Text, after: Text, changes: ChangeDesc) {
  const cached = headingCache.get(before);
  if (!cached || before.lines !== after.lines) return;

  function affectsHeadings(doc: Text, line: { number: number; text: string }) {
    return fenceMark.test(line.text) || mathOpen.test(line.text) || line.text.trimEnd().endsWith('$$') ||
      atxHeading.test(line.text) || setextUnderline.test(line.text) ||
      (line.number < doc.lines && setextUnderline.test(doc.line(line.number + 1).text));
  }

  let unchanged = true;
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (!unchanged) return;
    const oldLine = before.lineAt(fromA), newLine = after.lineAt(fromB);
    unchanged = oldLine.number === newLine.number && toA <= oldLine.to && toB <= newLine.to &&
      !affectsHeadings(before, oldLine) && !affectsHeadings(after, newLine);
  });
  if (unchanged) headingCache.set(after, cached);
}

/** An unchanged heading list keeps both its labels and its jump targets. */
export function sameHeadings(before: readonly Heading[] | undefined, after: readonly Heading[]): boolean {
  return before === after || before?.length === after.length && after.every((heading, i) => {
    const previous = before[i];
    return heading.line === previous.line && heading.level === previous.level && heading.text === previous.text;
  });
}

/** Counts CJK characters and words of other scripts. */
const words = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|(?:(?![\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af])[\p{L}\p{N}_])+/gu;
export function countWords(text: string) {
  let count = 0;
  while (words.test(text)) count++;
  return count;
}

export const synchronousWordCountLimit = 100_000;

/** Counts immutable text nodes, yielding between new text chunks. */
export function* scanWordCount(doc: Text, counts: WeakMap<Text, number>): Generator<void, number> {
  const cached = counts.get(doc);
  if (cached !== undefined) return cached;
  let count = 0;
  // A line break separates the children, so a word cannot span two nodes.
  if (doc.children) {
    for (const child of doc.children) count += yield* scanWordCount(child, counts);
  } else if (doc.length >= synchronousWordCountLimit) {
    const lines = doc.iterLines();
    for (lines.next(); !lines.done; lines.next()) {
      count += countWords(lines.value);
      yield;
    }
  } else {
    count = countWords(doc.toString());
    counts.set(doc, count);
    yield;
    return count;
  }
  counts.set(doc, count);
  return count;
}

interface SelectionWordCount { doc: Text; from: number; to: number; count: number }

function countWordRange(doc: Text, from: number, to: number, counts: WeakMap<Text, number>): number {
  if (from >= to) return 0;
  const whole = from === 0 && to === doc.length;
  const cached = whole ? counts.get(doc) : undefined;
  if (cached !== undefined) return cached;

  let count = 0;
  if (doc.children && doc.length >= synchronousWordCountLimit) {
    let offset = 0;
    for (const child of doc.children) {
      if (offset >= to) break;
      const end = offset + child.length;
      if (end > from) count += countWordRange(child, Math.max(0, from - offset), Math.min(child.length, to - offset), counts);
      offset = end + 1; // The newline between children cannot be part of a word.
    }
  } else {
    count = countWords(doc.sliceString(from, to));
  }
  if (whole) counts.set(doc, count);
  return count;
}

/** Reuses the count for the unchanged lines while a selection edge moves. */
export function countSelectionWords(doc: Text, from: number, to: number, previous?: SelectionWordCount, counts?: WeakMap<Text, number>): SelectionWordCount {
  const countRange = (start: number, end: number) => counts ? countWordRange(doc, start, end, counts) : countWords(doc.sliceString(start, end));
  let count: number;
  if (previous?.doc === doc && previous.from === from) {
    if (previous.to === to) return previous;
    // A line break is a word boundary, even when an edge cuts through a word.
    const boundary = Math.max(from, doc.lineAt(Math.min(previous.to, to)).from);
    count = previous.count - countRange(boundary, previous.to) + countRange(boundary, to);
  } else if (previous?.doc === doc && previous.to === to) {
    const boundary = Math.min(to, doc.lineAt(Math.max(previous.from, from)).to);
    count = previous.count - countRange(previous.from, boundary) + countRange(from, boundary);
  } else {
    count = countRange(from, to);
  }
  return { doc, from, to, count };
}

/** The anchor of a heading, as GitHub makes it: `#installing-the-app` for "Installing the App!". */
export const slug = (text: string) =>
  text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');

/** Assign the same unique heading anchors in live navigation and export. */
export function headingIDs(existing: Iterable<string> = []) {
  const used = new Set(existing), nextSuffix = new Map<string, number>();
  return (text: string) => {
    const base = 'user-content-' + (slug(text) || 'heading');
    let id = base, n = nextSuffix.get(base) ?? 1;
    while (used.has(id)) id = `${base}-${n++}`;
    nextSuffix.set(base, n);
    used.add(id);
    return id;
  };
}

/** Percent signs in filenames need not start a valid URI escape. */
export const decodeLink = (s: string) => s.replace(/(?:%[a-f\d]{2})+/gi, (part) => {
  try { return decodeURIComponent(part); } catch { return part; }
});

export const imageTags = /<img(?=\s|\/?>)(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const imageAttrs = /\s+([^\s"'=<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
const entities: Record<string, string> = { amp: '&', quot: '"', lt: '<', gt: '>', apos: "'", '#39': "'" };
const unescapeAttr = (text: string) => text.replace(/&(amp|quot|lt|gt|apos|#39);/g, (_, key) => entities[key]);
export const markdownValue = (text: string) => unescapeAttr(text.replace(/\\([!-/:-@[-`{-~])/g, '$1'));

/** Reads the attributes of an `<img>` tag that the editor shows and rewrites. */
export function imgAttrs(tag: string): { src: string; alt: string; width: string } {
  const attrs = { src: '', alt: '', width: '' };
  for (const m of tag.matchAll(imageAttrs)) {
    const key = m[1].toLowerCase();
    if (key === 'src' || key === 'alt' || key === 'width') attrs[key] = unescapeAttr(m[2] ?? m[3] ?? m[4]);
  }
  return attrs;
}

/** Change only the width. Preserve title, alt, src and user-supplied attributes. */
export function resizeTag(tag: string, zoom: string) {
  const width = zoom === '100' ? '' : ' width="' + zoom + '%"';
  for (const m of tag.matchAll(imageAttrs)) {
    if (m[1].toLowerCase() === 'width') return tag.slice(0, m.index) + width + tag.slice(m.index! + m[0].length);
  }
  return tag.replace(/(\s*\/?>)$/, width + '$1');
}

/** Scores a subsequence match between a lowercase query and a lowercase filename. */
export function fuzzy(q: string, n: string): number {
  let score = 0, at = -1, first = -1;
  for (const ch of q) {
    const next = n.indexOf(ch, at + 1);
    if (next < 0) return -Infinity;
    if (first < 0) first = next;
    // Letters in a row, and ones that start a word, count for more.
    score += next === at + 1 ? 3 : /[\/\s._-]/.test(n[next - 1] ?? '/') ? 2 : 0;
    at = next;
  }
  // So does a match in the file's own name rather than its folders', and a shorter path.
  return score + (first > n.lastIndexOf('/') ? 2 : 0) - n.length / 100;
}
