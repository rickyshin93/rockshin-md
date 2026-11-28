let baseDir = '';

/** Sets the folder that relative image paths are resolved against. */
const drivePath = /^[a-z]:[\\/]/i;
export const setBaseDir = (dir: string) => { baseDir = /^[a-z]:/i.test(dir) ? dir.replaceAll('\\', '/') : dir; };

/** Turns an image reference of a document into a URL the page can load. */
export function resolveSrc(src: string): string {
  if (/^(https?|data|blob|img):/i.test(src)) return src;
  if (src.startsWith('//')) return 'https:' + src;
  let path = src.replace(/^file:\/\//i, '');
  try { path = decodeURIComponent(path); } catch { /* not percent-encoded */ }
  if (drivePath.test(path)) path = '/' + path.replaceAll('\\', '/');
  if (!path.startsWith('/')) {
    if (!baseDir) return src;
    if (/^[a-z]:/i.test(baseDir)) path = path.replaceAll('\\', '/');
    path = `${baseDir}/${path}`;
  }
  return 'img://localhost/' + path.replace(/^\//, '').split('/').map(encodeURIComponent).join('/');
}

export interface Heading { level: number; text: string; line: number }

const plain = (text: string) => text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`~]|\\(?=[^\w\s])/g, '').trim();

/** Lists the headings of a document, skipping fenced code. */
export function headings(lines: Iterable<string>): Heading[] {
  const out: Heading[] = [];
  let fence = '', line = 0, text = '';
  for (const next of lines) {
    const prev = text;
    text = next;
    line++;
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(text);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !text.slice(f[0].length).trim()) fence = '';
      continue;
    }
    if (fence) continue;
    const h = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(text);
    if (h && h[2]) out.push({ level: h[1].length, line, text: plain(h[2]) });
    // Setext: a line of = or - under a line of text, which a list, a quote or a table is not.
    else if (/^ {0,3}(=+|-+)[ \t]*$/.test(text) && prev.trim() && !/^\s*([-*+>|#]|\d+[.)]\s)/.test(prev) && out.at(-1)?.line !== line - 1)
      out.push({ level: text.includes('=') ? 1 : 2, line: line - 1, text: plain(prev) });
  }
  return out;
}

/** Counts CJK characters and words of other scripts. */
export const countWords = (text: string) =>
  text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|[\p{L}\p{N}_]+/gu)?.length ?? 0;

/** The anchor of a heading, as GitHub makes it: `#installing-the-app` for "Installing the App!". */
export const slug = (text: string) =>
  text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');

/** Reads the attributes of an `<img>` tag that the editor shows and rewrites. */
export function imgAttrs(tag: string): { src: string; alt: string; width: string } {
  const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((v) => v !== undefined) ?? '';
  return { src: attr('src'), alt: attr('alt'), width: attr('width') };
}

/** Scores how well the letters of a query, in order, are found in a file's name; -Infinity when they aren't. */
export function fuzzy(query: string, name: string): number {
  const q = query.toLowerCase(), n = name.toLowerCase();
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
