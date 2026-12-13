import { expect, test } from 'bun:test';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorState, StateEffect } from '@codemirror/state';
import { blocks, build } from './blocks';
import { extraSyntax } from './syntax';

const doc = await Bun.file(new URL('../fixtures/complex.md', import.meta.url)).text();

function dump({ decos, pieces }: ReturnType<typeof build>) {
  const out: string[] = [];
  for (let c = decos.iter(); c.value; c.next()) out.push(`${c.from}-${c.to} ${c.value.spec.widget.kind} ${c.value.spec.widget.src.length}`);
  for (let c = pieces.iter(); c.value; c.next()) out.push(`${c.from}-${c.to} piece`);
  return out;
}

test('a selection only updates the top-level previews it touches', () => {
  const text = 'Ordinary text.\n\n'.repeat(32);
  const table = '| Head |\n| --- |\n| Cell |';
  let state = EditorState.create({ doc: `${text}${table}\n\n${text}`, extensions: markdown({ base: markdownLanguage, extensions: extraSyntax }) });
  ensureSyntaxTree(state, state.doc.length, 5000);
  state = state.update({ effects: StateEffect.appendConfig.of(blocks) }).state;
  const initial = state.field(blocks);
  state = state.update({ selection: { anchor: 0, head: text.length - 1 } }).state;
  expect(state.field(blocks)).toBe(initial);
  state = state.update({ selection: { anchor: 0, head: state.doc.length } }).state;
  expect(state.field(blocks).decos.size).toBe(0);
  state = state.update({ selection: { anchor: state.doc.length } }).state;
  expect(state.field(blocks).decos.size).toBe(1);
  expect(dump(state.field(blocks))).toEqual(dump(build(state)));
});

test('plain text edits reuse the empty preview state', () => {
  let state = EditorState.create({ doc: 'Ordinary text.\n\n'.repeat(32), extensions: [markdown({ base: markdownLanguage }), blocks] });
  const empty = state.field(blocks);
  for (const insert of ['a', 'b', 'c']) {
    state = state.update({ changes: { from: 2, insert }, selection: { anchor: 3 } }).state;
    expect(state.field(blocks)).toBe(empty);
  }
});

// The field redoes only the blocks a transaction can have changed: after any edit it must hold what a fresh build gives.
for (const first of [1, 2, 3, 4, 5, 6, 7, 8]) test(`incremental block decorations match a full build (seed ${first})`, () => {
  // The field is added once the whole document is parsed, as it is by the time anyone types.
  let state = EditorState.create({ doc: `${doc}\n\n${doc}`, extensions: markdown({ base: markdownLanguage, extensions: extraSyntax }) });
  ensureSyntaxTree(state, state.doc.length, 5000);
  state = state.update({ effects: StateEffect.appendConfig.of(blocks) }).state;

  let seed = first;
  const rand = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const bits = ['x', '\n', '\n\n', '```', '```mermaid\n', '|', '| a | b |\n|---|---|\n', '<div>', '</div>', '<details>\n', '\n</details>\n', '$$', '$$\n', '\n\n[toc]\n\n', '[TOC]', '> ', '- ', '    ', '---\n'];
  for (let i = 0; i < 400; i++) {
    const len = state.doc.length, from = rand(len + 1), to = Math.min(len, from + (rand(4) ? 0 : rand(60)));
    const kind = rand(3);
    // Mostly small edits, and now and then a piece of the fixture, so that the document stays full of blocks.
    const insert = rand(5) ? bits[rand(bits.length)] : doc.slice(rand(doc.length), rand(doc.length) + 400);
    const anchor = i % 2 === 0 ? state.selection.main.anchor : from;
    state = state.update(
      kind === 0 ? { selection: { anchor, head: to } }
        : kind === 1 ? { changes: { from, to, insert }, selection: { anchor: from } }
          : { changes: { from, to, insert } },
    ).state;
    // The synchronous parse has a frame budget. Publish any remaining parse work as the view would.
    if (syntaxTree(state).length < state.doc.length) {
      expect(ensureSyntaxTree(state, state.doc.length, 5000)?.length).toBe(state.doc.length);
      state = state.update({}).state;
    }
    expect(syntaxTree(state).length).toBe(state.doc.length);
    expect(dump(state.field(blocks))).toEqual(dump(build(state)));
  }
});

test('a standalone table of contents can have trailing spaces but no following paragraph line', () => {
  const render = (text: string) => {
    const state = EditorState.create({doc: 'intro\n\n' + text + '\n\n# Here', extensions: [markdown({base: markdownLanguage}), blocks]});
    return state.field(blocks).decos.size;
  };
  expect(render('[ToC]  ')).toBe(1);
  expect(render('[toc] text')).toBe(0);
  expect(render('[toc]\ntext')).toBe(0);
});
