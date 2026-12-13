import { defineConfig, normalizePath } from 'vite';
import { fileURLToPath } from 'node:url';

const deferredHTML = JSON.stringify(normalizePath(fileURLToPath(new URL('./src/html-language.ts', import.meta.url))));

export default defineConfig({
  server: { port: 5193, strictPort: true, watch: { ignored: ['**/.tools/**', '**/.artifacts/**', '**/.mygo/**', '**/build/**'] } },
  resolve: { dedupe: ['katex'] },
  plugins: [{
    name: 'defer-markdown-html',
    apply: 'build',
    enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/@codemirror/lang-markdown/dist/index.js')) return;
      // The pinned Markdown build imports its optional HTML language eagerly.
      for (const [before, after] of [
        ["import { html, htmlCompletionSource } from '@codemirror/lang-html';", `import { deferMarkdownHTML } from ${deferredHTML};\nconst importHTML = () => import('@codemirror/lang-html');`],
        ['const htmlNoMatch = /*@__PURE__*/html({ matchClosingTags: false });', 'const { placeholder: htmlNoMatch, load: loadHTML } = deferMarkdownHTML(importHTML);'],
        ['function htmlTagCompletion(context) {', 'async function htmlTagCompletion(context) {'],
        ['options: htmlTagCompletions(),', 'options: await htmlTagCompletions(),'],
        ['function htmlTagCompletions() {', 'async function htmlTagCompletions() {'],
        ['let result = htmlCompletionSource(new CompletionContext(EditorState.create({ extensions: htmlNoMatch }), 0, true));', 'const { htmlCompletionSource } = await importHTML();\n    let result = htmlCompletionSource(new CompletionContext(EditorState.create({ extensions: await loadHTML() }), 0, true));'],
      ]) {
        if (!source.includes(before)) this.error(`CodeMirror Markdown HTML integration changed at ${before}`);
        source = source.replace(before, after);
      }
      return source;
    },
  }, {
    name: 'omit-code-language-file-associations',
    apply: 'build',
    enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/@codemirror/language-data/dist/index.js')) return;
      // Fenced code uses language names and aliases. Filename matching is unused.
      const trimmed = source.replace(/^ {8}(?:extensions|filename): [^\n]+,\n/gm, '');
      if (trimmed === source) this.error('The CodeMirror language catalog changed');
      return trimmed;
    },
  }, {
    name: 'katex-woff2',
    enforce: 'pre',
    transform(css, id) {
      if (!id.split('?')[0].endsWith('/katex/dist/katex.min.css')) return;
      // The supported WebViews read WOFF2. Keep one copy of each font.
      return css.replace(/(url\([^)]*\.woff2\) format\("woff2"\))(?:,url\([^)]*\.(?:woff|ttf)\) format\("(?:woff|truetype)"\))+/g, '$1');
    },
  }],
  build: {
    target: 'safari16',
    chunkSizeWarningLimit: 2000,
    // The HTML loads one editor script. Lazy imports still use Vite's native preload fallback.
    modulePreload: { polyfill: false },
    rolldownOptions: { output: {
      // Serve static editor dependencies together over the native URL scheme.
      codeSplitting: { groups: [{ name: 'editor', tags: ['$initial'] }] },
      // The hash identifies lazy chunks. Shorter paths reduce import tables and embedded filenames.
      chunkFileNames: (chunk) => chunk.name === 'editor' ? 'assets/editor-[hash].js' : 'assets/[hash].js',
    } },
  },
});
