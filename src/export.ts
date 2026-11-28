import proseCss from './prose.css?raw';
import { renderDocument } from './render';

/**
 * Lays the document out for print in #print, which the print style sheet
 * shows in place of the app, and resolves once its images have loaded.
 */
export async function preparePrint(text: string) {
  document.getElementById('print')?.remove();
  const el = Object.assign(document.createElement('article'), { id: 'print', className: 'prose' });
  el.append(await renderDocument(text));
  document.body.append(el);
  await Promise.all([...el.querySelectorAll('img')].map((img) => img.complete || new Promise((done) => {
    img.onload = img.onerror = done;
    setTimeout(done, 8000);
  })));
}

const pageCss = `
:root { color-scheme: light dark; --bg: #fff; --fg: #1f2328; --muted: #6e7781; --faint: #c4cad1; --line: #e4e7ea; --accent: #0969da; --danger: #cf222e; --code-bg: #f5f6f8;
  --tk-keyword: #cf222e; --tk-string: #0a3069; --tk-number: #0550ae; --tk-comment: #6e7781; --tk-type: #953800; --tk-def: #8250df; --tk-prop: #116329;
  --sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Segoe UI", "Microsoft YaHei", sans-serif; --mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
@media (prefers-color-scheme: dark) { :root { --bg: #1c1c1e; --fg: #e2e3e6; --muted: #8d949e; --faint: #4a4f57; --line: #303136; --accent: #58a6ff; --danger: #ff7b72; --code-bg: #26272b;
  --tk-keyword: #ff7b72; --tk-string: #a5d6ff; --tk-number: #79c0ff; --tk-comment: #8b949e; --tk-type: #ffa657; --tk-def: #d2a8ff; --tk-prop: #7ee787; } }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.7 var(--sans); -webkit-font-smoothing: antialiased; }
.prose { max-width: 860px; margin: 0 auto; padding: 48px 32px 96px; }
`;
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Makes a document a web page in one file: its styles and local images
 * are in it. Math, if it has any, takes KaTeX's style sheet from the web.
 */
export async function buildHTML(text: string, title: string): Promise<string> {
  const body = Object.assign(document.createElement('article'), { className: 'prose' });
  body.append(await renderDocument(text));
  await Promise.all([...body.querySelectorAll('img')].map(async (img) => {
    const src = img.getAttribute('src') ?? '';
    if (!src.startsWith('img://')) return;
    try {
      const blob = await (await fetch(src)).blob();
      img.src = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    } catch { /* an image that can't be read stays a link to its file */ }
  }));
  const math = body.querySelector('.katex') ? '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css">\n' : '';
  return `<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escape(title)}</title>\n${math}<style>${pageCss}${proseCss}</style>\n</head>\n<body>\n${body.outerHTML}\n</body>\n</html>\n`;
}
