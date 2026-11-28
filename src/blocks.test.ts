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
    state = state.update(
      kind === 0 ? { selection: { anchor: from, head: to } }
        : kind === 1 ? { changes: { from, to, insert }, selection: { anchor: from } }
          : { changes: { from, to, insert } },
    ).state;
    expect(syntaxTree(state).length).toBe(state.doc.length);
    expect(dump(state.field(blocks))).toEqual(dump(build(state)));
  }
});
