import { expect, test } from 'bun:test';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import MarkdownIt from 'markdown-it';
import { documentMarkers, mathEnd, mathPlugin, extraSyntax, texOf } from './syntax';

test('only literal markers create a TOC and task boxes in tight and loose lists', () => {
  const md = new MarkdownIt({ html: true }).use(documentMarkers);
  for (const space of ['\n', '\n\n']) {
    const html = md.render(['- [X] **done**', '- [ ] open', '- \\[x] literal'].join(space));
    expect(html.match(/class="task"/g)).toHaveLength(2);
    expect(html).toContain('<span class="box checked"></span><strong>done</strong>');
    expect(html).toContain('[x] literal');
  }
  const html = md.render('[ToC]\n\n\\[toc]\n\n`[toc]`');
  expect(html.match(/class="toc-marker"/g)).toHaveLength(1);
  expect(html).toContain('<p>[toc]</p>');
});

test('mathEnd follows pandoc', () => {
  expect(mathEnd('$a+b$ x', 0)).toBe(5);
  expect(mathEnd('$$a$$', 0)).toBe(5);
  expect(mathEnd('$5 and $10', 0)).toBe(-1);
  expect(mathEnd('$ a$', 0)).toBe(-1);
  expect(mathEnd('$a \\$ b$', 0)).toBe(8);
  expect(mathEnd('$$', 0)).toBe(-1);
});

const doc = '注[^1]，又注[^note]。Euler $e^{i\\pi}+1=0$ costs $5 and $10.\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n$$a^2$$\n\ntail';

test('the editor and markdown-it agree on what is math', () => {
  const state = EditorState.create({ doc, extensions: markdown({ base: markdownLanguage, extensions: extraSyntax }) });
  const found: string[] = [];
  ensureSyntaxTree(state, doc.length, 5000)!.iterate({ enter(n) { if (n.name.endsWith('Math') || n.name === 'Footnote') found.push(`${n.name}:${texOf(doc.slice(n.from, n.to))}`); } });
  expect(found).toEqual(['Footnote:[^1]', 'Footnote:[^note]', 'InlineMath:e^{i\\pi}+1=0', 'BlockMath:\\int_0^1 x\\,dx', 'BlockMath:a^2']);

  const html = new MarkdownIt().use(mathPlugin).render(doc);
  expect(html).toContain('Euler <span class="math-inline">e^{i\\pi}+1=0</span> costs $5 and $10.');
  expect(html).toContain('<div class="math-block">\\int_0^1 x\\,dx</div>');
  expect(html).toContain('<div class="math-block">a^2</div>');
  expect(html).toContain('<p>tail</p>');
});

test('spaces after a block formula opener do not close it', () => {
  const doc = '$$  \nx+y\n$$\n\nDone';
  const state = EditorState.create({ doc, extensions: markdown({ base: markdownLanguage, extensions: extraSyntax }) });
  const tree = ensureSyntaxTree(state, doc.length, 1000)!;
  expect(tree.topNode.getChildren('BlockMath').map(n => texOf(doc.slice(n.from, n.to)))).toEqual(['x+y']);
  expect(new MarkdownIt().use(mathPlugin).render(doc)).toBe('<div class="math-block">x+y</div>\n<p>Done</p>\n');
});

test('a final escaped dollar stays inside an inline formula', () => {
  expect(texOf('$x+\\$$')).toBe('x+\\$');
});
