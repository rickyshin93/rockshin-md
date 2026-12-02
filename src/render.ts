type MarkdownRenderer = typeof import('./markdown');
export let markdownRenderer: MarkdownRenderer | undefined;
let markdownLoading: Promise<MarkdownRenderer> | undefined;
export const loadMarkdown = () => markdownLoading ??= import('./markdown').then((module) => markdownRenderer = module);

type Katex = typeof import('katex').default;
let katex: Katex | undefined, katexLoading: Promise<Katex> | undefined;
export const loadKatex = () => katexLoading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([m]) => katex = m.default);
const formulae = new Map<string, string>();

/** Typesets TeX into an element: at once when KaTeX is loaded, else once it is, with the source shown meanwhile. */
export function renderMath(el: HTMLElement, tex: string, display: boolean, done?: () => void) {
  const fill = (k: Katex) => {
    const key = (display ? 'b' : 'i') + tex;
    let html = formulae.get(key);
    if (html === undefined) {
      html = k.renderToString(tex, { displayMode: display, throwOnError: false });
      if (html.length <= 32_768) {
        if (formulae.size === 256) formulae.delete(formulae.keys().next().value!);
        formulae.set(key, html);
      }
    }
    el.innerHTML = html;
    done?.();
  };
  if (katex) return fill(katex);
  el.textContent = tex;
  void loadKatex().then(fill);
}

type Mermaid = typeof import('mermaid').default;
let mermaid: Promise<Mermaid> | undefined, queue: Promise<unknown> = Promise.resolve(), theme = '', seq = 0;
const svgs = new Map<string, string>();
const diagrams = new Map<string, Promise<string>>();

export const cachedMermaid = (src: string, dark: boolean) => svgs.get((dark ? 'd' : 'l') + src);

/** Renders a diagram to SVG, one at a time: mermaid keeps its theme globally. */
export function renderMermaid(src: string, dark: boolean): Promise<string> {
  const key = (dark ? 'd' : 'l') + src, hit = svgs.get(key);
  if (hit) return Promise.resolve(hit);
  const pending = diagrams.get(key);
  if (pending) return pending;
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
  }).finally(() => diagrams.delete(key));
  diagrams.set(key, job);
  queue = job.catch(() => {});
  return job;
}
