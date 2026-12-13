import { classHighlighter, highlightCode } from '@lezer/highlight';
import { loadCodeLanguage } from './code-language';
import pageCss from './export.css?inline';
import proseCss from './prose.css?inline';
import { loadKatex, loadMarkdown, renderMermaid } from './render';
import { decodeLink, headingIDs, slug } from './util';

/**
 * Lays the document out for print in #print, which the print style sheet
 * shows in place of the app, and resolves once its images have loaded.
 */
export async function preparePrint(text: string, dir?: string) {
  const el = Object.assign(document.createElement('article'), { id: 'print', className: 'prose' });
  const frag = (await loadMarkdown()).renderBlock(text, dir);
  await renderDocument(frag);
  el.append(frag);
  document.getElementById('print')?.remove();
  document.body.append(el);
  const fonts = el.querySelector('.katex')
    ? [...document.fonts].filter((f) => f.family.includes('KaTeX')).map((f) => f.load().catch(() => {}))
    : [];
  await Promise.all([waitForImages(el), ...fonts]);
}

async function waitForImages(el: HTMLElement) {
  const images = [...el.querySelectorAll('img')].filter((img) => !img.complete);
  if (!images.length) return;
  const events = new AbortController();
  const loaded = Promise.all(images.map((img) => new Promise<void>((done) => {
    const finish = () => done();
    const listener = { once: true, signal: events.signal };
    img.addEventListener('load', finish, listener);
    img.addEventListener('error', finish, listener);
  })));
  let timer = 0;
  try {
    await Promise.race([loaded, new Promise<void>((done) => { timer = setTimeout(done, 8000); })]);
  } finally {
    clearTimeout(timer);
    events.abort();
  }
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

// Only formula exports need the font files. Reuse the same local WOFF2
// assets as the editor, so no second set is bundled with the application.
async function mathStyles() {
  const [{ default: css }, { default: license }] = await Promise.all([
    import('katex/dist/katex.min.css?inline'), import('katex/LICENSE?raw'),
  ]);
  const urls = /url\((['"]?)([^'")]+)\1\)/g;
  const fonts = [...css.matchAll(urls)];
  const data = await Promise.all(fonts.map(([, , src]) => src.startsWith('data:') ? src : dataURL(src)));
  let i = 0;
  return '/* ' + license + ' */\n' + css.replace(urls, () => 'url("' + data[i++] + '")');
}

/** Makes a single web page with styles, formula fonts and local images embedded. */
export async function buildHTML(text: string, title: string, dir?: string): Promise<string> {
  const body = Object.assign(document.createElement('article'), { className: 'prose' });
  const frag = (await loadMarkdown()).renderBlock(text, dir);
  const embedded = new Map<string, Promise<string>>();
  const [, diagrams] = await Promise.all([embedImages(frag, embedded), renderDocument(frag)]);
  body.append(frag);
  // Diagrams can add image elements of their own.
  await Promise.all(diagrams.map((diagram) => embedImages(diagram, embedded)));
  const math = body.querySelector('.katex') ? await mathStyles() : '';
  return `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escape(title)}</title>\n<style>${math}${pageCss}${proseCss}</style>\n</head>\n<body>\n${body.outerHTML}\n</body>\n</html>\n`;
}

async function embedImages(root: ParentNode, embedded: Map<string, Promise<string>>) {
  await Promise.all(Array.from(root.querySelectorAll('img'), async (img) => {
    const src = img.getAttribute('src') ?? '';
    if (!src.startsWith('img://')) return;
    try {
      let data = embedded.get(src);
      if (!data) embedded.set(src, data = dataURL(src));
      img.src = await data;
    } catch { /* an image that can't be read stays a link to its file */ }
  }));
}

async function dataURL(src: string) {
  const response = await fetch(src);
  if (!response.ok) throw Error(response.statusText);
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Highlights the text of a code element with the language's parser, as the editor does. */
async function highlight(code: Element, lang: string) {
  const support = await loadCodeLanguage(lang);
  if (!support) return;
  const text = code.textContent ?? '';
  const rendered = document.createDocumentFragment();
  highlightCode(text, support.language.parser.parse(text), classHighlighter, (t, cls) => {
    if (!cls) return rendered.append(t);
    const span = document.createElement('span');
    span.className = cls;
    span.textContent = t;
    rendered.append(span);
  }, () => rendered.append('\n'));
  code.replaceChildren(rendered);
}

/** Renders a whole document for print: highlighted code, diagrams, math and the table of contents. */
async function renderDocument(frag: DocumentFragment) {
  const math = frag.querySelector('.math-inline, .math-block') && loadKatex();
  // `[toc]` on a line of its own becomes the list of the headings, linked to them.
  const tocs = frag.querySelectorAll('p.toc-marker');
  const hs = frag.querySelectorAll('h1, h2, h3, h4, h5, h6');
  // Use the same prefix as toFragment's internal links, even without a TOC.
  const headingID = headingIDs(Array.from(frag.querySelectorAll('[id]'), (el) => el.id));
  // When KaTeX was already loaded, textContent includes the visual and
  // accessibility copies as well as the original TeX.
  function headingLabel(h: Element) {
    if (!h.querySelector('img, .math-inline .katex')) return h.textContent ?? '';
    const copy = h.cloneNode(true) as Element;
    for (const img of copy.querySelectorAll('img')) img.replaceWith(img.alt);
    for (const math of copy.querySelectorAll('.math-inline')) {
      const tex = math.querySelector('annotation');
      if (tex) math.textContent = tex.textContent;
    }
    return copy.textContent ?? '';
  }
  let top = 6;
  for (const h of hs) {
    top = Math.min(top, Number(h.tagName[1]));
    const label = headingLabel(h);
    if (!h.id && label) h.id = headingID(label);
  }
  // Preserve exact HTML IDs and resolve Markdown-style fragments with the
  // same normalization as in the editor.
  for (const link of frag.querySelectorAll('a[href^="#user-content-"]')) {
    const id = decodeLink(link.getAttribute('href')!.slice(1));
    if (frag.getElementById(id)) continue;
    const target = 'user-content-' + (slug(id.slice('user-content-'.length)) || 'heading');
    if (frag.getElementById(target)) link.setAttribute('href', '#' + target);
  }
  if (tocs.length) {
    for (const p of tocs) {
      const nav = Object.assign(document.createElement('nav'), { className: 'toc' });
      for (const h of hs) {
        if (!h.id) continue;
        const a = Object.assign(document.createElement('a'), { textContent: headingLabel(h), href: `#${h.id}` });
        a.style.paddingLeft = `${(Number(h.tagName[1]) - top) * 1.4}em`;
        nav.append(a);
      }
      p.replaceWith(nav);
    }
  }
  const highlighted = new Map<string, Promise<Element>>();
  const diagrams: HTMLElement[] = [];
  const codeBlocks = Array.from(frag.querySelectorAll('pre > code'), async (code) => {
    const lang = /language-(\S+)/.exec(code.className)?.[1] ?? '';
    try {
      if (lang.toLowerCase() !== 'mermaid') {
        if (!lang) return;
        const key = `${lang}\0${code.textContent ?? ''}`;
        let job = highlighted.get(key);
        if (!job) highlighted.set(key, job = highlight(code, lang).then(() => code));
        const first = await job;
        if (first !== code) {
          const copy = document.createDocumentFragment();
          for (const child of first.childNodes) copy.append(child.cloneNode(true));
          code.replaceChildren(copy);
        }
        return;
      }
      const div = document.createElement('div');
      div.className = 'mermaid';
      div.innerHTML = await renderMermaid(code.textContent ?? '', false);
      code.parentElement!.replaceWith(div);
      diagrams.push(div);
    } catch { /* code or a diagram that can't be rendered stays as source */ }
  });
  await Promise.all([math, ...codeBlocks]);
  return diagrams;
}
