import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { classHighlighter, highlightCode } from '@lezer/highlight';
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { mathPlugin } from './syntax';
import { resolveSrc } from './util';

export const md = new MarkdownIt({ html: true, linkify: true }).use(mathPlugin).use(footnote);

type Katex = typeof import('katex').default;
let katex: Katex | undefined, katexLoading: Promise<Katex> | undefined;
export const loadKatex = () => katexLoading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([m]) => katex = m.default);

/** Typesets TeX into an element: at once when KaTeX is loaded, else once it is, with the source shown meanwhile. */
export function renderMath(el: HTMLElement, tex: string, display: boolean, done?: () => void) {
  const fill = (k: Katex) => { el.innerHTML = k.renderToString(tex, { displayMode: display, throwOnError: false }); done?.(); };
  if (katex) return fill(katex);
  el.textContent = tex;
  void loadKatex().then(fill);
}

/**
 * Makes DOM of HTML that came from a document. The page can call Go, so
 * nothing of a document reaches innerHTML any other way.
 */
export function toFragment(html: string): DocumentFragment {
  const frag = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
    // A document's ids and names get a prefix: one called "toast" must not be what the app finds by that id.
    SANITIZE_NAMED_PROPS: true,
  });
  // Links within the document, such as a footnote's, follow their targets' new ids.
  for (const a of frag.querySelectorAll('a[href^="#"]')) a.setAttribute('href', `#user-content-${a.getAttribute('href')!.slice(1)}`);
  for (const img of frag.querySelectorAll('img')) img.setAttribute('src', resolveSrc(img.getAttribute('src') ?? ''));
  for (const el of frag.querySelectorAll<HTMLElement>('.math-inline, .math-block')) renderMath(el, el.textContent ?? '', el.className === 'math-block');
  return frag;
}

type Mermaid = typeof import('mermaid').default;
let mermaid: Promise<Mermaid> | undefined, queue: Promise<unknown> = Promise.resolve(), theme = '', seq = 0;
const svgs = new Map<string, string>();

export const cachedMermaid = (src: string, dark: boolean) => svgs.get((dark ? 'd' : 'l') + src);

/** Renders a diagram to SVG, one at a time: mermaid keeps its theme globally. */
export function renderMermaid(src: string, dark: boolean): Promise<string> {
  const key = (dark ? 'd' : 'l') + src, hit = svgs.get(key);
  if (hit) return Promise.resolve(hit);
  const job = queue.then(async () => {
    const m = await (mermaid ??= import('mermaid').then((x) => x.default));
    const want = dark ? 'dark' : 'default';
    if (want !== theme) m.initialize({ startOnLoad: false, theme: theme = want, securityLevel: 'strict', fontFamily: 'inherit' });
    const id = `mmd-${++seq}`;
    try {
      const { svg } = await m.render(id, src);
      if (svgs.size > 300) svgs.delete(svgs.keys().next().value!);
      svgs.set(key, svg);
      return svg;
    } finally {
      document.getElementById(id)?.remove();
      document.getElementById('d' + id)?.remove();
    }
  });
  queue = job.catch(() => {});
  return job;
}

/** Highlights the text of a code element with the language's parser, as the editor does. */
export async function highlight(code: Element, lang: string) {
  const support = await LanguageDescription.matchLanguageName(languages, lang, true)?.load();
  if (!support) return;
  const text = code.textContent ?? '';
  code.textContent = '';
  highlightCode(text, support.language.parser.parse(text), classHighlighter, (t, cls) => {
    if (!cls) return code.append(t);
    const span = document.createElement('span');
    span.className = cls;
    span.textContent = t;
    code.append(span);
  }, () => code.append('\n'));
}

/** Renders a whole document for print: highlighted code, diagrams, math and task lists. */
export async function renderDocument(text: string): Promise<DocumentFragment> {
  const frag = toFragment(md.render(text));
  if (frag.querySelector('.math-inline, .math-block')) {
    await loadKatex();
    // The print layout isn't on screen, so nothing else would fetch the fonts before the page is printed.
    await Promise.all([...document.fonts].filter((f) => f.family.includes('KaTeX')).map((f) => f.load().catch(() => {})));
  }
  for (const li of frag.querySelectorAll('li')) {
    const node = li.firstChild?.nodeName === 'P' ? li.firstChild.firstChild : li.firstChild;
    const m = node instanceof Text ? /^\[([ xX])\]\s/.exec(node.data) : null;
    if (!m) continue;
    (node as Text).data = (node as Text).data.slice(m[0].length);
    const box = document.createElement('span');
    box.className = m[1] === ' ' ? 'box' : 'box checked';
    node!.before(box);
    li.classList.add('task');
  }
  // `[toc]` on a line of its own becomes the list of the headings, linked to them.
  const tocs = [...frag.querySelectorAll('p')].filter((p) => p.textContent?.trim().toLowerCase() === '[toc]');
  if (tocs.length) {
    const hs = [...frag.querySelectorAll('h1, h2, h3, h4, h5, h6')], top = Math.min(...hs.map((h) => Number(h.tagName[1])));
    hs.forEach((h, i) => { h.id = `toc-${i}`; });
    for (const p of tocs) {
      const nav = Object.assign(document.createElement('nav'), { className: 'toc' });
      nav.append(...hs.map((h, i) => {
        const a = Object.assign(document.createElement('a'), { textContent: h.textContent, href: `#toc-${i}` });
        a.style.paddingLeft = `${(Number(h.tagName[1]) - top) * 1.4}em`;
        return a;
      }));
      p.replaceWith(nav);
    }
  }
  await Promise.all([...frag.querySelectorAll('pre > code')].map(async (code) => {
    const lang = /language-(\S+)/.exec(code.className)?.[1] ?? '';
    if (lang !== 'mermaid') return lang && highlight(code, lang).catch(() => {});
    try {
      const div = document.createElement('div');
      div.className = 'mermaid';
      div.innerHTML = await renderMermaid(code.textContent ?? '', false);
      code.parentElement!.replaceWith(div);
    } catch { /* a diagram that doesn't parse prints as its source */ }
  }));
  return frag;
}
