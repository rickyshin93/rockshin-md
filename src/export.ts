import { classHighlighter, highlightCode } from '@lezer/highlight';
import { loadCodeLanguage } from './code-language';
import pageCss from './export.css?inline';
import proseCss from './prose.css?inline';
import { loadKatex, loadMarkdown, renderMermaid } from './render';

/**
 * Lays the document out for print in #print, which the print style sheet
 * shows in place of the app, and resolves once its images have loaded.
 */
export async function preparePrint(text: string) {
  document.getElementById('print')?.remove();
  const el = Object.assign(document.createElement('article'), { id: 'print', className: 'prose' });
  const frag = (await loadMarkdown()).renderBlock(text);
  await renderDocument(frag);
  el.append(frag);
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

/**
 * Makes a document a web page in one file: its styles and local images
 * are in it. Math, if it has any, takes KaTeX's style sheet from the web.
 */
export async function buildHTML(text: string, title: string): Promise<string> {
  const body = Object.assign(document.createElement('article'), { className: 'prose' });
  const frag = (await loadMarkdown()).renderBlock(text);
  const embedded = new Map<string, Promise<string>>();
  const [, diagrams] = await Promise.all([embedImages(frag, embedded), renderDocument(frag)]);
  body.append(frag);
  // Diagrams can add image elements of their own.
  await Promise.all(diagrams.map((diagram) => embedImages(diagram, embedded)));
  const math = body.querySelector('.katex') ? '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css">\n' : '';
  return `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escape(title)}</title>\n${math}<style>${pageCss}${proseCss}</style>\n</head>\n<body>\n${body.outerHTML}\n</body>\n</html>\n`;
}

async function embedImages(root: ParentNode, embedded: Map<string, Promise<string>>) {
  await Promise.all(Array.from(root.querySelectorAll('img'), async (img) => {
    const src = img.getAttribute('src') ?? '';
    if (!src.startsWith('img://')) return;
    try {
      let data = embedded.get(src);
      if (!data) embedded.set(src, data = imageDataURL(src));
      img.src = await data;
    } catch { /* an image that can't be read stays a link to its file */ }
  }));
}

async function imageDataURL(src: string) {
  const blob = await (await fetch(src)).blob();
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

/** Renders a whole document for print: highlighted code, diagrams, math and task lists. */
async function renderDocument(frag: DocumentFragment) {
  const math = frag.querySelector('.math-inline, .math-block') && loadKatex();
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
  const highlighted = new Map<string, Promise<Element>>();
  const diagrams: HTMLElement[] = [];
  const codeBlocks = Array.from(frag.querySelectorAll('pre > code'), async (code) => {
    const lang = /language-(\S+)/.exec(code.className)?.[1] ?? '';
    try {
      if (lang !== 'mermaid') {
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
